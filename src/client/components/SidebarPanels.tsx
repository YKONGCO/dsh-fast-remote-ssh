import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Server as ServerIcon,
  X,
} from "lucide-react";
import { api, operate } from "../api";
import { useRefreshRequest } from "../refresh";
import type {
  Server,
  Session,
  Snapshot,
  TerminalOpenResult,
  TerminalState,
} from "../types";
import { Files } from "./Files";
import { Terminals } from "./Terminal";
import { SelectField } from "./SelectField";
import { Button } from "./ui/button";
import { useHostTheme } from "../portal";
import {
  getRemoteSidebarServer,
  rememberRemoteSidebarServer,
  subscribeRemoteSidebarServer,
} from "../sidebar-intent";

/** Snapshot poll shared by both sidebar panels. */
function useSidebarSnapshot() {
  const [servers, setServers] = useState<Server[]>([]);
  const [terminals, setTerminals] = useState<Session[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const refresh = useRefreshRequest(
    async (signal) => {
      try {
        const raw = (await api<Snapshot | null>("snapshot")) as
          | Partial<Snapshot>
          | null;
        if (signal.aborted) return;
        setServers(Array.isArray(raw?.servers) ? raw!.servers : []);
        setTerminals(Array.isArray(raw?.terminals) ? raw!.terminals : []);
        setLoaded(true);
        setLoadError("");
      } catch (error) {
        if (!signal.aborted) {
          setLoaded(true);
          setLoadError(String(error));
        }
      }
    },
    5000,
  );
  return { servers, terminals, setTerminals, loaded, loadError, refresh };
}

/** Last server picked in the sidebar, falling back to the first usable one. */
function useSidebarServer(servers: Server[]) {
  const [serverId, setServerId] = useState(getRemoteSidebarServer);
  useEffect(() => subscribeRemoteSidebarServer(setServerId), []);
  const enabled = servers.filter((server) => server.enabled);
  const server =
    servers.find((item) => item.id === serverId) ||
    enabled[0] ||
    servers[0] ||
    undefined;
  useEffect(() => {
    if (server && server.id !== serverId) setServerId(server.id);
  }, [server?.id, serverId]);
  const selectServer = useCallback((id: string) => {
    setServerId(id);
    rememberRemoteSidebarServer(id);
  }, []);
  return { server, selectServer };
}

function useLocalToast() {
  const [toast, setToast] = useState<{ message: string; error: boolean } | null>(
    null,
  );
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const notify = useCallback((message: string, error = false) => {
    setToast({ message, error });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 4000);
  }, []);
  return { toast, notify, clear: () => setToast(null) };
}

function PanelToast({
  toast,
  onClose,
}: {
  toast: { message: string; error: boolean } | null;
  onClose: () => void;
}) {
  if (!toast) return null;
  return (
    <div
      className={"remote-side-toast" + (toast.error ? " error" : "")}
      role="status"
    >
      {toast.error ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
      <span>{toast.message}</span>
      <button type="button" aria-label="关闭提示" onClick={onClose}>
        <X size={13} />
      </button>
    </div>
  );
}

function PanelNotice({
  children,
  action,
}: {
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="remote-side-notice">
      <p>{children}</p>
      {action}
    </div>
  );
}

function SidebarShell({
  pane,
  children,
}: {
  pane: "terminal" | "files";
  children: React.ReactNode;
}) {
  const theme = useHostTheme();
  return (
    <div
      className="dsh-remote-ssh-root dsh-remote-ssh-sidebar"
      data-dsh-remote-ssh-sidebar=""
      data-pane={pane}
      data-theme={theme}
    >
      {children}
    </div>
  );
}

/** Remote file browser docked in the host's right sidebar. */
export function SidebarFilesSurface() {
  const { servers, loaded, loadError, refresh } = useSidebarSnapshot();
  const { server, selectServer } = useSidebarServer(servers);
  const { toast, notify, clear } = useLocalToast();
  return (
    <SidebarShell pane="files">
      <div className="remote-side-panel">
        <header className="remote-side-head">
          <div className="server-select">
            <ServerIcon size={14} />
            <SelectField
              aria-label="选择服务器"
              value={server?.id || ""}
              onValueChange={selectServer}
            >
              <option value="">
                {servers.length ? "请选择服务器" : "尚无服务器"}
              </option>
              {servers.map((item) => (
                <option key={item.id} value={item.id} disabled={!item.enabled}>
                  {item.name}
                  {!item.enabled ? "（已停用）" : ""}
                </option>
              ))}
            </SelectField>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="icon-btn"
            title="刷新"
            aria-label="刷新服务器与目录"
            onClick={() => void refresh()}
          >
            <RefreshCw size={15} />
          </Button>
        </header>
        <div className="remote-side-body">
          {!loaded ? (
            <PanelNotice>正在连接后台…</PanelNotice>
          ) : loadError && !servers.length ? (
            <PanelNotice
              action={
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void refresh()}
                >
                  重试
                </Button>
              }
            >
              无法读取服务器列表：{loadError}
            </PanelNotice>
          ) : !servers.length ? (
            <PanelNotice>
              尚未添加服务器。请先在插件页面的「服务器」中添加并启用一台服务器。
            </PanelNotice>
          ) : server ? (
            <Files
              key={server.id}
              server={server}
              notify={notify}
              refresh={() => void refresh()}
            />
          ) : (
            <PanelNotice>请选择一台服务器</PanelNotice>
          )}
        </div>
        <PanelToast toast={toast} onClose={clear} />
      </div>
    </SidebarShell>
  );
}

