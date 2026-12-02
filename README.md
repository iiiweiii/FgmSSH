# FgmSSH

现代化界面的 Windows SSH 客户端：终端、SFTP 文件管理、服务器监控、端口转发与安全的凭据管理。基于 **Tauri v2**，安装包仅约 5 MB。

[![Release](https://img.shields.io/github/v/release/iiiweiii/FgmSSH)](https://github.com/iiiweiii/FgmSSH/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](#开源许可)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows-0078D6?logo=windows&logoColor=white)]()
[![Build & Release](https://github.com/iiiweiii/FgmSSH/actions/workflows/build.yml/badge.svg)](https://github.com/iiiweiii/FgmSSH/actions/workflows/build.yml)

> **当前版本：v1.2.16**。推送 `v*` tag 会触发 GitHub Actions 自动构建并上传 Release 草稿，核验后再公开发布。

## 特性

- **SSH 终端**：基于 [xterm.js](https://xtermjs.org/) 5.5，多会话标签页；断线自动重连（指数退避 1–32s，默认开启，可配置最大尝试次数）
- **认证方式**：密码 / 私钥（含口令）/ **系统 SSH-Agent**（Windows OpenSSH Agent 命名管道，私钥不出 agent）
- **连接管理**：新建 / **编辑** / 删除 / 置顶；凭据经 Windows DPAPI 加密落盘
- **SFTP 文件管理**：上传 / 下载 / 断点续传；文件夹整包 zip 下载；远端 `find` 递归搜索；目录同步（终端 `cd` 联动）；**拖拽本地文件到面板即上传**
- **服务器监控**：GPU / CPU / 内存 / 磁盘等指标（5s 自动刷新，GPU 利用率与显存占用折线图）
- **端口转发隧道**：本地端口 → 远端服务的转发（**仅绑定 127.0.0.1**）
- **内置预览**：图片（jpg/png/gif/webp/svg）、PDF、DOCX 在线预览
- **3D 资产预览**：GLB / STL / OBJ 直接打开（轨道旋转、线框、网格、自动旋转，显示三角面数与包围盒尺寸）；three.js 按需懒加载，首屏体积不受影响
- **内置文本编辑**：文本类文件内置编辑器，语法高亮，可保存回远端
- **配置加密导出 / 导入**：AES-256-GCM + scrypt 口令加密备份（`.fgm`）
- **常用命令收藏**：本地收藏常用命令，一键发送；支持 `{{变量}}` 模板，发送前临时输入参数
- **设置面板**：当前版本、一键检查更新、界面语言切换（简体中文 / English）
- **应用内更新**：启动后自动检查，发现新版本可在软件内一键下载安装并自动重启（无需手动下载安装包）
- **中英双语**：全界面文案可切换，静态界面与运行时提示一并生效
- **连接效率**：连接置顶、`Ctrl+K` 快速搜索连接、`Ctrl+Shift+F` 命令收藏
- **系统托盘**：关闭窗口最小化到托盘（可在设置中关闭），托盘左键显示窗口、右键菜单（显示主窗口 / 退出）
- **浅色 / 深色主题**：全局主题切换（顶栏三态图标：浅色 / 深色 / 跟随系统）
- **终端字体**：内置经典等宽字体一键切换（Cascadia Code / JetBrains Mono / Fira Code / Consolas / Source Code Pro / IBM Plex Mono / Hack / Ubuntu Mono / 系统等宽），带逐级回退

## 安全特性

安全是一等公民，以下是本项目的重点设计：

- **凭据加密落盘（DPAPI）**：密码 / 私钥口令使用 Windows DPAPI 加密（`enc:v1:` 格式）；**fail-closed** —— 加密不可用或失败时拒绝写入，绝不落明文
- **主机密钥 TOFU 校验**：首次连接校验主机指纹（`known_hosts` 三态：trusted / unknown / mismatch）；unknown 弹窗确认，mismatch 危险警告（可能中间人攻击）；确认等待 **60s 超时默认拒绝**
- **审计日志**：JSONL 按天滚动，字段白名单 + 内容脱敏（私钥块 / JWT / 长 base64 / `user:pass@` 等）；面板支持按真实操作类型 / 结果筛选
- **配置脱敏视图**：`store_load` 仅向前端返回脱敏视图（密码字段置空 + `hasPassword` 标记），凭据仅在主进程内解密
- **本地文件访问控制**：SFTP 上传 / 下载的本地路径须经对话框登记（`approved_local_paths`，消费即移除），未登记一律拒绝
- **命令注入防护**：监控命令为编译期常量；SFTP 搜索关键字白名单 `[A-Za-z0-9_.-]` + 深度钳制 + 单引号转义
- **严格 CSP**：`script-src 'self'`（无 `unsafe-eval`），PDF worker 走 blob 白名单
- **openExternal 白名单**：仅放行 `http://` / `https://`
- **隧道仅绑本机回环**：端口转发只监听 `127.0.0.1`，绝不监听 `0.0.0.0`

## 快速开始

### 直接下载

从 [Releases](https://github.com/iiiweiii/FgmSSH/releases) 下载最新的 Windows 安装包（文件名形如 `FgmSSH_<版本>_x64-setup.exe`）。

### 从源码构建

前置依赖：

- **Node.js 18+**（npm 10+）
- **Rust stable**（`rustup`，Windows 目标 `x86_64-pc-windows-msvc`）
- **MSVC Build Tools**（Visual Studio Build Tools 的 C++ 工具链）
- **WebView2 Runtime**（Windows 10/11 通常已内置）

```bash
npm install
npm run tauri dev      # 开发模式（启动 vite + 编译 Rust + 打开窗口）
npm run tauri build    # 生产构建（产物在 src-tauri/target/release/bundle/）
```

> 更详细的构建说明见 [README-BUILD.md](README-BUILD.md)；IPC 契约见 [SPEC.md](SPEC.md)。

## 已知限制

- **端口转发**：目前仅支持本地转发（本地端口 → 远端服务），暂无 SOCKS5 动态转发

## v1.2.16 更新内容

- **修复健康监控不会自动刷新**：自动刷新开关存在「自我抵消」逻辑缺陷——处理函数入口先重置勾选状态、再依据该状态判断是否启动，导致刷新定时器永远不会被创建。该问题自 Tauri v2 重构起即存在，自动刷新从未真正生效，GPU 利用率折线也因此始终只有一个采样点、不随时间变化。现改为打开面板即自动按 5 秒持续刷新
- **精简监控面板操作**：移除「自动刷新」复选框与「刷新」按钮。指标仅在面板打开期间采集，关闭面板即停止，无需手动干预
- **文案与词条清理**：同步更新空态提示（原文案「开启自动刷新后…」已无对应操作），并清理随之失效的中英词条

## v1.2.15 更新内容

- **修复终端内存泄漏**：关闭标签时未销毁 xterm 实例（scrollback / canvas / 内部监听器 / 数据订阅整体泄漏），长时间多会话使用内存持续上涨；现在会话关闭会正确释放实例，并加固断开瞬间的数据事件守卫
- **修复主题模块未生效**：`theme.js` 曾同时存在于 `src/` 与 `public/` 且已分叉，页面实际加载的是硬编码中文旧版，导致主题按钮文案未走 i18n。现统一为单一源（`public/`，7 个 UMD 模块同样处理），并在 CI 增加重复副本校验防止回归
- **修复 SFTP 窄栏显示**：侧边栏宽度小于 400px 时自动隐藏「修改时间」列（三列固定宽 370px，窄栏下时间戳会被压缩到无法辨认），拖宽侧边栏即恢复
- **字号统一为整数阶梯**：清理 11.5 / 12.5 / 12.8 / 13.5px 等分数像素值（Windows 125% / 150% 缩放下会被取整渲染而发糊），收敛为 12 / 13 / 14px 三档并在样式表头部记录规范
- **CSP 加固**：新增 `object-src 'none'`（禁插件/嵌入对象执行）与 `base-uri 'self'`（防 base 标签劫持），保持由 `index.html` 单一管理
- **代码结构**：内置文档查看器（PDF / DOCX / 文本编辑）从 `renderer.js` 按域拆出为独立模块 `src/doc-viewer.js`

## v1.2.14 更新内容

- **统一为「外观」入口**：顶栏只保留一个外观图标按钮（图标随主题模式变化），点击弹出浮层，内含「主题」与「终端字体」两行（设置面板同款样式），不再把两个下拉摊在顶栏上
- 外观浮层与设置面板互斥（打开一个会收起另一个），支持点击外部 / Esc 关闭

## v1.2.13 更新内容

- **外观区合并**：顶栏把「主题」与「终端字体」放在同一区域，均为带标签的紧凑下拉（主题：跟随系统 / 浅色 / 深色；字体：9 档经典等宽），并保留随模式变化的三态图标
- 主题相关提示文案随实际控件调整（不再提示"点击切换"），并接入中英双语

## v1.2.12 更新内容

- **终端字体切换**：新增 9 档经典等宽字体（Cascadia Code、JetBrains Mono、Fira Code、Consolas、Source Code Pro、IBM Plex Mono、Hack、Ubuntu Mono、系统等宽），每档带逐级回退；选择结果本地持久化，切换后自动重新适配窗口尺寸并同步远端 PTY
- **主题图标重做**：由文字符号 ◐ 换成内联 SVG 三态图标（跟随系统=半填充圆 / 浅色=太阳 / 深色=月亮）
- 主题按钮的悬浮提示与文案接入 i18n（中英）

## v1.2.11 更新内容

- **系统托盘**：关闭窗口改为最小化到托盘（不再直接退出）；托盘图标左键点击显示并聚焦主窗口，右键菜单提供「显示主窗口 / 退出 FgmSSH」
- 设置面板新增「关闭窗口时最小化到托盘」开关（默认开启；关闭后按原行为退出）
- 托盘菜单文案跟随界面语言（中 / 英，按设置中的语言在启动时生成）

## v1.2.10 更新内容

- **连接编辑**：已保存的连接可直接编辑（名称 / 主机 / 端口 / 用户 / 认证方式 / 私钥），密码与口令留空即沿用原值，隧道等附加配置不丢失
- **SSH-Agent 认证**：支持系统 SSH-Agent（Windows「OpenSSH Authentication Agent」命名管道；类 Unix 走 `SSH_AUTH_SOCK`），按 agent 中的公钥逐个尝试，私钥不出 agent
- **拖拽上传**：把本地文件拖进 SFTP 面板即可上传（改用 Tauri v2 原生 drag-drop 事件获取真实路径，取代原来「请改用上传对话框」的提示）

## v1.2.9 更新内容

- **应用内更新**：新增启动后静默检查（有新版本显示顶栏徽标，点击打开设置面板）
- 设置面板新增「下载并安装更新」：应用内流式下载（带进度条）→ sha256 校验 → 自替换 → 自动重启，无需手动下载安装包
- CI 额外发布便携版 exe（`FgmSSH_<版本>_x64-portable.exe`）作为应用内更新载荷，同时保留 NSIS 安装包

## v1.2.8 更新内容

- 新增**设置面板**（工具栏齿轮）：当前版本、一键检查更新、界面语言切换
- 新增**中英双语**：全界面文案（含提示与错误消息）可实时切换并持久化
- **修复终端尺寸不同步**：远端 PTY 与本地窗口尺寸失配，导致输入长命令后删除时光标乱跑、内容错乱
- **修复操作日志**：类型下拉改为按真实操作类型动态生成（原选项与日志实际类型不符，筛选恒为空）；移除失效的「清空」按钮
- 界面精简：移除侧边栏品牌区、标签栏「+」按钮、终端下方状态栏；通知改为顶部居中淡入
- SFTP 搜索栏：去掉左侧放大镜，递归搜索改为图标按钮

## 历史版本

- **`v1.1.0-electron`**（tag）：旧 Electron 版（Windows 便携，~80 MB），已存档于该 tag；master 已迁移至 Tauri v2

## 开源许可

本项目以 **MIT** 协议开源。
