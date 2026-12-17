# dsh-remote-ssh

Remote SSH Brige 的 DeepSeek Harness 插件版本：把原有的 Tauri 桌面应用换成 Harness 宿主，保留 Rust 后端（SSH 连接池、命令执行、文件管理、终端、端口转发、审批、审计、SQLite、MCP Server）与 React 业务组件，只替换运行层与通信接口。

## 架构

```
DeepSeek Harness
├── Agent ──原生 MCP Client──▶ Remote SSH MCP Server（Rust，Streamable HTTP）
└── 插件页面（React，设置 → 插件 → Remote SSH）
        │  Typert Remote RPC（remoteSsh/call）
        ▼
    插件宿主（Node）──HTTP + Bearer Token（127.0.0.1）──▶ Rust 管理 API
```

- 管理接口与 Agent 的 MCP 工具相互隔离：Agent 只能通过 MCP 工具访问被授权的服务器能力，不能调用管理接口、不能审批自身请求。
- 管理 API 仅监听 `127.0.0.1`，强制 Bearer Token 鉴权，并拒绝带 `Origin` 头的浏览器请求。

## 目录

```
core/                 # Rust 后端（源自 src-tauri，已移除全部 Tauri 依赖）
  src/admin.rs        # 管理 API（Axum），由原 desktop.rs 的 Tauri Commands 迁移而来
  src/bin/core.rs     # 可执行入口：启动 MCP 服务 + 管理 API
src/
  index.ts            # Harness 插件宿主入口
  service.ts          # Rust 进程生命周期、管理 API 代理、MCP 自动注册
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
2. 通过管理 API 读取 MCP 状态与 Token；
3. 把 Token 交给宿主 `ctx.credentials` 保存，再通过 `ctx.configEditor` 写入并**立即启动** `@deepseek-ai/dsh-mcp-client` 行（无需再重启一次），行内 Token 用 `${credential:DSH_REMOTE_SSH_MCP_TOKEN}` 模板引用，不落明文；后端端口变化时会改写同一行；
4. 插件卸载或禁用时结束后端进程。

界面入口（两处同时注册，任一宿主版本都能看到）：

- **设置 → Remote SSH**：`settings.section` + `settings.section.icon`，与官方插件注册设置页的方式一致；
- **插件 → Remote SSH**：DSH 0.3.0 的 `plugins.tab` 槽位（旧版本回退到 `settings.plugins.tab`）。

界面外层包了一层错误边界：渲染异常会在页面内直接显示堆栈，而不是被宿主槽位机制静默退位成空白。

## 插件配置（cordis.patch.yml）

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `dataDir` | `$DSH_HOME/remote-ssh` | SQLite、凭据与设置目录 |
| `binaryPath` | 自动探测 `bin/` | 后端可执行文件路径 |
| `adminPort` | 自动分配空闲端口 | 管理 API 端口（仅 127.0.0.1） |

端口与桌面应用错开：MCP 默认 **19920**（桌面应用为 18920），管理 API 默认 19921 且由插件自动分配空闲端口。插件数据目录里若存有旧版写入的 18920，启动时会一次性迁移到 19920。
| `mcpRegistration` | `patch` | `patch` 自动写入 MCP 条目，`off` 关闭 |
| `serverName` | `remote_ssh` | MCP 工具命名空间 |
| `mcpTokenMode` | `credential` | `credential` 走 `ctx.credentials` + 模板并立即启动；`env` / `plain` 退回写 patch，需重启 |

## 与原项目的差异

保留：SSH 连接池与跳板机、命令执行与执行会话、文件管理与传输、交互式终端、端口转发、服务器备注、权限与命令安全检查、人工/AI 审批、操作审计、SQLite 与凭据存储、MCP Server。业务逻辑、数据库结构、工具参数与安全机制未改动。

移除：Tauri 窗口与托盘、桌面自动更新、MCP 客户端一键配置（Claude/Cursor 等）、原生文件对话框、窗口拖拽上传。

替代：

- 原生文件对话框 → 页面内路径输入框（上传/下载/授权目录由宿主进程读写本地路径）；
- 剪贴板 → 浏览器剪贴板 API；
- 审计导出 → 后端返回 JSON，浏览器触发下载。

## 已知限制（初始版本）

- 插件页面样式（含 Tailwind 基础层）以全局 `<style>` 注入，尚未做宿主作用域隔离。
- MCP 自动注册依赖宿主的 `configEditor` 与 `credentials` 服务（DSH 0.3.0 已具备）；缺少时回退为追加 patch，需重启 DSH。
- 客户端 bundle 依赖宿主的 `react` / `react-dom` 模块表，未在真实 DSH 环境中做端到端验证。
- 原前端测试中依赖浏览器演示模式与 Tauri mock 的用例已移除，其余用例保留在 `src/client/tests/`。

## 许可证

MIT（沿用 Remote-SSH-Brige）。
