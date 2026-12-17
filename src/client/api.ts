import { invoke } from "./rpc";
import type { Operation } from "./types";

export const desktop = true;

export async function api<T = unknown>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  return invoke<T>(command, args);
}

export async function operate<T = Record<string, unknown>>(
  op: Operation,
): Promise<T> {
  return api<T>("operate", { op });
}
