import App from "./App";
import { setRpcHandler } from "./rpc";
import { REMOTE_SSH_INVOCATIONS } from "../wire";
import "./styles.css";

export const name = "dsh-remote-ssh";
export const inject = ["slots", "remote", "locale"];

const NS = "settings.remoteSsh";

const dictionaries = {
  zh: { tab: "Remote SSH" },
  en: { tab: "Remote SSH" },
};

interface SlotsRegistry {
  inject(slot: string, callback: () => unknown): void;
  register(
    options: {
      name: "settings.plugins.tab";
      id: string;
      order: number;
      label: () => string;
      locale: string;
      inject: () => Record<string, unknown>;
    },
    component: unknown,
  ): () => void;
}

function RemoteSshTab() {
  return (
    <div className="dsh-remote-ssh-root" data-dsh-remote-ssh="">
      <App />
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
    const slots = scope.get("slots") as SlotsRegistry;
    slots.inject("settings.plugins.tab", () =>
      slots.register(
        {
          name: "settings.plugins.tab",
          id: "remote-ssh",
          order: 40,
          label: () => "Remote SSH",
          locale: NS,
          inject: () => ({}),
        },
        RemoteSshTab,
      ),
    );
  });
}