/** Remote terminal workspace docked in the host's right sidebar. */
export function SidebarTerminalSurface() {
  const { servers, terminals, setTerminals, loaded, loadError, refresh } =
    useSidebarSnapshot();
  const { server, selectServer } = useSidebarServer(servers);
  const { toast, notify, clear } = useLocalToast();
  const [creating, setCreating] = useState<Set<string>>(() => new Set());
  const [closingIds, setClosingIds] = useState<Set<string>>(() => new Set());
  const terminalsRef = useRef<Session[]>([]);
  terminalsRef.current = terminals;
  const inflight = useRef(new Map<string, Promise<string | null>>());

  const updateTerminals = useCallback(
    (update: (current: Session[]) => Session[]) => {
      setTerminals((current) => {
        const next = update(current);
        terminalsRef.current = next;
        return next;
      });
    },
    [setTerminals],
  );

  const openTerminal = useCallback(
    async (serverId: string): Promise<string | null> => {
      const running = inflight.current.get(serverId);
      if (running) return running;
      setCreating((previous) => new Set(previous).add(serverId));
      const promise = (async () => {
        try {
          const result = await operate<TerminalOpenResult>({
            kind: "terminal_open",
            server_id: serverId,
            cols: 100,
            rows: 28,
          });
          if (result.terminal) {
            const terminal = result.terminal;
            updateTerminals((current) => [
              ...current.filter((session) => session.id !== terminal.id),
              terminal,
            ]);
          }
          return result.session_id;
        } catch (error) {
          notify(String(error), true);
          return null;
        } finally {
          inflight.current.delete(serverId);
          setCreating((previous) => {
            if (!previous.has(serverId)) return previous;
            const next = new Set(previous);
            next.delete(serverId);
            return next;
          });
        }
      })();
      inflight.current.set(serverId, promise);
      return promise;
    },
    [notify, updateTerminals],
  );

  const closeTerminal = useCallback(
    async (session: Session) => {
      setClosingIds((previous) => new Set(previous).add(session.id));
      try {
        await operate({
          kind: "terminal_close",
          server_id: session.server_id,
          session_id: session.id,
        });
        updateTerminals((current) =>
          current.filter((item) => item.id !== session.id),
        );
      } finally {
        setClosingIds((previous) => {
          if (!previous.has(session.id)) return previous;
          const next = new Set(previous);
          next.delete(session.id);
          return next;
        });
      }
    },
    [updateTerminals],
  );

  const reportTerminalState = useCallback(
    (id: string, state: TerminalState, error?: string) => {
      updateTerminals((current) => {
        const index = current.findIndex((session) => session.id === id);
        if (index < 0) return current;
        const session = current[index];
        const alive = state === "connecting" || state === "running";
        if (
          session.state === state &&
          session.alive === alive &&
          (session.error ?? "") === (error ?? "")
        )
          return current;
        const next = [...current];
        next[index] = { ...session, state, alive, error };
        return next;
      });
    },
    [updateTerminals],
  );

  useEffect(() => {
    // Merge newer server-side sessions without dropping locally tracked ones
    // whose state events have not reached the snapshot yet.
    void refresh();
  }, [refresh]);

  return (
    <SidebarShell pane="terminal">
      <div className="remote-side-panel" data-panel="terminal">
        <div className="remote-side-body">
          {!loaded ? (
            <PanelNotice>正在连接后台…</PanelNotice>
          ) : loadError && !servers.length ? (
            <PanelNotice
              action={
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void refresh()}
                >
                  重试
                </Button>
              }
            >
              无法读取服务器列表：{loadError}
            </PanelNotice>
          ) : !servers.length ? (
            <PanelNotice>
              尚未添加服务器。请先在插件页面的「服务器」中添加并启用一台服务器。
            </PanelNotice>
          ) : (
            <Terminals
              servers={servers}
              server={server}
              onServerChange={selectServer}
              sessions={terminals}
              openRequest={null}
              onCreate={openTerminal}
              creatingServers={creating}
              closingIds={closingIds}
              onClose={closeTerminal}
              onTerminalState={reportTerminalState}
              notify={notify}
            />
          )}
        </div>
        <PanelToast toast={toast} onClose={clear} />
      </div>
    </SidebarShell>
  );
}
