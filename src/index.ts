import { RemoteSshService, type RemoteSshConfig } from "./service.js";

export const name = "dsh-remote-ssh";

export { RemoteSshService } from "./service.js";
export type { RemoteSshConfig, BackendStatus } from "./service.js";
export { TYPERT } from "./typert.host.js";
export { REMOTE_SSH_INVOCATIONS } from "./wire.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function apply(ctx: any, config: RemoteSshConfig = {}): Promise<void> {
  await ctx.plugin(RemoteSshService, config);
  if (ctx.fiber?.uid === null) return;
  const service = ctx.get("remoteSsh") as RemoteSshService;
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
