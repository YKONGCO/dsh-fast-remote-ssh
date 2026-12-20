import { Component, type ErrorInfo, type ReactNode } from "react";
import { FolderOpen, TerminalSquare } from "lucide-react";
import App from "./App";
import { setRpcHandler } from "./rpc";
import { REMOTE_SSH_INVOCATIONS } from "../wire";
import appIcon from "./assets/app-icon.svg";
import "./styles.css";
import "./dsh.css";
import {
  SidebarFilesSurface,
  SidebarTerminalSurface,
} from "./components/SidebarPanels";
import { ApprovalCenter } from "./components/ApprovalCenter";
import { registerRemoteSidebarOpener } from "./sidebar-intent";
import { useHostTheme } from "./portal";
import { setHostDirectoryPicker } from "./path-prompt";

export const name = "fast-remote-ssh";
export const inject = ["slots", "remote", "locale"];

const NS = "settings.remoteSsh";
const SECTION_ID = "remote-ssh";
const APPROVAL_OVERLAY_ID = "remote-ssh-approval";

const dictionaries = {
  zh: {
    tab: "高性能远程 SSH",
    section: "高性能远程 SSH",
    panel: "高性能远程 SSH",
    approval: "命令审批",
  },
  en: {
    tab: "Fast Remote SSH",
    section: "Fast Remote SSH",
    panel: "Fast Remote SSH",
    approval: "Command approval",
  },
};

/** Host right-sidebar tab types contributed by this plugin. */
const SIDEBAR_TABS = [
  {
    id: "dsh-remote-ssh-terminal",
    kind: "remote-ssh-terminal",
    title: "远程终端",
    description: "连接并管理远程服务器终端",
    icon: TerminalSquare,
    surface: () => (
      <SurfaceBoundary>
        <SidebarTerminalSurface />
      </SurfaceBoundary>
    ),
  },
  {
    id: "dsh-remote-ssh-files",
    kind: "remote-ssh-files",
    title: "远程文件",
    description: "浏览、上传和下载远程服务器文件",
    icon: FolderOpen,
    surface: () => (
      <SurfaceBoundary>
        <SidebarFilesSurface />
      </SurfaceBoundary>
    ),
  },
] as const;

interface RegisterOptions {
  name: string;
  id?: string;
  key?: string;
  order?: number;
  label?: () => string;
  locale?: string;
  inject?: () => Record<string, unknown>;
}

interface SlotsRegistry {
  inject(slot: string, callback: () => unknown): unknown;
  register(options: RegisterOptions, component: unknown): () => void;
}

function disposeAll(disposers: unknown[]): void {
  for (const dispose of disposers) {
    if (typeof dispose !== "function") continue;
    try {
      dispose();
    } catch {
      /* a failed disposer must not block the others */
    }
  }
}

/**
 * Keeps a render failure inside our own surface.
 *
 * The host wraps every slot entry in an error boundary that retires the entry
 * from its cell and leaves an empty `data-slot-error` anchor behind, so a crash
 * shows up as a blank tab with no explanation. Catching it here keeps the entry
 * mounted and prints the cause where the person can read it.
 */
class SurfaceBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error("[dsh-remote-ssh] 界面渲染失败", error, info.componentStack);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    return (
      <div
        className="dsh-remote-ssh-error"
        role="alert"
        style={{
          padding: "16px",
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          fontSize: "12px",
          lineHeight: 1.6,
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          color: "#b42318",
        }}
      >
        <strong>Remote SSH 界面渲染失败</strong>
        {"\n\n"}
        {error.stack ?? error.message}
      </div>
    );
  }
}

/** Full main-column page hosted by the global left-sidebar panel entry. */
function RemoteSshSurface() {
  return (
    <div className="dsh-remote-ssh-root" data-dsh-remote-ssh="">
      <SurfaceBoundary>
        <App />
      </SurfaceBoundary>
    </div>
  );
}

/**
 * Sidebar row glyph. The host passes `size` and `active`; the panel list
 * renders this beside Plugins / Automation tasks / Context Insights.
 */
function RemoteSshPanelIcon(props: { size?: number; active?: boolean }) {
  const size = typeof props?.size === "number" ? props.size : 16;
  return (
    <img
      className="dsh-remote-ssh-panel-icon"
      src={appIcon}
      width={size}
      height={size}
      alt=""
      draggable={false}
      style={{
        width: size,
        height: size,
        borderRadius: Math.max(3, Math.round(size / 5)),
        display: "block",
        opacity: props?.active === false ? 0.82 : 1,
      }}
    />
  );
}

/**
 * Command approvals live in the frame-wide overlay, so they stay visible on
 * every main panel — chat sessions included — instead of only while the
 * Remote SSH page is open.
 */
