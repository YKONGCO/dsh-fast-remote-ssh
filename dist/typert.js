// src/wire.ts
import { z } from "zod";
function strictCodec(typeSymbol, schema) {
  return {
    mode: "strict",
    typeSymbol,
    schema,
    create: () => schema
  };
}
var CALL_DESCRIPTOR = Object.freeze({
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
      codec: strictCodec("dsh-fast-remote-ssh/types#Command", z.string())
    }),
    Object.freeze({
      name: "argsJson",
      wire: "argsJson",
      source: "json",
      codec: strictCodec("dsh-fast-remote-ssh/types#ArgsJson", z.string())
    })
  ]),
  result: strictCodec("dsh-fast-remote-ssh/types#CallResult", z.string()),
  sourceLocation: Object.freeze({ file: "src/wire.ts", line: 1, column: 1 })
});
var STATUS_DESCRIPTOR = Object.freeze({
  id: "dsh-fast-remote-ssh#remoteSsh/status",
  service: "remoteSsh",
  namespace: "remoteSsh",
  method: "status",
  invocation: Object.freeze({ kind: "direct" }),
  parameters: Object.freeze([]),
  result: strictCodec("dsh-fast-remote-ssh/types#StatusJson", z.string()),
  sourceLocation: Object.freeze({ file: "src/wire.ts", line: 1, column: 1 })
});
var REMOTE_SSH_INVOCATIONS = Object.freeze([
  CALL_DESCRIPTOR,
  STATUS_DESCRIPTOR
]);

// src/typert.host.ts
var TYPERT = Object.freeze({
  package: "dsh-fast-remote-ssh",
  face: "host",
  schemas: Object.freeze([]),
  invocations: REMOTE_SSH_INVOCATIONS,
  model: Object.freeze({
    services: Object.freeze([]),
    events: Object.freeze([]),
    objects: Object.freeze([])
  })
});
export {
  TYPERT
};
