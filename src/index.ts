import { RemoteSshService, type RemoteSshConfig } from "./service.js";

export const name = "fast-remote-ssh";

export { RemoteSshService } from "./service.js";
export type { RemoteSshConfig, BackendStatus } from "./service.js";
export { TYPERT } from "./typert.host.js";
export { REMOTE_SSH_INVOCATIONS } from "./wire.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function apply(ctx: any, config: RemoteSshConfig = {}): Promise<void> {
  await ctx.plugin(RemoteSshService, config);
  if (ctx.fiber?.uid === null) return;
  const service = ctx.get("remoteSsh") as RemoteSshService;

  // Register the backend tool set directly on the host's tool registry, so no
  // MCP client row, credential template or patch rewrite is involved.
  ctx.inject(["tools"], (scope: any) => {
    scope.effect(() => {
      const detach = service.attachToolRegistry({
        register: (definition: Record<string, unknown>) => scope.tools.register(definition),
      });
      return () => detach();
    }, "dsh-remote-ssh: native tools");
  });

  ctx.effect(
    () => {
      void service.start().catch((error: unknown) => {
        console.error(`[dsh-remote-ssh] 后端启动失败：${String(error)}`);
      });
      return () => {
        void service.stop();
      };
    },
    "dsh-remote-ssh: backend process",
  );
}
