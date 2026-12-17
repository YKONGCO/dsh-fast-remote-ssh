export type RpcHandler = (command: string, argsJson: string) => Promise<string>;

let handler: RpcHandler | null = null;

export function setRpcHandler(next: RpcHandler | null): void {
  handler = next;
}

export function rpcReady(): boolean {
  return handler !== null;
}

export async function invoke<T = unknown>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (handler === null) {
    throw new Error("Remote SSH 后端尚未就绪，请稍后重试");
  }
  const raw = await handler(command, JSON.stringify(args ?? {}));
  if (raw === "" || raw === undefined || raw === null) return null as T;
  return JSON.parse(raw) as T;
}
