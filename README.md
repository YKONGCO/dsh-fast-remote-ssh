<div align="center">
  <img src="assets/icon.svg" width="88" height="88" alt="Fast Remote SSH" />
  <h1>Fast Remote SSH</h1>
  <p>高性能远程 SSH · Fast, lightweight, Rust-powered remote SSH for DeepSeek Harness.</p>
  <p>基于 Rust 的轻量级远程 SSH 插件，支持多服务器管理、远程命令执行、文件传输、持久化终端及端口转发。</p>

  <p>
    <a href="https://github.com/YKONGCO/dsh-fast-remote-ssh/actions/workflows/build.yml"><img src="https://github.com/YKONGCO/dsh-fast-remote-ssh/actions/workflows/build.yml/badge.svg" alt="build" /></a>
    <a href="https://github.com/YKONGCO/dsh-fast-remote-ssh/releases"><img src="https://img.shields.io/github/v/release/YKONGCO/dsh-fast-remote-ssh" alt="release" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/YKONGCO/dsh-fast-remote-ssh" alt="license" /></a>
  </p>

</div>

## 一、核心特色

- **Rust 内核，快而稳**：SSH 连接池、命令执行、文件传输、端口转发与终端全部由本地 Rust 后端处理，启动快、资源占用低。
- **工具简洁克制**：能力以语义清晰的 `remote_ssh_*` 原生工具暴露，参数直观、返回精炼，不把上下文塞满。
- **标准 / 简洁双模式**：设置页一键切换 Agent 工具模式，简洁模式裁剪工具集，为长会话留出更多上下文。
- **人工 / AI 双审批**：全局审批浮层随手处理，或交给 AI 复用 Harness 当前模型评估风险并给出理由，也可接入自定义 OpenAI 兼容接口。
- **工作台一体化**：服务器、终端、文件与端口转发集中在一个侧边栏面板，支持停靠宿主右侧栏与多标签。

## 二、功能特性

![Fast Remote SSH 功能特性](assets/features.svg)

- **SSH 连接池与跳板机**：直连、多跳与跳板路由统一调度，支持并发限制与空闲回收。
- **命令执行会话**：受控执行命令、命令安全检查、保留会话与可配置等待时间。
- **文件管理与传输**：目录浏览、读写编辑、上传下载、递归传输，内置覆盖/跳过与大小限制策略。
- **交互式终端**：完整终端体验，可停靠到宿主右侧侧边栏，支持多标签与自适应尺寸。
- **端口转发**：本地、远程与动态转发，后台保活、流量统计与快速关闭。
- **人工与 AI 审批**：全局审批浮层随时处理待审批命令；AI 可基于策略自动评估风险并给出理由。
- **权限与安全策略**：按服务器授权操作范围，支持命令策略、只读模式与本地目录限制。
- **操作审计**：记录每次调用的来源、参数、结果与耗时，可按服务器、时间与来源检索并导出。

## 三、安装

### 方式一：从 Releases 安装（推荐，无需本机编译）

