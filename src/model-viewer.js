/**
 * FgmSSH - 轻量 3D 资产查看器 (GLB / STL / OBJ)
 * ============================================================
 * 职责: 把 SFTP 远端下载到本地的模型文件 (nimbus-doc:// 协议) 渲染成可交互的 3D 预览。
 *
 * 设计要点 (为什么这么写):
 *   1. 按需懒加载: three 与三个 loader 全部走动态 import, 只在真正打开模型时下载;
 *      首屏 bundle 与启动时间不受影响 (与 doc-viewer 里 pdfjs 的做法一致)。
 *      vite 会切出独立 chunk: three ~193KB(gzip) + loader 各数 KB。
 *   2. 按需渲染: 不开常驻 RAF。只在相机变化 / 尺寸变化 / 主题变化时 render 一次,
 *      静止时 CPU 占用为 0 —— 页面里已经跑着 xterm 与 gpu-chart 的 canvas, 不能常驻抢占。
 *      (仅「自动旋转」开启时才启动 RAF, 关闭即停。)
 *   3. 模型归一化: 加载后把包围盒中心移到 pivot 原点并缩放到 2 单位见方, 相机/灯光/网格
 *      因此可以写死参数, 不依赖原始尺度 (0.01 米的小零件与 3000 毫米的大件表现一致);
 *      底部统计栏展示的仍是**原始**包围盒尺寸。
 *   4. 严格释放: 关闭标签时逐级 dispose 几何体/材质/贴图并 forceContextLoss。
 *      Chromium 的 WebGL context 上限约 16 个, 泄漏几个就会让后续 canvas 全黑;
 *      因此**加载失败路径也要释放**, 不能只在成功分支挂清理函数。
 *   5. 单文件优先: .gltf(分散格式) 与 .obj+mtl 的多文件资产不在本期范围, 直接给可行动提示。
 */

// 支持的扩展名 (与后端 preview_doc.rs 的 DOC_EXTENSIONS 保持一致)
const MODEL_EXTENSIONS = ['.glb', '.gltf', '.stl', '.obj'];

// three 与 OrbitControls 的加载 Promise 做模块级缓存: 多次打开模型只 import 一次
let threePromise = null;
function loadThree() {
  if (!threePromise) {
    threePromise = Promise.all([
      import('three'),
      import('three/examples/jsm/controls/OrbitControls.js'),
    ]).then(([THREE, controls]) => ({ THREE, OrbitControls: controls.OrbitControls }));
  }
  return threePromise;
}

function isModelExt(ext) {
  return MODEL_EXTENSIONS.includes(ext);
}

// 千分位数字 (三角面数动辄六位数, 无分隔很难读)
function fmtNum(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}

// 尺寸自适应小数位: 1200mm 用整数, 0.12m 保留两位
function fmtDim(n) {
  const v = Number(n) || 0;
  return v >= 100 ? String(Math.round(v)) : v.toFixed(2);
}

// 解析失败原因 -> 可行动的提示码 (loader 的英文报错直接抛给用户没有意义)
function explainLoadError(err) {
  const msg = String((err && err.message) || err || '');
  if (/draco/i.test(msg)) return 'DRACO_COMPRESSED';
  if (/meshopt/i.test(msg)) return 'MESHOPT_COMPRESSED';
  if (/Unexpected token|JSON|Unexpected end of/i.test(msg)) return 'FILE_CORRUPT';
  return msg;
}

/**
 * 在容器内渲染 3D 预览。
 * @param {HTMLElement} container 文档内容容器 (.doc-content)
 * @param {{url: string, ext: string, name: string}} doc 文档运行时对象 (只用 url/ext/name)
 * @param {{T: Function, escapeHtml: Function}} deps 宿主注入
 * @returns {() => void} dispose 释放函数 (关闭标签时调用)
 */
