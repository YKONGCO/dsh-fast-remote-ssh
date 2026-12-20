<div align="center">
  <img src="assets/icon.svg" width="88" height="88" alt="Remote SSH" />
  <h1>dsh-remote-ssh</h1>
  <p>为 DeepSeek Harness 打造的远程服务器访问插件：原生 Agent 工具 + 完整操作工作台。</p>

  <p>
    <a href="https://github.com/YKONGCO/dsh-remote-ssh/actions/workflows/build.yml"><img src="https://github.com/YKONGCO/dsh-remote-ssh/actions/workflows/build.yml/badge.svg" alt="build" /></a>
    <a href="https://github.com/YKONGCO/dsh-remote-ssh/releases"><img src="https://img.shields.io/github/v/release/YKONGCO/dsh-remote-ssh" alt="release" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/YKONGCO/dsh-remote-ssh" alt="license" /></a>
  </p>

</div>

**dsh-remote-ssh** 把受权限管控的远程 SSH 能力带进 DeepSeek Harness：Agent 通过直接注册在宿主上的原生工具管理多台服务器，用户则在全局侧边栏面板、全局审批浮层、交互式终端与设置页中完成日常运维。

## 架构

![dsh-remote-ssh 架构](assets/architecture.svg)

- **原生 Agent 工具**：后端工具集以 `remote_ssh_*` 名称直接注册到宿主 `ctx.tools`，由插件宿主负责桥接与生命周期管理，无需额外配置客户端。
- **Typert RPC 工作台**：React 界面通过 Typert Remote 调用插件宿主，由宿主转发到本地 Rust 后端。
- **Rust Core**：负责 SSH 连接池与跳板机、命令执行、文件管理与传输、交互式终端、端口转发、审批校验、SQLite 存储与操作审计。
- **本地安全边界**：管理 API 仅监听 `127.0.0.1`，强制 Bearer Token 鉴权，并拒绝携带 `Origin` 的浏览器请求。

## 功能特性

![dsh-remote-ssh 功能特性](assets/features.svg)

- **SSH 连接池与跳板机**：直连、多跳与跳板路由统一调度，支持并发限制与空闲回收。
- **命令执行会话**：受控执行命令、命令安全检查、保留会话与可配置等待时间。
- **文件管理与传输**：目录浏览、读写编辑、上传下载、递归传输，内置覆盖/跳过与大小限制策略。
- **交互式终端**：完整终端体验，可停靠到宿主右侧侧边栏，支持多标签与自适应尺寸。
- **端口转发**：本地、远程与动态转发，后台保活、流量统计与快速关闭。
- **人工与 AI 审批**：全局审批浮层随时处理待审批命令；AI 可基于策略自动评估风险并给出理由。
- **权限与安全策略**：按服务器授权操作范围，支持命令策略、只读模式与本地目录限制。
- **操作审计**：记录每次调用的来源、参数、结果与耗时，可按服务器、时间与来源检索并导出。

## 安装

### 方式一：从 Releases 安装（推荐，无需本机编译）

