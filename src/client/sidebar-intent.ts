/**
 * Bridge between the plugin page and the host's right sidebar.
 *
 * The host owns the sidebar: a tab is opened through the `sidebarRight`
 * service and its body renders in a slot keyed by our tab-type id. This
 * module keeps the tiny bit of shared state both sides need — the server the
 * person last picked — plus a registration point for the opener, so the page
 * can ask for a sidebar tab without importing host services itself.
 */

export type RemoteSidebarPane = "terminal" | "files";

export interface RemoteSidebarTarget {
  /** Server to focus in the sidebar panel; omitted keeps the current one. */
  serverId?: string;
}

type SidebarOpener = (kind: RemoteSidebarPane, target?: RemoteSidebarTarget) => boolean;

const SERVER_KEY = "remote-desk.sidebar.server.v1";

function readStoredServer(): string {
  try {
    return localStorage.getItem(SERVER_KEY) || "";
  } catch {
    return "";
  }
}

let opener: SidebarOpener | null = null;
let activeServerId = readStoredServer();
const listeners = new Set<(serverId: string) => void>();

/** Called once by the client entry when the host sidebar services are ready. */
export function registerRemoteSidebarOpener(next: SidebarOpener | null): void {
  opener = next;
}

export function isRemoteSidebarAvailable(): boolean {
  return opener !== null;
}

/**
 * Open one of our sidebar tabs. Returns false when the host sidebar is not
 * available (no mounted Session, old host, service missing), letting the
 * caller fall back to the in-page view.
 */
export function openRemoteSidebarPane(
  kind: RemoteSidebarPane,
  target?: RemoteSidebarTarget,
): boolean {
  if (target?.serverId) rememberRemoteSidebarServer(target.serverId);
  if (!opener) return false;
  try {
    return opener(kind, target);
  } catch (error) {
    console.warn("[dsh-remote-ssh] 无法打开侧边栏标签", error);
    return false;
  }
}

export function getRemoteSidebarServer(): string {
  return activeServerId;
}

export function rememberRemoteSidebarServer(serverId: string): void {
  if (!serverId || serverId === activeServerId) return;
  activeServerId = serverId;
  try {
    localStorage.setItem(SERVER_KEY, serverId);
  } catch {
    /* storage may be unavailable; the in-memory value still works */
  }
  for (const listener of listeners) {
    try {
      listener(serverId);
    } catch {
      /* a broken listener must not stop the rest */
    }
  }
}

export function subscribeRemoteSidebarServer(
  listener: (serverId: string) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
