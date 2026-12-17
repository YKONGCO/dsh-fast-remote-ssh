import { useCallback, useEffect, useState } from "react";
import {
  ChevronRight,
  RefreshCw,
  Server as ServerIcon,
  ShieldCheck,
  SlidersHorizontal,
  WandSparkles,
} from "lucide-react";
import { api } from "../api";
import type { McpToolMode, RuntimeSettings } from "../runtime-settings";
import { RUNTIME_SETTINGS_CHANGED } from "../runtime-settings";
import { labels, type Server } from "../types";
import { mcpPermissionSummary } from "../mcp-permissions";

interface RegisteredTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

/**
 * Agent tool panel: shows the native `remote_ssh_*` tools registered on the
 * DSH host and per-server authorization. No MCP client/server setup is needed.
 */
export function ToolsPanel({
  servers,
  toolMode,
  edit,
  notify,
}: {
  servers: Server[];
  toolMode: McpToolMode;
  edit: (server: Server) => void;
  notify: (message: string, error?: boolean) => void;
}) {
  const [tools, setTools] = useState<RegisteredTool[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const parsed = await api<unknown>("mcp_tools");
      if (!Array.isArray(parsed)) throw new Error("工具清单格式无效");
      setTools(
        parsed.filter(
          (item): item is RegisteredTool =>
            typeof item === "object" &&
            item !== null &&
            typeof (item as RegisteredTool).name === "string",
        ),
      );
      setError("");
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
    const reload = () => void load();
    window.addEventListener(RUNTIME_SETTINGS_CHANGED, reload);
    return () => window.removeEventListener(RUNTIME_SETTINGS_CHANGED, reload);
  }, [load]);
  const ready = tools !== null && !error;
  return (
    <div className="mcp-workspace">
      <section className="mcp-service-card">
        <div className="mcp-service-summary">
          <span className="mcp-section-icon">
            <WandSparkles size={20} />
          </span>
          <div>
            <strong>Agent 工具</strong>
            <p>以 DSH 原生工具（remote_ssh_*）调用远程服务器、文件与终端</p>
          </div>
          <span className="mcp-state">
            <i
              className={"status-dot " + (ready ? "green" : "gray")}
            />
            {ready ? `${tools.length} 个工具已注册` : loading ? "读取中…" : "未就绪"}
          </span>
        </div>
        <div className="mcp-service-options">
          <span className="mcp-tool-mode">
            <SlidersHorizontal size={15} />
            工具模式 · {toolMode === "lite" ? "简洁" : "标准"}
          </span>
          <span>
            <ShieldCheck size={15} />
            {
              servers.filter((s) => s.enabled && s.mcp_enabled !== false).length
            }{" "}
            台服务器可用
          </span>
          <span className="mcp-transport">在 DSH 会话中直接调用</span>
        </div>
        {error && (
          <p role="alert" className="error-inline">
            {error}
          </p>
        )}
      </section>
      <section className="mcp-permissions">
        <div className="mcp-section-title">
          <h2>
            <WandSparkles size={16} />
            已注册工具
          </h2>
          <button
            type="button"
            className="text-btn"
            disabled={loading}
            onClick={() => void load()}
          >
            <RefreshCw size={12} className={loading ? "spinning" : undefined} />
            刷新
          </button>
        </div>
        <div className="mcp-permission-list tool-list">
          {(tools ?? []).map((tool) => (
            <div className="tool-row" key={tool.name}>
              <span className="mono tool-name">remote_ssh_{tool.name}</span>
              <span className="tool-desc" title={tool.description || undefined}>
                {labels[tool.name] ?? tool.description ?? "—"}
              </span>
            </div>
          ))}
          {tools === null && !error && (
            <div className="mcp-loading">正在读取已注册工具…</div>
          )}
          {tools !== null && !tools.length && (
            <div className="mcp-loading">当前设置下没有可用工具</div>
          )}
        </div>
        <p className="mcp-note">
          工具已直接注册到 DSH 原生工具接口，无需额外服务或客户端；
          调用仍受服务器权限、命令审批与操作记录约束。
        </p>
      </section>
      <section className="mcp-permissions">
        <div className="mcp-section-title">
          <h2>
            <ShieldCheck size={16} />
            服务器权限
          </h2>
          <span>选择服务器修改授权</span>
        </div>
        <div className="mcp-permission-list">
          {servers.map((server) => (
            <button
              className="mcp-permission-row"
              key={server.id}
              onClick={() => edit(server)}
            >
              <ServerIcon size={17} />
              <span>{server.name}</span>
              <span className="mcp-permission-values">
                {mcpPermissionSummary(server)}
              </span>
              <ChevronRight size={14} />
            </button>
          ))}
          {!servers.length && <div className="empty-small">请先添加服务器</div>}
        </div>
        <p className="mcp-note">
          命令和终端使用 SSH 账户权限，不受文件根目录限制。
        </p>
      </section>
    </div>
  );
}
