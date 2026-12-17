# dsh-remote-ssh

Remote SSH Brige 的 DeepSeek Harness 插件版本：把原有的 Tauri 桌面应用换成 Harness 宿主，保留 Rust 后端（SSH 连接池、命令执行、文件管理、终端、端口转发、审批、审计、SQLite）与 React 业务组件，只替换运行层与通信接口。

## 架构

```
DeepSeek Harness
├── 全局左侧栏「Remote SSH」面板（React，main + sidebar.panellist）
│      │  Typert Remote RPC（remoteSsh/call）
│      ▼
├── 插件宿主（Node）──HTTP + Bearer Token（127.0.0.1）──▶ Rust 管理 API
│      ▲
└── Agent ── 原生工具（remote_ssh_*，ctx.tools）──┘
```

- Agent 工具直接注册在宿主 `ctx.tools` 上（`remote_ssh_list_servers`、`remote_ssh_exec`、`remote_ssh_read_file` 等），不再依赖 `@deepseek-ai/dsh-mcp-client`、profile patch 注入或凭据模板。
- 工具调用经管理 API 的 `/api/mcp_tool` 转发到后端，后端仍按 `source = "mcp"` 执行：权限、命令安全检查、人工/AI 审批与审计语义和 MCP 完全一致。
- 管理接口仅监听 `127.0.0.1`，强制 Bearer Token 鉴权，并拒绝带 `Origin` 头的浏览器请求。

## 目录

```
core/                 # Rust 后端（源自 src-tauri，已移除全部 Tauri 依赖）
  src/admin.rs        # 管理 API（Axum），含 mcp_tools / mcp_tool 原生工具桥接
  src/mcp/mod.rs      # 工具定义与无会话调用入口 invoke_tool
  src/bin/core.rs     # 可执行入口：启动 MCP 服务 + 管理 API
src/
  index.ts            # Harness 插件宿主入口：挂载服务、绑定 ctx.tools
  service.ts          # Rust 进程生命周期、管理 API 代理、原生工具注册
  host-tools.ts       # 后端工具描述 → DSH ToolDefinition 适配
  mcp-patch.ts        # 清理旧版写入 profile 的 MCP 客户端条目
  wire.ts             # Typert 调用描述符（host 与 client 共用）
  typert.host.ts      # Typert host manifest
  client/             # 迁移后的 React 前端
scripts/build.mjs     # 构建 dist/index.js、dist/typert.js、dist/client.js
cordis.patch.yml      # bundle 配置层
```

## 构建

```bash
# 1. Rust 后端
cargo build --release --manifest-path core/Cargo.toml --bin dsh-remote-ssh-core
mkdir -p bin/win32-x64 && cp core/target/release/dsh-remote-ssh-core.exe bin/win32-x64/

# 2. 插件（宿主 + 客户端 bundle）
npm install
npm run build
```

`bin/<platform>-<arch>/dsh-remote-ssh-core[.exe]` 是插件运行时查找后端的位置，支持
`win32-x64`、`darwin-arm64`、`darwin-x64`、`linux-x64`。

仓库已提交构建好的 `dist/`，从 GitHub 安装时无需再构建前端；`prepare` 脚本会在缺少预编译后端时尝试用本机 `cargo` 构建，失败不会阻断安装。

## 安装

```
dsh plugin --profile web add github:YKONGCO/dsh-remote-ssh
```

安装后重启 DSH。插件启动时会：

1. 在 `$DSH_HOME/remote-ssh` 创建数据目录并拉起 Rust 后端；
2. 通过管理 API 读取后端工具清单，以 `remote_ssh_<tool>` 为名直接注册到宿主 `ctx.tools`；
3. 自动清理旧版本写入 profile `cordis.patch.yml` 的 `dsh-remote-ssh-mcp` 条目（避免失效的 `!!js Bearer …` 行继续报错）；
4. 插件卸载或禁用时注销工具并结束后端进程。

界面入口：

- **全局会话左侧栏 `Remote SSH`**：与 `Context Insights` / `Plugins` / `Automation tasks` 同一面板列表（`sidebar.panellist` 项 + `main` 主面板）；
- **命令审批栏**：注册在框架级 `shell.overlay`，在会话界面与 Remote SSH 页面都能显示待审批请求，点击胶囊展开审批面板；
- 设置内仍保留 Remote SSH 配置页与右侧栏终端/远程文件联动入口。

界面外层包了一层错误边界：渲染异常会在页面内直接显示堆栈，而不是被宿主槽位机制静默退位成空白。

## 插件配置（cordis.patch.yml）

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `dataDir` | `$DSH_HOME/remote-ssh` | SQLite、凭据与设置目录 |
| `binaryPath` | 自动探测 `bin/` | 后端可执行文件路径 |
| `adminPort` | 自动分配空闲端口 | 管理 API 端口（仅 127.0.0.1） |
| `mcpRegistration` | `native` | `native` / 旧值 `patch` 注册原生工具；`off` 关闭工具注册 |
| `serverName` | `remote_ssh` | 旧版配置兼容保留（原生工具名固定 `remote_ssh_*`） |

后端 MCP 服务端口与桌面应用错开：默认 **19920**（桌面应用为 18920）；管理 API 默认自动分配空闲端口。插件数据目录里若存有旧版写入的 18920，启动时会一次性迁移到 19920。

## 与原项目的差异

保留：SSH 连接池与跳板机、命令执行与执行会话、文件管理与传输、交互式终端、端口转发、服务器备注、权限与命令安全检查、人工/AI 审批、操作审计、SQLite 与凭据存储、后端 MCP Server。业务逻辑、数据库结构、工具参数与安全机制未改动。

移除：Tauri 窗口与托盘、桌面自动更新、MCP 客户端一键配置（Claude/Cursor 等）、原生文件对话框、窗口拖拽上传。

替代：

- 原生文件对话框 → 宿主 `uiWorkspace.pickDirectory()` 目录选择器，回退为页面内路径输入框；
- 剪贴板 → 浏览器剪贴板 API；
- 审计导出 → 后端返回 JSON，浏览器触发下载。

## 已知限制

- 原生工具注册依赖宿主的 `ctx.tools` 服务（DSH 0.3.0 已具备）；缺少时不会注册任何 Agent 工具。
- 插件页面样式（含 Tailwind 基础层）以全局 `<style>` 注入，尚未做宿主作用域隔离。
- 原前端测试中依赖浏览器演示模式与 Tauri mock 的用例已移除。

## 许可证

MIT（沿用 Remote-SSH-Brige）。
