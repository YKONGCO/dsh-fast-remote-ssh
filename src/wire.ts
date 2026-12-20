import { z } from "zod";

function strictCodec(typeSymbol: string, schema: z.ZodType) {
  return {
    mode: "strict" as const,
    typeSymbol,
    schema,
    create: () => schema,
  };
}

export const CALL_DESCRIPTOR = Object.freeze({
  id: "dsh-fast-remote-ssh#remoteSsh/call",
  service: "remoteSsh",
  namespace: "remoteSsh",
  method: "call",
  invocation: Object.freeze({ kind: "direct" }),
  parameters: Object.freeze([
    Object.freeze({
      name: "command",
      wire: "command",
      source: "json",
      codec: strictCodec("dsh-fast-remote-ssh/types#Command", z.string()),
    }),
    Object.freeze({
      name: "argsJson",
      wire: "argsJson",
      source: "json",
      codec: strictCodec("dsh-fast-remote-ssh/types#ArgsJson", z.string()),
    }),
  ]),
  result: strictCodec("dsh-fast-remote-ssh/types#CallResult", z.string()),
  sourceLocation: Object.freeze({ file: "src/wire.ts", line: 1, column: 1 }),
});

export const STATUS_DESCRIPTOR = Object.freeze({
  id: "dsh-fast-remote-ssh#remoteSsh/status",
  service: "remoteSsh",
  namespace: "remoteSsh",
  method: "status",
  invocation: Object.freeze({ kind: "direct" }),
  parameters: Object.freeze([]),
  result: strictCodec("dsh-fast-remote-ssh/types#StatusJson", z.string()),
  sourceLocation: Object.freeze({ file: "src/wire.ts", line: 1, column: 1 }),
});

export const REMOTE_SSH_INVOCATIONS = Object.freeze([
  CALL_DESCRIPTOR,
  STATUS_DESCRIPTOR,
]);
