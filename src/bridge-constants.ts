/** Fixed loopback endpoint where the host exposes DSH's LLM as an OpenAI-compatible API. */
export const AI_BRIDGE_PORT = 38765;
export const AI_BRIDGE_BASE_URL = `http://127.0.0.1:${AI_BRIDGE_PORT}/v1`;
/** Placeholder values: the bridge ignores model/key and always uses DSH's current default model. */
export const AI_BRIDGE_MODEL = "dsh-default";
export const AI_BRIDGE_API_KEY = "dsh-local";