打开 [Releases](https://github.com/YKONGCO/dsh-remote-ssh/releases) 下载对应平台的 `.tgz`（或 `.zip`），然后执行：

```bash
# 直接用 Release 里的平台包地址安装（以 Windows x64 v0.4.5 为例）
dsh plugin --profile web add https://github.com/YKONGCO/dsh-remote-ssh/releases/download/v0.4.5/dsh-remote-ssh-0.4.5-win32-x64.tgz
```

也可以下载 `.zip` 解压后按本地目录安装（路径需为绝对路径）：

```bash
dsh plugin --profile web add "C:\Users\you\Downloads\dsh-remote-ssh-0.4.5-win32-x64"
```

Release 提供的平台包：`win32-x64`、`darwin-arm64`、`linux-x64`（其他平台可按下文自行编译后端）。

### 方式二：从 GitHub 直接安装

```bash
dsh plugin --profile web add github:YKONGCO/dsh-remote-ssh
```

安装时 `prepare` 脚本会自动从对应版本的 Release 下载本机平台后端；若下载失败且本机装有 Rust 工具链，则回退到现场编译。

### 方式三：克隆仓库本地安装

```bash
git clone https://github.com/YKONGCO/dsh-remote-ssh.git
dsh plugin --profile web add "$(pwd)/dsh-remote-ssh"
```

安装后重启 DSH。插件会在 `$DSH_HOME/remote-ssh` 创建数据目录并自动拉起 Rust 后端，无需手动启动服务。

## 使用

### 界面入口

- **全局左侧栏「Remote SSH」面板**：与 Context Insights、Plugins、Automation tasks 并列在全局侧边栏列表，支持折叠为纯图标模式。
- **全局审批浮层**：无论当前停留在会话界面还是其他面板，待审批命令都会以悬浮胶囊提示，点击即可展开审批；收起后保留数量角标。
- **宿主侧边栏联动**：终端会话与远程文件可以停靠到 DSH 右侧侧边栏，与主面板联动使用。
- **设置页**：配置主题、启动页、Agent 工具模式、命令等待时间、执行会话保留策略、本地上传/下载目录等。

### Agent 工具

所有后端能力都注册为 `remote_ssh_<tool>` 形式的原生工具，例如：

| 工具 | 说明 |
| --- | --- |
| `remote_ssh_list_servers` / `remote_ssh_server_info` | 查看可用服务器列表、能力与限制 |
| `remote_ssh_server_notes` | 更新服务器备注 |
| `remote_ssh_exec` / `remote_ssh_exec_approved` | 执行远程命令 / 带审批执行远程命令 |
| `remote_ssh_exec_session` | 管理命令执行会话 |
| `remote_ssh_list_files` / `remote_ssh_stat_file` | 浏览远程目录与文件元信息 |
| `remote_ssh_read_file` / `remote_ssh_write_file` / `remote_ssh_edit_file` | 读取、创建或覆盖、精确替换编辑远程文件 |
| `remote_ssh_remove_path` | 删除远程文件或目录 |
| `remote_ssh_upload_file` / `remote_ssh_download_file` / `remote_ssh_transfer` | 上传、下载与管理文件传输任务 |
| `remote_ssh_terminal` | 管理交互式远程 Shell 会话 |
| `remote_ssh_port_forward` | 创建与管理端口转发 |

工具的可用范围取决于服务器权限、命令策略与当前工具模式；设置页中可切换标准/简洁模式以减少上下文开销。

### 审批与安全

- **服务器权限**：按服务器配置 Agent 访问权限，以及命令、文件、上传下载、终端、端口转发等操作权限，支持只读模式。
- **命令检查**：执行前进行 Shell 解析与命令策略校验。
- **双重审批**：既可由用户在全局审批浮层中人工批准/拒绝，也可启用 AI 自动审批；AI 审批默认复用 Harness 当前模型与登录凭据，也可切换为自定义 OpenAI 兼容接口与 API Key，在策略范围内评估风险并附上理由。
- **凭据保护**：API Key 等敏感信息保存在系统凭据库中。
- **完整审计**：每次工具调用都会记录来源（Agent / 手动）、参数、结果与耗时，并可在「操作记录」页面筛选、查看详情与导出。

## 配置

插件在 `cordis.patch.yml` 中挂载，支持以下配置项：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `dataDir` | `$DSH_HOME/remote-ssh` | SQLite、凭据与设置的数据目录 |
| `binaryPath` | 自动探测 `bin/` | 后端可执行文件路径 |
| `adminPort` | 自动分配空闲端口 | 本机管理 API 端口（仅 `127.0.0.1`） |
| `mcpRegistration` | `native` | `native` 通过 `ctx.tools` 注册原生工具；`off` 关闭工具注册 |

## 目录结构

```text
core/                     # Rust 后端（SSH、审批、审计、SQLite、管理 API）
  src/admin.rs            # Axum 管理 API 与工具桥接
  src/mcp/mod.rs          # 工具定义与执行入口
  src/bin/core.rs         # 后端可执行文件入口
src/
  index.ts                # DSH 插件入口：挂载服务并绑定 ctx.tools
  service.ts              # 后端进程生命周期、管理 API 代理、原生工具注册
  host-tools.ts           # 后端工具元数据 → DSH ToolDefinition 适配
  wire.ts / typert.host.ts# Typert 调用描述符与宿主 manifest
  client/                 # React 前端（工作台、审批、终端、文件、设置）
assets/                   # 图标与 README 功能架构 SVG
bin/<platform>-<arch>/    # 各平台预编译后端可执行文件
scripts/build.mjs         # 构建 dist/index.js、dist/typert.js、dist/client.js
```

## 开发与构建

需要 Node.js `^22.19.0 || >=24.9.0` 与 Rust stable。

```bash
npm install
npm run typecheck
npm test
npm run build
```

构建 Rust 后端：

```bash
cargo build --release --manifest-path core/Cargo.toml --bin dsh-remote-ssh-core
```

将可执行文件放到 `bin/<platform>-<arch>/`（支持 `win32-x64`、`darwin-arm64`、`darwin-x64`、`linux-x64`）。仓库已提交构建好的 `dist/`，从 GitHub 安装时无需再构建前端。

### 发布新版本

推送 `v*` 标签即可触发完整发布流程：GitHub Actions 会为 Windows、macOS、Linux 构建后端，组装各平台的 `.tgz` / `.zip` 插件包与独立后端二进制，并自动上传到对应的 GitHub Release：

```bash
npm version patch --no-git-tag-version
git add -A && git commit -m "chore: release"
git tag v0.4.5 && git push origin main v0.4.5
```

## 许可证

[MIT](LICENSE)