export function renderModelViewer(container, doc, deps) {
  const { T } = deps;
  let disposed = false;
  let cleanup = () => {};

  container.innerHTML = `
    <div class="model-viewer">
      <div class="model-stage">
        <div class="model-loading" id="modelLoading">
          <span class="model-spinner" aria-hidden="true"></span>
          <span class="model-loading-text">${T('正在解析模型...')}</span>
        </div>
        <div class="model-error" id="modelError" hidden></div>
        <div class="model-hint">${T('左键旋转 · 滚轮缩放 · 右键平移 · 双击重置')}</div>
      </div>
      <div class="model-toolbar" role="toolbar" aria-label="${T('模型视图控制')}">
        <button type="button" class="model-btn" data-act="reset">${T('重置视角')}</button>
        <button type="button" class="model-btn" data-act="wireframe" aria-pressed="false">${T('线框')}</button>
        <button type="button" class="model-btn" data-act="grid" aria-pressed="true">${T('网格')}</button>
        <button type="button" class="model-btn" data-act="rotate" aria-pressed="false">${T('自动旋转')}</button>
      </div>
      <div class="model-stats" id="modelStats"></div>
    </div>
  `;
  const stage = container.querySelector('.model-stage');
  const loadingEl = container.querySelector('#modelLoading');
  const errorEl = container.querySelector('#modelError');
  const statsEl = container.querySelector('#modelStats');
  const toolbar = container.querySelector('.model-toolbar');

  // 统一的错误出口: 隐藏 loading + 展示可行动提示 (只负责文案, 资源释放由调用方保证)
  function showError(code) {
    if (loadingEl) loadingEl.style.display = 'none';
    if (statsEl) statsEl.textContent = '';
    if (!errorEl) return;
    let text;
    if (code === 'DRACO_COMPRESSED') {
      text = T('该模型使用了 Draco 压缩，暂不支持。请用未压缩方式重新导出（glTF 导出面板关闭 Draco）');
    } else if (code === 'MESHOPT_COMPRESSED') {
      text = T('该模型使用了 Meshopt 压缩，暂不支持');
    } else if (code === 'FILE_CORRUPT') {
      text = T('模型文件无法解析，可能已损坏或不是有效的 glTF/STL/OBJ');
    } else if (code === 'NO_WEBGL') {
      text = T('当前环境无法创建 WebGL 上下文，3D 预览不可用');
    } else if (code === 'RENDERER_LOAD_FAILED') {
      text = T('3D 渲染模块加载失败');
    } else {
      text = T('模型加载失败: {0}', code);
    }
    errorEl.textContent = text;
    errorEl.hidden = false;
  }

  // 分散式 .gltf 需要外部 .bin 与贴图, 单文件预览必然缺资源 -> 直接提示, 不做无谓下载
  if (doc.ext === '.gltf') {
    showError(T('分散式 .gltf 需要同时提供 .bin 与贴图，暂不支持。请导出为单文件 .glb 后再打开'));
    return () => {};
  }

  (async () => {
    let THREE;
    let OrbitControls;
    try {
      ({ THREE, OrbitControls } = await loadThree());
    } catch (err) {
      showError('RENDERER_LOAD_FAILED');
      return;
    }
    if (disposed) return;

    // ---------- 渲染器 ----------
    const canvas = document.createElement('canvas');
    canvas.className = 'model-canvas';
    stage.insertBefore(canvas, stage.firstChild);

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas, antialias: true, alpha: true, powerPreference: 'high-performance',
      });
    } catch (err) {
      canvas.remove();
      showError('NO_WEBGL');
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
    const HOME_POS = new THREE.Vector3(2.1, 1.6, 2.9); // 归一化后模型是 2 单位见方
    camera.position.copy(HOME_POS);

    // 基础释放: 加载中途失败时也要执行, 否则 WebGL context 泄漏
    let detachBase = () => {};
    function disposeBase() {
      detachBase();
      try { renderer.dispose(); } catch (e) {}
      // 主动丢弃 context: 只 dispose 不丢 context 时, 浏览器 16 个上限仍会被占满
      try { renderer.forceContextLoss(); } catch (e) {}
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    }

    // ---------- 灯光 (固定参数, 因为模型已归一化) ----------
    scene.add(new THREE.HemisphereLight(0xffffff, 0x404652, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(3, 5, 4);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.7);
    fill.position.set(-4, -1, -3);
    scene.add(fill);

    // ---------- 网格 (参照物; 颜色跟随主题, 主题切换时整体重建) ----------
    let grid = null;
    function themeGridColor() {
      const cs = getComputedStyle(document.documentElement);
      return (cs.getPropertyValue('--text-faint') || '#5c6673').trim();
    }
    function buildGrid(halfY) {
      if (grid) {
        scene.remove(grid);
        grid.geometry.dispose();
        grid.material.dispose();
      }
      const c = new THREE.Color(themeGridColor());
      // GridHelper 用顶点色绘制, 改 material.color 无效 -> 换主题时直接重建
      grid = new THREE.GridHelper(4, 20, c, c);
      grid.position.y = halfY;
      grid.material.transparent = true;
      grid.material.opacity = 0.35;
      scene.add(grid);
    }
    buildGrid(-1);

    // ---------- 控制 ----------
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = false;   // 阻尼需要每帧 update, 与「按需渲染」冲突
    controls.minDistance = 0.6;
    controls.maxDistance = 12;
    controls.target.set(0, 0, 0);

    let modelRoot = null;   // 加载出来的对象 (遍历/释放用)
    let pivot = null;       // 包一层 Group: 旋转围绕包围盒中心, 而不是模型自身原点
    let rafId = 0;
    let autoRotate = false;

    function renderOnce() {
      if (disposed) return;
      renderer.render(scene, camera);
    }

    // 自动旋转时才跑 RAF; 关闭后立刻停, 静止状态不留后台循环
    function loop() {
      if (disposed || !autoRotate || !pivot) { rafId = 0; return; }
      pivot.rotation.y += 0.012;
      renderer.render(scene, camera);
      rafId = requestAnimationFrame(loop);
    }
    function startLoop() { if (!rafId) rafId = requestAnimationFrame(loop); }
    function stopLoop() { if (rafId) cancelAnimationFrame(rafId); rafId = 0; }

    function resetView() {
      if (pivot) pivot.rotation.set(0, 0, 0);
      camera.position.copy(HOME_POS);
      controls.target.set(0, 0, 0);
      controls.update();
      renderOnce();
    }

    function resize() {
      const w = Math.max(1, stage.clientWidth);
      const h = Math.max(1, stage.clientHeight);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderOnce();
    }

    controls.addEventListener('change', renderOnce);
    canvas.addEventListener('dblclick', resetView);
    detachBase = () => {
      controls.removeEventListener('change', renderOnce);
      canvas.removeEventListener('dblclick', resetView);
      controls.dispose();
    };

    // ---------- 加载模型 ----------
    let stat = null;
    try {
      const result = await loadModel(THREE, doc);
      stat = result.stat;
      modelRoot = result.object;
    } catch (err) {
      disposeBase();               // 失败路径同样释放, 避免 context 泄漏
      showError(explainLoadError(err));
      return;
    }
    if (disposed) {
      disposeObject(modelRoot);
      disposeBase();
      return;
    }

    // 归一化: 几何中心 -> pivot 原点, 最长边缩放到 2 单位
    const box = new THREE.Box3().setFromObject(modelRoot);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const scale = 2 / maxDim;
    modelRoot.position.sub(center);       // 让包围盒中心落到 pivot 原点
    pivot = new THREE.Group();
    pivot.add(modelRoot);
    pivot.scale.setScalar(scale);
    scene.add(pivot);
    // 网格贴到模型底部 (平放的板件不会被悬在网格上方一米)
    buildGrid(-(size.y * scale) / 2);

    // 统计栏: 用原始尺寸 (归一化改了 scale, 用户要看的是真实大小)
    if (statsEl) {
      const parts = [
        `${T('三角面')} ${fmtNum(stat.triangles)}`,
        `${T('顶点')} ${fmtNum(stat.vertices)}`,
        `${T('尺寸')} ${fmtDim(size.x)} × ${fmtDim(size.y)} × ${fmtDim(size.z)}`,
      ];
      if (stat.animated) parts.push(T('含动画'));
      statsEl.textContent = parts.join('  ·  ');
    }

    // ---------- 工具栏 ----------
    function setToggled(btn, on) {
      if (!btn) return;
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.classList.toggle('active', on);
    }

    function onToolbarClick(e) {
      const btn = e.target.closest('.model-btn');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'reset') { resetView(); return; }
      if (act === 'wireframe') {
        const on = btn.getAttribute('aria-pressed') !== 'true';
        setToggled(btn, on);
        modelRoot.traverse((o) => {
          const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
          mats.forEach((m) => { if ('wireframe' in m) m.wireframe = on; });
        });
        renderOnce();
        return;
      }
      if (act === 'grid') {
        const on = btn.getAttribute('aria-pressed') !== 'true';
        setToggled(btn, on);
        if (grid) grid.visible = on;
        renderOnce();
        return;
      }
      if (act === 'rotate') {
        const on = btn.getAttribute('aria-pressed') !== 'true';
        setToggled(btn, on);
        autoRotate = on;
        if (on) startLoop(); else { stopLoop(); renderOnce(); }
      }
    }
    toolbar.addEventListener('click', onToolbarClick);

    // ---------- 尺寸 / 主题变化 ----------
    const ro = new ResizeObserver(() => resize());
    ro.observe(stage);
    resize();

    // 主题切换后重建网格 (GridHelper 用顶点色, 只能重建), 并重绘
    const themeObserver = new MutationObserver(() => {
      buildGrid(grid ? grid.position.y : -1);
      if (grid) grid.visible = toolbar.querySelector('[data-act="grid"]')?.getAttribute('aria-pressed') === 'true';
      renderOnce();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    if (loadingEl) loadingEl.style.display = 'none';
    renderOnce();

    // ---------- 完整释放 (覆盖基础释放) ----------
    cleanup = () => {
      stopLoop();
      ro.disconnect();
      themeObserver.disconnect();
      toolbar.removeEventListener('click', onToolbarClick);
      disposeObject(modelRoot);
      if (grid) { grid.geometry.dispose(); grid.material.dispose(); }
      disposeBase();
    };
  })();

  return () => {
    disposed = true;
    try { cleanup(); } catch (e) { /* 释放失败不影响关闭流程 */ }
  };
}

