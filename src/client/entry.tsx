import { Component, type ErrorInfo, type ReactNode } from "react";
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
import { registerRemoteSidebarOpener } from "./sidebar-intent";
import { FolderOpen, TerminalSquare } from "lucide-react";

export const name = "dsh-remote-ssh";
export const inject = ["slots", "remote", "locale"];

const NS = "settings.remoteSsh";
const SECTION_ID = "remote-ssh";

const dictionaries = {
  zh: { tab: "Remote SSH", section: "Remote SSH" },
  en: { tab: "Remote SSH", section: "Remote SSH" },
};

/**
 * Tab slots this plugin registers into.
 *
 * DSH 0.3.0 renders the Plugins page's contributed tabs through `plugins.tab`;
 * `settings.plugins.tab` is the pre-0.3.0 name. `slots.inject` fires only for a
 * slot the host declares, so registering into both keeps older hosts working
 * while the undeclared slot simply never fires.
 */
const TAB_SLOTS = ["plugins.tab", "settings.plugins.tab"] as const;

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
  id: string;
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

function RemoteSshSurface() {
  return (
    <div className="dsh-remote-ssh-root" data-dsh-remote-ssh="">
      <SurfaceBoundary>
        <App />
      </SurfaceBoundary>
    </div>
  );
}

/** Navigation glyph for the settings row, addressed by the section id. */
function RemoteSshNavIcon(props: { size?: number; active?: boolean }) {
  const size = typeof props?.size === "number" ? props.size : 16;
  return (
    <img
      src={appIcon}
      width={size}
      height={size}
      alt=""
      draggable={false}
      style={{
        borderRadius: "4px",
        display: "block",
        opacity: props?.active === false ? 0.75 : 1,
      }}
    />
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function apply(ctx: any): Promise<void> {
  ctx.effect(
    () => ctx.locale.register(NS, dictionaries),
    "dsh-remote-ssh: dictionaries",
  );
  await ctx.remote.$mount({
    package: "dsh-remote-ssh",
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

    // Plugins page tab (0.3.0) and its pre-0.3.0 name.
    for (const slot of TAB_SLOTS) {
      slots.inject(slot, () =>
        slots.register(
          {
            name: slot,
            id: SECTION_ID,
            order: 40,
            label: () => "Remote SSH",
            locale: NS,
            inject: () => ({}),
          },
          RemoteSshSurface,
        ),
      );
    }

    // Settings page section, the way the shipped plugins register their UI:
    // one `settings.section` entry plus a `settings.section.icon` with the
    // same id. The Plugins page also surfaces this entry on our bundle row.
    try {
      slots.inject("settings.section", () => {
        const disposers: unknown[] = [
          slots.register(
            {
              name: "settings.section",
              id: SECTION_ID,
              order: 40,
              label: () => "Remote SSH",
              locale: NS,
              inject: () => ({}),
            },
            RemoteSshSurface,
          ),
        ];
        try {
          const iconInject = slots.inject("settings.section.icon", () => {
            const iconDisposer = slots.register(
              {
                name: "settings.section.icon",
                id: SECTION_ID,
                locale: NS,
              },
              RemoteSshNavIcon,
            );
            disposers.push(iconDisposer);
            return iconDisposer;
          });
          disposers.push(iconInject);
        } catch (error) {
          console.error("[dsh-remote-ssh] 设置导航图标注册失败（页面不受影响）", error);
        }
        return () => disposeAll(disposers);
      });
    } catch (error) {
      console.error("[dsh-remote-ssh] 设置页注册失败（插件页不受影响）", error);
    }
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