function GlobalApprovalDock() {
  const theme = useHostTheme();
  return (
    <div
      className="dsh-remote-ssh-root dsh-remote-ssh-overlay-host"
      data-theme={theme}
    >
      <ApprovalCenter
        enabled
        mode="overlay"
        onResolved={() => {
          window.dispatchEvent(new Event("dsh-remote-ssh:approval-resolved"));
        }}
      />
    </div>
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function apply(ctx: any): Promise<void> {
  ctx.effect(
    () => ctx.locale.register(NS, dictionaries),
    "dsh-remote-ssh: dictionaries",
  );
  await ctx.remote.$mount({
    package: "dsh-fast-remote-ssh",
    descriptors: REMOTE_SSH_INVOCATIONS,
  });

  ctx.inject(["remote.remoteSsh"], (scope: any) => {
    setRpcHandler(async (command, argsJson) => {
      const result = await scope.remote.remoteSsh.call(command, argsJson);
      if (!result.ok) {
        throw new Error(`${result.error.code}: ${result.error.message}`);
      }
      return result.value as string;
    });
    const slots = (scope.get("slots") ?? ctx.slots) as SlotsRegistry;

    // Global left-sidebar panel (same seat as Plugins / Context Insights):
    // one `main` keyed panel renders the page, one `sidebar.panellist` row
    // selects it. The host owns selection and remembers the active panel.
    ctx.effect(() => {
      const disposers: unknown[] = [];
      disposers.push(
        slots.inject("main", () =>
          slots.register(
            {
              name: "main",
              key: SECTION_ID,
              locale: NS,
              inject: () => ({}),
            },
            RemoteSshSurface,
          ),
        ),
      );
      disposers.push(
        slots.inject("sidebar.panellist", () =>
          slots.register(
            {
              name: "sidebar.panellist",
              id: SECTION_ID,
              order: 25,
              label: () => "Remote SSH",
              locale: NS,
            },
            RemoteSshPanelIcon,
          ),
        ),
      );
      return () => disposeAll(disposers);
    }, "dsh-remote-ssh: sidebar panel");

    // Frame-wide approval dock above every main panel.
    ctx.effect(() => {
      const dispose = slots.inject("shell.overlay", () =>
        slots.register(
          {
            name: "shell.overlay",
            id: APPROVAL_OVERLAY_ID,
            locale: NS,
            inject: () => ({}),
          },
          GlobalApprovalDock,
        ),
      );
      return () => disposeAll([dispose]);
    }, "dsh-remote-ssh: approval overlay");
  });

  // Host directory picker for local path fields. When uiWorkspace is present
  // (desktop / web harness), Settings and Files use the real folder chooser;
  // the text-prompt fallback stays for hosts without it.
  ctx.inject(["uiWorkspace"], (scope: any) => {
    scope.effect(() => {
      setHostDirectoryPicker(async () => {
        const picked = await scope.uiWorkspace.pickDirectory();
        return typeof picked === "string" && picked ? picked : null;
      });
      return () => setHostDirectoryPicker(null);
    }, "dsh-remote-ssh: directory picker");
  });

  // Right-sidebar integration: register two tab types plus the opener the
  // plugin page uses for its terminal/file actions. Wrapped in inject so a
  // host without the sidebar service still loads the page surfaces.
  ctx.inject(
    ["sidebarRight", "sidebarRightTabs", "slots"],
    (scope: any) => {
      ctx.effect(() => {
        const disposers: unknown[] = [];
        for (const tab of SIDEBAR_TABS) {
          const disposeType = scope.sidebarRightTabs.register({
            id: tab.id,
            kind: tab.kind,
            multiple: false,
            priority: "extension",
            title: () => tab.title,
            guide: [
              {
                id: "open",
                order: tab.kind === "remote-ssh-terminal" ? 45 : 46,
                title: () => tab.title,
                description: () => tab.description,
                icon: tab.icon,
              },
            ],
          });
          if (typeof disposeType === "function") disposers.push(disposeType);
          const disposeBody = scope.slots.inject(
            "sidebar.right.pane.tab",
            () =>
              scope.slots.register(
                {
                  name: "sidebar.right.pane.tab",
                  key: tab.id,
                  locale: NS,
                  inject: () => ({}),
                },
                tab.surface,
              ),
          );
          if (typeof disposeBody === "function") disposers.push(disposeBody);
        }
        registerRemoteSidebarOpener((pane) => {
          const tab = SIDEBAR_TABS.find((candidate) =>
            pane === "terminal"
              ? candidate.kind === "remote-ssh-terminal"
              : candidate.kind === "remote-ssh-files",
          );
          if (!tab) return false;
          scope.sidebarRight.openTab(tab.kind);
          return true;
        });
        return () => {
          registerRemoteSidebarOpener(null);
          disposeAll(disposers);
        };
      }, "dsh-remote-ssh: right sidebar");
    },
  );
}