// 按扩展名加载并统一成 { object: Object3D, stat: {...} }
async function loadModel(THREE, doc) {
  const url = doc.url;
  if (doc.ext === '.glb') {
    const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
    const gltf = await new GLTFLoader().loadAsync(url);
    const stat = measure(gltf.scene);
    stat.animated = !!(gltf.animations && gltf.animations.length);
    return { object: gltf.scene, stat };
  }
  if (doc.ext === '.stl') {
    const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
    const geo = await new STLLoader().loadAsync(url);
    geo.computeVertexNormals();
    // STL 无材质信息: 中性 PBR 材质, 靠灯光表现形体
    const mat = new THREE.MeshStandardMaterial({
      color: 0xb9c2d0, metalness: 0.15, roughness: 0.55,
    });
    const group = new THREE.Group();
    group.add(new THREE.Mesh(geo, mat));
    return { object: group, stat: measure(group) };
  }
  // .obj
  const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
  const group = await new OBJLoader().loadAsync(url);
  // OBJLoader 默认给 MeshPhongMaterial; 换成 Standard 让光照表现与其它格式一致
  group.traverse((o) => {
    if (o.isMesh && o.material && o.material.isMeshPhongMaterial) {
      const old = o.material;
      o.material = new THREE.MeshStandardMaterial({
        color: old.color ? old.color.clone() : new THREE.Color(0xb9c2d0),
        metalness: 0.1,
        roughness: 0.65,
        map: old.map || null,
      });
      old.dispose();
    }
  });
  return { object: group, stat: measure(group) };
}

// 统计三角面/顶点 (有 index 按索引算, 否则按顶点数/3)
function measure(root) {
  let triangles = 0;
  let vertices = 0;
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const g = o.geometry;
    const posCount = g.attributes && g.attributes.position ? g.attributes.position.count : 0;
    vertices += posCount;
    if (g.index) triangles += g.index.count / 3;
    else triangles += posCount / 3;
  });
  return { triangles, vertices, animated: false };
}

// 递归释放几何体 / 材质 / 贴图 (dispose 不会自动级联, 漏掉贴图等于漏掉显存)
function disposeObject(root) {
  if (!root) return;
  root.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
    mats.forEach((m) => {
      Object.keys(m).forEach((k) => {
        const v = m[k];
        if (v && v.isTexture) v.dispose();
      });
      m.dispose();
    });
  });
}

export { MODEL_EXTENSIONS, isModelExt };
