use dsh_fast_remote_ssh_core::{admin, mcp, state::AppState};
use serde_json::json;
use tokio_util::sync::CancellationToken;

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut stream) => {
                stream.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {}
        _ = terminate => {}
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let dir = args.next().ok_or_else(|| {
        anyhow::anyhow!(
            "Usage: dsh-fast-remote-ssh-core <data-directory> [admin-port] [admin-host]"
        )
    })?;
    let admin_port: u16 = args.next().unwrap_or_else(|| "19921".into()).parse()?;
    let admin_host = args.next().unwrap_or_else(|| "127.0.0.1".into());
    let token = std::env::var("DSH_REMOTE_SSH_ADMIN_TOKEN")
        .map_err(|_| anyhow::anyhow!("DSH_REMOTE_SSH_ADMIN_TOKEN is required"))?;

    let state = AppState::open(dir.into())?;
    match std::env::var("DSH_REMOTE_SSH_MCP_TOKEN") {
        Ok(value) if !value.trim().is_empty() => mcp::apply_token(&state, value.trim()),
        _ => mcp::init_token(&state)?,
    }

    // The desktop app listens on 18920; this plugin keeps its own data
    // directory but must not collide with a running desktop instance. A store
    // written before the port split still carries the desktop default, so move
    // it once to the plugin default.
    const LEGACY_DESKTOP_MCP_PORT: u16 = 18920;
    const PLUGIN_MCP_PORT: u16 = 19920;
    let mut settings = state.settings.lock().unwrap().clone();
    if settings.mcp_port == LEGACY_DESKTOP_MCP_PORT {
        settings.mcp_port = PLUGIN_MCP_PORT;
        if let Err(error) = state.save_settings(settings.clone()) {
            eprintln!("迁移 MCP 端口到 {PLUGIN_MCP_PORT} 失败：{error:#}");
        }
    }
    if settings.mcp_auto_start {
        if let Err(error) =
            mcp::start_on(state.clone(), settings.mcp_port, &settings.mcp_host).await
        {
            state.mcp.lock().unwrap().error = Some(format!("自动启动 MCP：{error:#}"));
        }
    }

    let cancel = CancellationToken::new();
    let admin = tokio::spawn({
        let state = state.clone();
        let token = token.clone();
        let host = admin_host.clone();
        let cancel = cancel.child_token();
        async move { admin::serve(state, &host, admin_port, token, cancel).await }
    });

    let status = state.mcp.lock().unwrap().clone();
    println!(
        "{}",
        serde_json::to_string(&json!({
            "ready": true,
            "admin": { "host": admin_host, "port": admin_port },
            "mcp": {
                "running": status.running,
                "host": status.host,
                "port": status.port,
                "error": status.error,
            },
        }))?
    );

    shutdown_signal().await;
    cancel.cancel();
    let _ = admin.await;
    state.exec_sessions.close_all();
    state.transfers.cancel_all();
    state.tunnels.stop_all();
    let _ = mcp::stop(state.clone()).await;
    Ok(())
}
