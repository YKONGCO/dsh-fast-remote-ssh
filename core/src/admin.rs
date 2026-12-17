use crate::{
    config, database, mcp, model, security, ssh,
    state::{self, AppState},
    transfer,
};
use axum::{
    extract::{Path, Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::sync::Arc;
use subtle::ConstantTimeEq;
use tokio_util::sync::CancellationToken;

const SOURCE: &str = "desktop";

#[derive(Clone)]
pub struct AdminContext {
    state: Arc<AppState>,
    token: Arc<String>,
}

pub struct AdminError {
    status: StatusCode,
    message: String,
}

impl AdminError {
    fn bad_request(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: message.into(),
        }
    }

    fn unauthorized(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            message: message.into(),
        }
    }
}

impl IntoResponse for AdminError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(json!({ "error": self.message, "ok": false })),
        )
            .into_response()
    }
}

type AdminResult = Result<Json<Value>, AdminError>;

fn failure(error: anyhow::Error) -> AdminError {
    AdminError::bad_request(format!("{error:#}"))
}

fn field<T: DeserializeOwned>(args: &Value, name: &str) -> anyhow::Result<T> {
    let value = args
        .get(name)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("缺少参数 {name}"))?;
    serde_json::from_value(value)
        .map_err(|error| anyhow::anyhow!("参数 {name} 无效：{error}"))
}

fn optional<T: DeserializeOwned>(args: &Value, name: &str) -> anyhow::Result<Option<T>> {
    match args.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => serde_json::from_value(value.clone())
            .map(Some)
            .map_err(|error| anyhow::anyhow!("参数 {name} 无效：{error}")),
    }
}

async fn authorize(
    State(context): State<AdminContext>,
    request: Request,
    next: Next,
) -> Result<Response, AdminError> {
    if request.headers().contains_key("origin") {
        return Err(AdminError::bad_request("管理接口不接受浏览器来源请求"));
    }
    let header = request
        .headers()
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .ok_or_else(|| AdminError::unauthorized("缺少管理 Token"))?;
    if header
        .as_bytes()
        .ct_eq(context.token.as_bytes())
        .unwrap_u8()
        == 0
    {
        return Err(AdminError::unauthorized("管理 Token 无效"));
    }
    Ok(next.run(request).await)
}

async fn health(State(context): State<AdminContext>) -> Json<Value> {
    let status = context.state.mcp.lock().unwrap().clone();
    Json(json!({
        "ok": true,
        "mcp": {
            "running": status.running,
            "host": status.host,
            "port": status.port,
            "error": status.error,
        }
    }))
}

async fn dispatch(
    State(context): State<AdminContext>,
    Path(command): Path<String>,
    Json(args): Json<Value>,
) -> AdminResult {
    let args = if args.is_null() { json!({}) } else { args };
    run(&context.state, &command, args)
        .await
        .map(Json)
        .map_err(failure)
}

fn batch_result(result: Value) -> Value {
    if result.get("group_id").is_some() {
        result
    } else {
        json!({"tasks":[result],"queued":1,"rejected":0,"group":null})
    }
}

fn protected_rules() -> Value {
    let rules: Vec<Value> = security::policy::BUILTIN_RULES
        .iter()
        .map(|rule| {
            json!({
                "id": rule.id,
                "command": rule.command,
                "arguments": rule.arguments,
                "reason": rule.reason,
            })
        })
        .chain(std::iter::once(json!({
            "id": security::policy::MKFS_RULE_ID,
            "command": "mkfs.*",
            "arguments": [],
            "reason": "Formats a filesystem; existing data is destroyed",
        })))
        .collect();
    json!({ "builtin": rules })
}

fn local_name(path: &std::path::Path) -> anyhow::Result<String> {
    path.file_name()
        .and_then(|name| name.to_str())
        .map(|name| name.to_owned())
        .ok_or_else(|| anyhow::anyhow!("本地路径无效"))
}