打开 [Releases](https://github.com/YKONGCO/dsh-fast-remote-ssh/releases) 下载对应平台的 `.tgz`（或 `.zip`），然后执行：

```bash
# 直接用 Release 里的平台包地址安装（以 Windows x64 v0.4.6 为例）
dsh plugin --profile web add https://github.com/YKONGCO/dsh-fast-remote-ssh/releases/download/v0.4.6/dsh-fast-remote-ssh-0.4.6-win32-x64.tgz
```

也可以下载 `.zip` 解压后按本地目录安装（路径需为绝对路径）：

```bash
dsh plugin --profile web add "C:\Users\you\Downloads\dsh-fast-remote-ssh-0.4.6-win32-x64"
```

Release 提供的平台包：`win32-x64`、`darwin-arm64`、`linux-x64`。

#### 国内 CDN 加速

GitHub 下载缓慢时，可在 Release 下载地址前拼接国内公共加速节点：

```bash
# Windows x64 国内 CDN 加速示例
dsh plugin --profile web add https://gh-proxy.com/https://github.com/YKONGCO/dsh-fast-remote-ssh/releases/download/v0.4.6/dsh-fast-remote-ssh-0.4.6-win32-x64.tgz
```

其他平台替换文件名中的 `win32-x64` 为 `darwin-arm64` 或 `linux-x64` 即可。该 CDN 为第三方公共镜像，仅代理下载 Release 附件；如无法访问，请改用上方的 GitHub 原始地址或自行选择可信的加速节点。

### 方式二：从 GitHub 直接安装

```bash
dsh plugin --profile web add github:YKONGCO/dsh-fast-remote-ssh#v0.4.6
```

`#v0.4.6` 是版本标签，用于锁定与该 Release 对应的代码版本；升级时替换为新的版本标签即可，去掉 `#v0.4.6` 则跟随主分支最新代码。安装脚本会自动下载对应版本的预编译后端（与当前版本号匹配，如该 Release 尚未发布或网络不可达则可能需要本机具备 Rust 工具链）。

### 方式三：在 DSH 界面中填入 Git 地址

打开 DSH 的插件管理界面，在安装入口选择从 Git 地址安装，粘贴带版本标签的仓库地址并确认：

```text
https://github.com/YKONGCO/dsh-fast-remote-ssh#v0.4.6
```

`#v0.4.6` 同样用于锁定版本，升级时改为新版本标签即可。界面安装与命令行 `dsh plugin --profile web add github:YKONGCO/dsh-fast-remote-ssh#v0.4.6` 等效，会拉取对应版本的仓库并准备对应平台的预编译后端。

安装完成后重启 DSH。插件会在 `$DSH_HOME/fast-remote-ssh` 创建数据目录并自动拉起后端，无需手动启动服务。

## 四、使用

### 界面入口

- **全局左侧栏「高性能远程 SSH」面板**：与 Context Insights、Plugins、Automation tasks 并列在全局侧边栏列表，支持折叠为纯图标模式。
- **全局审批浮层**：无论当前停留在会话界面还是其他面板，待审批命令都会以悬浮胶囊提示，点击即可展开审批；收起后保留数量角标。
- **宿主侧边栏联动**：终端会话与远程文件可以停靠到 DSH 右侧侧边栏，与主面板联动使用。
- **设置页**：配置主题、启动页、Agent 工具模式、命令等待时间、执行会话保留策略、本地上传/下载目录等。

### Agent 工具

所有后端能力都以 `remote_ssh_<tool>` 形式的原生工具注册到 DSH，例如：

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

### 审批与保护

- **服务器权限**：按服务器配置 Agent 访问权限，以及命令、文件、上传下载、终端、端口转发等操作权限，支持只读模式。
- **命令检查**：执行前进行 Shell 解析与命令策略校验。
- **双重审批**：既可由用户在全局审批浮层中人工批准/拒绝，也可启用 AI 自动审批；AI 审批默认复用 Harness 当前模型与登录凭据，也可切换为自定义 OpenAI 兼容接口与 API Key，在策略范围内评估风险并附上理由。
- **凭据保护**：API Key 等敏感信息保存在系统凭据库中。
- **完整审计**：每次工具调用都会记录来源（Agent / 手动）、参数、结果与耗时，并可在「操作记录」页面筛选、查看详情与导出。

## 五、安全说明

Fast Remote SSH 作为 DSH 插件运行，会在你授权后代表 Agent 访问远程服务器，使用前请了解以下行为：

- **使用 DSH 的 API 与本地服务**：插件通过 DSH 提供的插件接口注册原生工具（`ctx.tools`）并挂载界面；启用 AI 自动审批时，会调用 DSH 当前配置的模型服务（`llm`）来评估待审批命令，这意味着待审批的命令、相关上下文会被发送给该模型，并可能产生相应的模型调用量与费用。除此之外，插件不会读取或上传你的 DSH 账号凭据。
- **本地后端进程**：插件会自动启动随包的本地后端进程，管理接口仅监听 `127.0.0.1` 并使用随机 Bearer Token 鉴权，拒绝携带 `Origin` 的浏览器请求。
- **本地数据**：设置、审计记录等保存在 `$DSH_HOME/fast-remote-ssh` 目录；SSH 密码、密钥口令及自定义 API Key 等敏感信息保存在系统凭据库。
- **远程操作风险**：AI 生成的命令或文件修改可能存在错误或破坏性。请按服务器配置最小必要权限，保持命令策略与审批开启，对生产环境谨慎授予写权限或关闭审批。
- **兼容性**：插件依赖 DSH 的插件与模型 API，DSH 升级后可能出现不兼容，请使用与当前插件版本匹配的 DSH。
- **下载来源**：请只从本仓库的 GitHub Releases 或可信的加速节点获取安装包。README 中提到的国内 CDN 为第三方公共代理，仅用于加速下载，安装包内容仍来自本仓库的 Release。

## 六、在 Codex 等其他应用中使用

如果希望把远程 SSH 能力用于 Codex、Claude Code、Gemini CLI、Cursor 等支持 MCP 的应用，可以使用同源项目 [Remote SSH Bridge](https://github.com/YKONGCO/Remote-SSH-Brige)：它在本机运行 MCP 服务，将 SSH 服务器接入 AI Agent，可在桌面端统一管理服务器连接、工具权限与操作审批，按仓库内的快速开始配置客户端即可。

## 七、许可证

[MIT](LICENSE)
