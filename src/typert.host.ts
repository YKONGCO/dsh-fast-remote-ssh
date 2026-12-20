import { REMOTE_SSH_INVOCATIONS } from "./wire.js";

export const TYPERT = Object.freeze({
  package: "dsh-fast-remote-ssh",
  face: "host",
  schemas: Object.freeze([]),
  invocations: REMOTE_SSH_INVOCATIONS,
  model: Object.freeze({
    services: Object.freeze([]),
    events: Object.freeze([]),
    objects: Object.freeze([]),
  }),
});