fn check_name(name: &str) -> anyhow::Result<()> {
    if name.is_empty() || name.contains(['/', '\\', '\0']) {
        anyhow::bail!("文件名无效");
    }
    Ok(())
}

async fn run(state: &Arc<AppState>, command: &str, args: Value) -> anyhow::Result<Value> {
    match command {
        "snapshot" => Ok(state.snapshot_with_audits(false)),
        "runtime_settings" => Ok(serde_json::to_value(
            state.settings.lock().unwrap().clone(),
        )?),
        "protected_rules" => Ok(protected_rules()),
        "ai_approval_key_configured" => {
            Ok(json!(matches!(config::read_ai_api_key(), Ok(Some(_)))))
        }
        "mcp_status" => Ok(serde_json::to_value(state.mcp.lock().unwrap().clone())?),
        "pending_approvals" => Ok(serde_json::to_value(state.approvals.list())?),
        "list_exec_sessions" => Ok(json!({ "sessions": state.exec_sessions.list() })),
        "audit_page" => {
            let query: database::AuditQuery = field(&args, "query")?;
            let state = state.clone();
            let page = tokio::task::spawn_blocking(move || state.audit_page(&query)).await??;
            Ok(serde_json::to_value(page)?)
        }
        "audit_details" => {
            let id: String = field(&args, "id")?;
            Ok(serde_json::to_value(state.audit_details(&id)?)?)
        }
        "export_audits" => {
            let query: database::AuditQuery = field(&args, "query")?;
            let state = state.clone();
            let body = tokio::task::spawn_blocking(move || -> anyhow::Result<String> {
                let mut buffer: Vec<u8> = Vec::new();
                state
                    .database
                    .lock()
                    .unwrap()
                    .export_audits(&query, &mut buffer)?;
                Ok(String::from_utf8(buffer)?)
            })
            .await??;
            Ok(json!({ "json": body }))
        }
        "delete_audits" => {
            let range: database::AuditDeleteRange = field(&args, "range")?;
            let state = state.clone();
            let deleted = tokio::task::spawn_blocking(move || state.delete_audits(&range)).await??;
            Ok(json!(deleted))
        }
        "route_impact" => {
            let id: String = field(&args, "id")?;
            Ok(state.route_impact(&id))
        }
        "save_server" => {
            let server: model::Server = field(&args, "server")?;
            let secret: Option<String> = optional(&args, "secret")?;
            let login_path_update: Option<model::LoginPathUpdate> =
                optional(&args, "loginPathUpdate")?;
            let notes_update: Option<String> = optional(&args, "notesUpdate")?;
            let state = state.clone();
            let saved = tokio::task::spawn_blocking(move || {
                state.save_server_with_notes(server, secret, login_path_update, notes_update)
            })
            .await??;
            Ok(serde_json::to_value(saved)?)
        }
        "sync_login_path" => {
            let id: String = field(&args, "id")?;
            let state = state.clone();
            let server = tokio::task::spawn_blocking(move || state.sync_login_path(&id)).await??;
            Ok(serde_json::to_value(server)?)
        }
        "remove_server" => {
            let id: String = field(&args, "id")?;
            let state = state.clone();
            tokio::task::spawn_blocking(move || state.remove_server(&id)).await??;
            Ok(Value::Null)
        }
        "probe_host" => {
            let id: String = field(&args, "id")?;
            let route = state.route(&id)?;
            let settings = state.settings.lock().unwrap().clone();
            let fingerprint =
                tokio::task::spawn_blocking(move || ssh::probe_fingerprint(&route, &settings))
                    .await??;
            Ok(json!(fingerprint))
        }
        "operate" => {
            let op: model::Operation = field(&args, "op")?;
            if matches!(op.kind.as_str(), "upload" | "download") {
                anyhow::bail!("请使用 upload_file / download_file 文件流传输接口");
            }
            Ok(state::execute(state.clone(), op, SOURCE).await?)
        }
        "save_runtime_settings" => {
            let settings: model::RuntimeSettings = field(&args, "settings")?;
            let saved = state.save_settings(settings)?;
            Ok(serde_json::to_value(saved)?)
        }
        "save_ai_approval" => {
            let settings: model::AiApprovalSettings = field(&args, "settings")?;
            let api_key: Option<String> = optional(&args, "apiKey")?;
            let state = state.clone();
            let saved =
                tokio::task::spawn_blocking(move || state.save_ai_approval(settings, api_key))
                    .await??;
            Ok(serde_json::to_value(saved)?)
        }
        "test_ai_approval" => {
            let mut settings: model::AiApprovalSettings = field(&args, "settings")?;
            let api_key: Option<String> = optional(&args, "apiKey")?;
            settings.base_url = settings.base_url.trim().to_string();
            settings.model = settings.model.trim().to_string();
            let key = match api_key
                .map(|key| key.trim().to_string())
                .filter(|key| !key.is_empty())
            {
                Some(key) => key,
                None => tokio::task::spawn_blocking(config::read_ai_api_key)
                    .await??
                    .ok_or_else(|| anyhow::anyhow!("请填写 API Key"))?,
            };
            settings.enabled = true;
            security::ai_approval::validate_settings(&settings, &key)?;
            Ok(json!(security::ai_approval::test_connection(&settings, &key).await?))
        }
        "list_port_forwards" => {
            let state = state.clone();
            let items = tokio::task::spawn_blocking(move || state.tunnels.history(&state)).await??;
            Ok(json!({ "tunnels": items }))
        }
        "delete_port_forward" => {
            let id: String = field(&args, "id")?;
            let state = state.clone();
            tokio::task::spawn_blocking(move || state.tunnels.delete(&state, &id)).await??;
            Ok(Value::Null)
        }
        "port_forward" => {
            let args: mcp::args::PortForwardArgs = field(&args, "args")?;
            Ok(state::execute(state.clone(), args.into(), SOURCE).await?)
        }
        "exec_session" => {
            let server_id: String = field(&args, "serverId")?;
            let session_id: String = field(&args, "sessionId")?;
            let action: String = field(&args, "action")?;
            let cursor: Option<u64> = optional(&args, "cursor")?;
            let shared = state.clone();
            tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
                let op = model::Operation {
                    kind: "exec_session".into(),
                    server_id: server_id.clone(),
                    session_id,
                    session_action: action,
                    cursor: cursor.unwrap_or(0),
                    ..Default::default()
                };
                let result = shared.exec_sessions.operate_desktop(&op);
                if op.session_action == "close" {
                    let server = shared.server(&server_id).unwrap_or_else(|_| model::Server {
                        id: server_id.clone(),
                        name: server_id,
                        ..Default::default()
                    });
                    if let Err(error) = shared.log(&server, SOURCE, &op, &result, 0) {
                        eprintln!("Audit write failed after closing an execution session: {error:#}");
                    }
                }
                result
            })
            .await?
            .map_err(Into::into)
        }
        "resolve_approval" => {
            let id: String = field(&args, "id")?;
            let approved: bool = field(&args, "approved")?;
            state.resolve_approval(&id, approved)?;
            Ok(Value::Null)
        }
        "start_mcp" => {
            let port: u16 = field(&args, "port")?;
            let host: Option<String> = optional(&args, "host")?;
            let status = mcp::start_on(
                state.clone(),
                port,
                host.as_deref().unwrap_or("127.0.0.1"),
            )
            .await?;
            Ok(serde_json::to_value(status)?)
        }
        "stop_mcp" => {
            mcp::stop(state.clone()).await?;
            Ok(Value::Null)
        }
        "rotate_mcp_token" => {
            let _guard = state.service_lock.lock().await;
            let shared = state.clone();
            tokio::task::spawn_blocking(move || mcp::rotate_token(&shared)).await??;
            let status = state.mcp.lock().unwrap().clone();
            Ok(serde_json::to_value(status)?)
        }
        "transfer" => {
            let server_id: String = field(&args, "serverId")?;
            let action: String = field(&args, "action")?;
            let transfer_id: Option<String> = optional(&args, "transferId")?;
            let version: Option<u64> = optional(&args, "version")?;
            let wait_secs: Option<u64> = optional(&args, "waitSecs")?;
            let priority: Option<i32> = optional(&args, "priority")?;
            let bandwidth_kib: Option<u64> = optional(&args, "bandwidthKib")?;
            Ok(state
                .transfers
                .operate(
                    state,
                    &model::Operation {
                        kind: "transfer".into(),
                        server_id,
                        transfer_action: action,
                        transfer_id: transfer_id.unwrap_or_default(),
                        version,
                        wait_secs: wait_secs.unwrap_or(0),
                        priority,
                        bandwidth_kib,
                        ..Default::default()
                    },
                    SOURCE,
                )
                .await?)
        }
        "upload_paths" => {
            let server_id: String = field(&args, "serverId")?;
            let remote_dir: String = field(&args, "remoteDir")?;
            let paths: Vec<String> = field(&args, "paths")?;
            let server = state.server(&server_id)?;
            let items = transfer::planner::upload_items(&server.root, &remote_dir, paths)?;
            let request = transfer::planner::TransferRequest {
                server_id,
                items,
                recursive: true,
                overwrite: false,
                skip_existing: true,
            };
            let result = transfer::planner::start(
                state.clone(),
                transfer::planner::Direction::Upload,
                request,
                transfer::planner::StartOptions::default(),
                SOURCE,
            )
            .await?;
            Ok(batch_result(result))
        }
        "upload_file" => {
            let server_id: String = field(&args, "serverId")?;
            let remote_dir: String = field(&args, "remoteDir")?;
            let local_path: String = field(&args, "localPath")?;
            let local = std::path::PathBuf::from(&local_path);
            let name = local_name(&local)?;
            check_name(&name)?;
            let spec = transfer::TransferSpec {
                local_path,
                remote_path: format!("{}/{}", remote_dir.trim_end_matches('/'), name),
                overwrite: false,
                size: None,
                sha256: None,
                create_parents: false,
                skip_existing: false,
                directory: false,
            };
            let result = transfer::start(
                state.clone(),
                model::Operation {
                    kind: "upload_file".into(),
                    server_id,
                    transfer_request: Some(spec),
                    ..Default::default()
                },
                SOURCE,
            )
            .await?;
            Ok(result)
        }
        "download_file" => {
            let server_id: String = field(&args, "serverId")?;
            let path: String = field(&args, "path")?;
            let local_path: String = field(&args, "localPath")?;
            let spec = transfer::TransferSpec {
                local_path,
                remote_path: path,
                overwrite: true,
                size: None,
                sha256: None,
                create_parents: false,
                skip_existing: false,
                directory: false,
            };
            let result = transfer::start(
                state.clone(),
                model::Operation {
                    kind: "download_file".into(),
                    server_id,
                    transfer_request: Some(spec),
                    ..Default::default()
                },
                SOURCE,
            )
            .await?;
            Ok(result)
        }
        "pick_transfer_batch" => {
            let server_id: String = field(&args, "serverId")?;
            let remote_path: String = field(&args, "remotePath")?;
            let direction: String = field(&args, "direction")?;
            let directory: bool = field(&args, "directory")?;
            let local_paths: Vec<String> = field(&args, "localPaths")?;
            let upload = direction == "upload";
            if !upload && direction != "download" {
                anyhow::bail!("Invalid transfer direction");
            }
            if local_paths.is_empty() {
                anyhow::bail!("请填写本地路径");
            }
            let mut items = Vec::new();
            for local in local_paths {
                let path = std::path::PathBuf::from(&local);
                let name = if upload {
                    local_name(&path)?
                } else {
                    remote_path
                        .trim_end_matches('/')
                        .rsplit('/')
                        .next()
                        .filter(|value| !value.is_empty() && *value != "." && *value != "..")
                        .ok_or_else(|| anyhow::anyhow!("Invalid remote directory name"))?
                        .to_owned()
                };
                check_name(&name)?;
                items.push(transfer::planner::TransferItem {
                    local_path: if upload {
                        local.clone()
                    } else {
                        path.join(&name).to_string_lossy().into_owned()
                    },
                    remote_path: if upload {
                        format!("{}/{}", remote_path.trim_end_matches('/'), name)
                    } else {
                        remote_path.clone()
                    },
                });
            }
            let request = transfer::planner::TransferRequest {
                server_id,
                items,
                recursive: directory,
                overwrite: false,
                skip_existing: true,
            };
            let result = transfer::planner::start(
                state.clone(),
                if upload {
                    transfer::planner::Direction::Upload
                } else {
                    transfer::planner::Direction::Download
                },
                request,
                transfer::planner::StartOptions::default(),
                SOURCE,
            )
            .await?;
            Ok(batch_result(result))
        }
        "reveal_transfer" => {
            let server_id: String = field(&args, "serverId")?;
            let transfer_id: String = field(&args, "transferId")?;
            let file = state
                .transfers
                .completed_local_file(&server_id, &transfer_id)?;
            #[cfg(target_os = "windows")]
            let mut command = {
                let mut command = std::process::Command::new("explorer.exe");
                command.arg("/select,").arg(&file);
                command
            };
            #[cfg(target_os = "macos")]
            let mut command = {
                let mut command = std::process::Command::new("open");
                command.arg("-R").arg(&file);
                command
            };
            #[cfg(all(unix, not(target_os = "macos")))]
            let mut command = {
                let mut command = std::process::Command::new("xdg-open");
                command.arg(file.parent().ok_or_else(|| anyhow::anyhow!("文件没有所在目录"))?);
                command
            };
            command
                .spawn()
                .map_err(|error| anyhow::anyhow!("无法打开文件所在目录：{error}"))?;
            Ok(Value::Null)
        }
        "mcp_tools" => {
            let mcp = mcp::RemoteMcp::new(state.clone());
            Ok(json!(mcp.registered_tools_json()))
        }
        "mcp_tool" => {
            let name: String = field(&args, "name")?;
            let arguments: Value = args.get("arguments").cloned().unwrap_or(Value::Null);
            let mcp = mcp::RemoteMcp::new(state.clone());
            let result = mcp.invoke_tool(&name, arguments).await;
            let text = result
                .content
                .iter()
                .filter_map(|block| block.as_text().map(|content| content.text.clone()))
                .collect::<Vec<_>>()
                .join("\n");
            Ok(json!({
                "isError": result.is_error.unwrap_or(false),
                "text": text,
            }))
        }
        other => anyhow::bail!("未知管理命令：{other}"),
    }
}

pub async fn serve(
    state: Arc<AppState>,
    host: &str,
    port: u16,
    token: String,
    cancel: CancellationToken,
) -> anyhow::Result<()> {
    let address: std::net::IpAddr = host
        .trim()
        .parse()
        .map_err(|_| anyhow::anyhow!("管理接口监听地址无效"))?;
    anyhow::ensure!(
        address.is_loopback(),
        "管理接口只能监听本地回环地址"
    );
    anyhow::ensure!(port > 0, "管理端口必须为 1-65535");
    anyhow::ensure!(!token.trim().is_empty(), "管理 Token 不能为空");
    let listener = tokio::net::TcpListener::bind((address, port)).await?;
    let context = AdminContext {
        state,
        token: Arc::new(token),
    };
    let app = Router::new()
        .route("/health", get(health))
        .route("/api/{command}", post(dispatch))
        .layer(middleware::from_fn_with_state(context.clone(), authorize))
        .with_state(context);
    axum::serve(listener, app)
        .with_graceful_shutdown(cancel.cancelled_owned())
        .await?;
    Ok(())
}
