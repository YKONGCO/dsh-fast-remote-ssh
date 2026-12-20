import { createRequire as __cr } from 'node:module';const require = __cr(import.meta.url);

// src/service.ts
import { spawn } from "node:child_process";
import { randomBytes as randomBytes2 } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer as createServer2 } from "node:net";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";

// src/mcp-patch.ts
var MCP_ENTRY_ID = "dsh-remote-ssh-mcp";
var MCP_TOKEN_ENV = "DSH_REMOTE_SSH_MCP_TOKEN";
var MANAGED_AUTH_CREDENTIAL = `Bearer \${credential:${MCP_TOKEN_ENV}}`;
function stripManagedMcpRows(text) {
  const lines = text.split(/\r?\n/);
  const starts = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^-\s/.test(lines[i])) starts.push(i);
  }
  if (starts.length === 0) return text;
  const out = lines.slice(0, starts[0]);
  let changed = false;
  for (let s = 0; s < starts.length; s++) {
    const start = starts[s];
    const end = s + 1 < starts.length ? starts[s + 1] : lines.length;
    const block = lines.slice(start, end);
    if (!/^-\s+insert:\s*(#.*)?$/.test(block[0] ?? "")) {
      out.push(...block);
      continue;
    }
    const kept = [block[0]];
    let changedHere = false;
    for (let j = 1; j < block.length; ) {
      const row = /^(\s+)-\s+id:\s*["']?dsh-remote-ssh-mcp["']?\s*(#.*)?$/.exec(block[j]);
      if (!row) {
        kept.push(block[j]);
        j++;
        continue;
      }
      changedHere = true;
      const indent = row[1].length;
      j++;
      while (j < block.length) {
        const line = block[j];
        const indentOf = line.length - line.trimStart().length;
        if (line.trim() !== "" && indentOf <= indent) break;
        j++;
      }
    }
    if (changedHere) changed = true;
    const rowsLeft = kept.some((line, index) => index > 0 && /^\s+-\s/.test(line));
    if (!rowsLeft) {
      while (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
      if (out.length > 0 && /^#\s*dsh-remote-ssh:/.test(out[out.length - 1])) out.pop();
    } else {
      out.push(...kept);
    }
  }
  return changed ? out.join("\n") : text;
}

// src/host-tools.ts
var TOOL_PREFIX = "remote_ssh";
function createHostTool(bridge, spec) {
  const rawName = spec.name;
  return {
    name: `${TOOL_PREFIX}_${rawName}`,
    description: spec.description?.trim() || `Remote SSH tool: ${rawName}`,
    parameters: spec.inputSchema ?? { type: "object", properties: {} },
    output: {
      schema: { type: "string" },
      render: (_args, value) => [
        { type: "text", text: typeof value === "string" ? value : String(value ?? "") }
      ]
    },
    async execute(args, exec) {
      const result = await bridge.callTool(rawName, args ?? {}, exec?.signal);
      if (result.isError) {
        throw new Error(result.text || `Remote SSH tool "${rawName}" failed`);
      }
      return result.text;
    }
  };
}

// src/ai-bridge.ts
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

// src/bridge-constants.ts
var AI_BRIDGE_PORT = 38765;
var AI_BRIDGE_BASE_URL = `http://127.0.0.1:${AI_BRIDGE_PORT}/v1`;

// src/ai-bridge.ts
var MAX_BODY_BYTES = 64 * 1024;
var HttpError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body)
  });
  response.end(body);
}
function sendOpenAiError(response, status, message) {
  sendJson(response, status, {
    error: { message, type: "invalid_request_error", code: null }
  });
}
function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, "\u8BF7\u6C42\u4F53\u8FC7\u5927"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}
function parseRequest(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "\u8BF7\u6C42\u4F53\u5FC5\u987B\u662F JSON \u5BF9\u8C61");
  }
  const body = value;
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw new HttpError(400, "messages \u5FC5\u987B\u662F\u975E\u7A7A\u6570\u7EC4");
  }
  const messages = [];
  for (const raw of body.messages) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new HttpError(400, "\u6BCF\u6761\u6D88\u606F\u5FC5\u987B\u662F\u5BF9\u8C61");
    }
    const message = raw;
    if (typeof message.role !== "string") {
      throw new HttpError(400, "\u6D88\u606F\u7F3A\u5C11 role");
    }
    let content;
    if (typeof message.content === "string" || message.content === null) {
      content = message.content;
    } else if (Array.isArray(message.content)) {
      content = message.content.map((part) => {
        if (!part || typeof part !== "object" || Array.isArray(part)) {
          throw new HttpError(400, "\u6D88\u606F content \u5206\u7247\u65E0\u6548");
        }
        const record = part;
        if (typeof record.type !== "string") {
          throw new HttpError(400, "\u6D88\u606F content \u5206\u7247\u7F3A\u5C11 type");
        }
        return {
          type: record.type,
          ...typeof record.text === "string" ? { text: record.text } : {}
        };
      });
    } else {
      throw new HttpError(400, "\u6D88\u606F content \u7C7B\u578B\u65E0\u6548");
    }
    messages.push({ role: message.role, content });
  }
  const temperature = typeof body.temperature === "number" && Number.isFinite(body.temperature) ? Math.min(2, Math.max(0, body.temperature)) : 0;
  const maxTokens = typeof body.max_tokens === "number" && Number.isFinite(body.max_tokens) ? Math.min(32e4, Math.max(1, Math.floor(body.max_tokens))) : 512;
  return { ...body, messages, temperature, max_tokens: maxTokens, stream: body.stream === true };
}
function toDshMessages(messages) {
  return messages.map((message) => {
    let text = "";
    if (typeof message.content === "string") {
      text = message.content;
    } else if (Array.isArray(message.content)) {
      text = message.content.filter((part) => part.type === "text" && typeof part.text === "string").map((part) => part.text ?? "").join("");
    }
    return { role: message.role, content: [{ type: "text", text }] };
  });
}
var AiBridgeServer = class {
  constructor(ctx) {
    this.ctx = ctx;
  }
  server = null;
  async start() {
    if (this.server) {
      return { url: `http://127.0.0.1:${AI_BRIDGE_PORT}/v1` };
    }
    const server = createServer((request, response) => {
      void this.handle(request, response).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        if (!response.headersSent) sendOpenAiError(response, 500, message);
      });
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(AI_BRIDGE_PORT, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    this.server = server;
    return { url: `http://127.0.0.1:${AI_BRIDGE_PORT}/v1` };
  }
  async stop() {
    const server = this.server;
    this.server = null;
    if (!server) return;
    server.closeAllConnections?.();
    await new Promise((resolve) => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }
  service(name2) {
    try {
      if (typeof this.ctx?.get === "function") return this.ctx.get(name2);
    } catch {
    }
    return this.ctx?.[name2];
  }
  llm() {
    const llm = this.service("llm");
    if (!llm || typeof llm.stream !== "function") {
      throw new Error("DSH \u6A21\u578B\u670D\u52A1\u4E0D\u53EF\u7528\uFF0C\u8BF7\u786E\u8BA4 Harness \u5DF2\u52A0\u8F7D\u6A21\u578B\u63D2\u4EF6");
    }
    return llm;
  }
  async resolveSelection() {
    const defaultModel = this.service("agentDefaultModel");
    const current = defaultModel?.currentSelection?.();
    if (typeof current?.provider === "string" && typeof current?.model === "string") {
      return {
        provider: current.provider,
        model: current.model,
        ...typeof current.reasoningEffort === "string" ? { reasoningEffort: current.reasoningEffort } : {}
      };
    }
    const llm = this.llm();
    const providers = typeof llm.listProviders === "function" ? llm.listProviders() : [];
    for (const provider of Array.isArray(providers) ? providers : []) {
      if (typeof provider?.id !== "string") continue;
      const models = typeof llm.listModels === "function" ? await llm.listModels(provider.id) : [];
      const model = (Array.isArray(models) ? models : []).find(
        (entry) => typeof entry?.id === "string" && (!Array.isArray(entry.inputModalities) || entry.inputModalities.includes("text"))
      );
      if (model) return { provider: provider.id, model: model.id };
    }
    throw new Error("DSH \u9ED8\u8BA4\u6A21\u578B\u4E0D\u53EF\u7528\uFF0C\u8BF7\u5148\u5728 Harness \u4E2D\u9009\u62E9\u6A21\u578B");
  }
  callModel(selection, request) {
    const llm = this.llm();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3e5);
    const stream = llm.stream({
      provider: selection.provider,
      model: selection.model,
      reasoningEffort: "off",
      messages: toDshMessages(request.messages),
      temperature: request.temperature,
      maxTokens: request.max_tokens,
      signal: controller.signal
    });
    const self = this;
    return {
      [Symbol.asyncIterator]() {
        let iterator = null;
        return {
          async next() {
            try {
              if (!iterator) iterator = stream[Symbol.asyncIterator]();
              while (true) {
                const result = await iterator.next();
                if (result.done) {
                  clearTimeout(timer);
                  return { value: { text: "", done: true }, done: true };
                }
                const chunk = result.value;
                if (chunk?.type === "text-delta" && typeof chunk.text === "string") {
                  return { value: { text: chunk.text, done: false }, done: false };
                }
                if (chunk?.type === "block-end" && chunk.block?.type === "text") {
                  const text = self.extractBlockText(chunk.block.text);
                  if (text) return { value: { text, done: false }, done: false };
                }
                if (chunk?.type === "finish") {
                  const reason = chunk.reason;
                  if (reason?.kind === "error" || reason?.kind === "aborted") {
                    const failure = reason.failure;
                    throw new Error(
                      `DSH \u6A21\u578B\u8C03\u7528\u5931\u8D25\uFF1A${failure?.code ?? reason.kind} ${failure?.message ?? ""}`.trim()
                    );
                  }
                  clearTimeout(timer);
                  return { value: { text: "", done: true }, done: true };
                }
              }
            } catch (error) {
              clearTimeout(timer);
              if (controller.signal.aborted) throw new Error("DSH \u6A21\u578B\u8C03\u7528\u8D85\u65F6");
              throw error;
            }
          },
          async return() {
            clearTimeout(timer);
            if (iterator && typeof iterator.return === "function") await iterator.return();
            return { value: { text: "", done: true }, done: true };
          }
        };
      }
    };
  }
  extractBlockText(value) {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) {
      return value.filter((part) => part && typeof part === "object" && part.type === "text").map((part) => String(part.text ?? "")).join("");
    }
    return "";
  }
  /** Keep only the first balanced JSON object, dropping fences, thinking tags and trailing text. */
  firstJsonObject(content) {
    const text = content.replace(/<think[\s\S]*?<\/think>/gi, "").replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    const start = text.indexOf("{");
    if (start < 0) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) return text.slice(start, i + 1);
      }
    }
    return null;
  }
  parseJsonObject(content) {
    const candidate = this.firstJsonObject(content);
    if (!candidate) return null;
    try {
      JSON.parse(candidate);
      return candidate;
    } catch {
      return null;
    }
  }
  /**
   * Non-stream completion used by the approval gate. DeepSeek JSON Mode guidance:
   * the prompt already contains the "JSON" keyword and an example object (the
   * backend SYSTEM_PROMPT does), so the model is steered to emit JSON only.
   * DSH's provider-neutral llm.stream has no response_format option, so the
   * bridge enforces the contract instead: extract the first balanced object,
   * retry once with a larger token budget if the reply was blank/truncated, and
   * fail with a clear error instead of handing garbage to the backend.
   */
  async completeJson(selection, request) {
    let attempt = 0;
    let content = "";
    let maxTokens = request.max_tokens ?? 512;
    while (attempt < 2) {
      const messages = attempt === 0 ? request.messages : [
        ...request.messages,
        {
          role: "user",
          content: 'Your previous reply was not a single valid JSON object. Reply with only that JSON object, for example {"decision":"approve","reason":"..."}, with no markdown fences or extra text.'
        }
      ];
      content = "";
      for await (const piece of this.callModel(selection, {
        ...request,
        messages,
        max_tokens: maxTokens
      })) {
        content += piece.text;
      }
      const candidate = this.parseJsonObject(content);
      if (candidate) return candidate;
      attempt++;
      maxTokens = Math.min(4096, Math.max(maxTokens * 2, 1024));
    }
    throw new Error(
      content.trim().length === 0 ? "\u6A21\u578B\u8FD4\u56DE\u4E86\u7A7A\u5185\u5BB9\uFF08JSON \u8F93\u51FA\u53EF\u80FD\u88AB\u4E22\u5F03\uFF09\uFF0C\u8BF7\u91CD\u8BD5" : "\u6A21\u578B\u672A\u8FD4\u56DE\u6709\u6548\u7684 JSON \u5BF9\u8C61"
    );
  }
  async handle(request, response) {
    try {
      const path = request.url?.split("?")[0] ?? "";
      if (path === "/v1/models" && request.method === "GET") {
        const selection2 = await this.resolveSelection();
        sendJson(response, 200, {
          object: "list",
          data: [
            {
              id: `${selection2.provider}/${selection2.model}`,
              object: "model",
              created: Math.floor(Date.now() / 1e3),
              owned_by: selection2.provider
            }
          ]
        });
        return;
      }
      if (path !== "/v1/chat/completions" && path !== "/chat/completions" || request.method !== "POST") {
        throw new HttpError(404, "not found");
      }
      const raw = await readBody(request);
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new HttpError(400, "\u8BF7\u6C42\u4F53\u4E0D\u662F\u6709\u6548\u7684 JSON");
      }
      const chatRequest = parseRequest(parsed);
      const selection = await this.resolveSelection();
      const modelId = `${selection.provider}/${selection.model}`;
      const created = Math.floor(Date.now() / 1e3);
      const completionId = `chatcmpl-${randomBytes(10).toString("hex")}`;
      if (chatRequest.stream) {
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          connection: "keep-alive"
        });
        const send = (payload) => response.write(`data: ${JSON.stringify(payload)}

`);
        send({
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model: modelId,
          choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }]
        });
        for await (const piece of this.callModel(selection, chatRequest)) {
          if (piece.text) {
            send({
              id: completionId,
              object: "chat.completion.chunk",
              created,
              model: modelId,
              choices: [{ index: 0, delta: { content: piece.text }, finish_reason: null }]
            });
          }
        }
        send({
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model: modelId,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
        });
        response.end("data: [DONE]\n\n");
        return;
      }
      const content = await this.completeJson(selection, chatRequest);
      sendJson(response, 200, {
        id: completionId,
        object: "chat.completion",
        created,
        model: modelId,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content },
            finish_reason: "stop"
          }
        ],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof HttpError) {
        sendOpenAiError(response, error.status, message);
      } else if (!response.headersSent) {
        sendOpenAiError(response, 500, message);
      }
    }
  }
};

// src/service.ts
var PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
function log(message) {
  console.log(`[dsh-remote-ssh] ${message}`);
}
function platformFolder() {
  return `${process.platform}-${process.arch}`;
}
function resolveBinary(config) {
  if (config.binaryPath) return config.binaryPath;
  const name2 = process.platform === "win32" ? "dsh-remote-ssh-core.exe" : "dsh-remote-ssh-core";
  const candidates = [
    join(PACKAGE_ROOT, "bin", platformFolder(), name2),
    join(PACKAGE_ROOT, "bin", name2),
    join(PACKAGE_ROOT, "core", "target", "release", name2),
    join(PACKAGE_ROOT, "core", "target", "debug", name2)
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    `\u672A\u627E\u5230 Remote SSH \u540E\u7AEF\u53EF\u6267\u884C\u6587\u4EF6\uFF0C\u8BF7\u5148\u6784\u5EFA core\uFF08\u67E5\u627E\u8DEF\u5F84\uFF1A${candidates.join(", ")}\uFF09`
  );
}
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer2();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("\u65E0\u6CD5\u5206\u914D\u672C\u5730\u7AEF\u53E3"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}
function profileDirectory() {
  const here = fileURLToPath(import.meta.url);
  const marker = `${sep}node_modules${sep}`;
  const index = here.lastIndexOf(marker);
  if (index < 0) return null;
  return here.slice(0, index);
}
function patchFilePath() {
  const profile = profileDirectory();
  if (profile) return join(profile, "cordis.patch.yml");
  const home = process.env.DSH_HOME ?? join(homedir(), ".dsh");
  return join(home, "cordis.patch.yml");
}
var RemoteSshService = class extends TypertRemoteService {
  constructor(ctx, config = {}) {
    super(ctx, "remoteSsh");
    this.ctx = ctx;
    this.config = config;
    this.aiBridge = new AiBridgeServer(ctx);
  }
  child = null;
  token = "";
  baseUrl = null;
  lastError = null;
  mcp = null;
  starting = null;
  toolRegistry = null;
  toolSpecs = null;
  toolDisposers = [];
  aiBridge;
  async start() {
    if (this.child !== null) return;
    if (this.starting !== null) return this.starting;
    this.starting = this.spawnBackend().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }
  async spawnBackend() {
    const binary = resolveBinary(this.config);
    const dataDir = this.config.dataDir ?? join(process.env.DSH_HOME ?? join(homedir(), ".dsh"), "remote-ssh");
    mkdirSync(dataDir, { recursive: true });
    const port = this.config.adminPort ?? await freePort();
    this.token = randomBytes2(32).toString("hex");
    try {
      const endpoint = await this.aiBridge.start();
      log(`DSH OpenAI \u517C\u5BB9\u6865\u63A5\u5DF2\u542F\u52A8\uFF1A${endpoint.url}`);
    } catch (error) {
      log(`DSH OpenAI \u517C\u5BB9\u6865\u63A5\u542F\u52A8\u5931\u8D25\uFF1A${String(error)}`);
    }
    const env = {
      ...process.env,
      DSH_REMOTE_SSH_ADMIN_TOKEN: this.token
    };
    const child = spawn(binary, [dataDir, String(port), "127.0.0.1"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    this.child = child;
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("\u540E\u7AEF\u542F\u52A8\u8D85\u65F6")), 3e4);
      let buffer = "";
      child.stdout?.on("data", (chunk) => {
        buffer += chunk.toString();
        for (const line of buffer.split("\n")) {
          if (!line.trim().startsWith("{")) continue;
          try {
            const parsed = JSON.parse(line);
            if (parsed.ready) {
              clearTimeout(timer);
              resolve();
              return;
            }
          } catch {
          }
        }
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`\u540E\u7AEF\u8FDB\u7A0B\u63D0\u524D\u9000\u51FA\uFF08code ${code}\uFF09`));
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    child.stderr?.on("data", (chunk) => {
      const text = chunk.toString().trim();
      if (text) log(`backend: ${text}`);
    });
    child.on("exit", (code) => {
      this.child = null;
      this.baseUrl = null;
      this.mcp = null;
      this.lastError = `\u540E\u7AEF\u8FDB\u7A0B\u5DF2\u9000\u51FA\uFF08code ${code}\uFF09`;
    });
    try {
      await ready;
      this.baseUrl = `http://127.0.0.1:${port}`;
      await this.refreshMcpStatus();
      this.cleanupLegacyMcpRow();
      await this.refreshHostTools();
      this.lastError = null;
    } catch (error) {
      this.lastError = String(error);
      log(`\u542F\u52A8\u5931\u8D25\uFF1A${this.lastError}`);
      await this.stop();
      throw error;
    }
  }
  async adminFetch(path, body, signal) {
    if (this.baseUrl === null) throw new Error("Remote SSH \u540E\u7AEF\u5C1A\u672A\u5C31\u7EEA");
    return fetch(`${this.baseUrl}${path}`, {
      method: body === void 0 ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${this.token}`,
        ...body === void 0 ? {} : { "content-type": "application/json" }
      },
      ...body === void 0 ? {} : { body },
      ...signal === void 0 ? {} : { signal }
    });
  }
  async refreshMcpStatus() {
    const response = await this.adminFetch("/api/mcp_status", "{}");
    const payload = await response.json();
    this.mcp = {
      running: Boolean(payload.running),
      host: payload.host ?? "127.0.0.1",
      port: payload.port ?? 0,
      error: payload.error ?? null
    };
  }
  /**
   * Remove a legacy `@deepseek-ai/dsh-mcp-client` row this plugin wrote into
   * the profile patch before native tool registration existed. The broken
   * `!!js Bearer …` row used to make the MCP client fail on load.
   */
  cleanupLegacyMcpRow() {
    const file = patchFilePath();
    try {
      if (!existsSync(file)) return;
      const current = readFileSync(file, "utf8");
      if (!current.includes(MCP_ENTRY_ID)) return;
      const stripped = stripManagedMcpRows(current);
      const next = `${stripped.replace(/\s+$/, "")}
`;
      if (next === current) return;
      try {
        writeFileSync(`${file}.${Date.now()}.bak`, current, "utf8");
      } catch {
      }
      const temporary = `${file}.${process.pid}.tmp`;
      writeFileSync(temporary, next, "utf8");
      renameSync(temporary, file);
      log(`\u5DF2\u79FB\u9664\u65E7\u7248 MCP \u5BA2\u6237\u7AEF\u6761\u76EE ${MCP_ENTRY_ID}\uFF0C\u6539\u7528\u539F\u751F\u5DE5\u5177\u6CE8\u518C`);
    } catch (error) {
      log(`\u6E05\u7406\u65E7\u7248 MCP \u6761\u76EE\u5931\u8D25\uFF1A${String(error)}`);
    }
  }
  /** Attach the host `ctx.tools` service; returns a disposer detaching it. */
  attachToolRegistry(registry) {
    this.toolRegistry = registry;
    this.applyHostTools();
    return () => {
      if (this.toolRegistry === registry) this.toolRegistry = null;
      this.disposeHostTools();
    };
  }
  disposeHostTools() {
    for (const dispose of this.toolDisposers.splice(0)) {
      try {
        dispose();
      } catch {
      }
    }
  }
  applyHostTools() {
    this.disposeHostTools();
    if (!this.toolRegistry || !this.toolSpecs) return;
    const bridge = {
      callTool: (name2, args, signal) => this.callTool(name2, args, signal)
    };
    for (const spec of this.toolSpecs) {
      try {
        const dispose = this.toolRegistry.register(createHostTool(bridge, spec));
        if (typeof dispose === "function") this.toolDisposers.push(dispose);
      } catch (error) {
        log(`\u6CE8\u518C\u5DE5\u5177 ${spec.name} \u5931\u8D25\uFF1A${String(error)}`);
      }
    }
    log(`\u5DF2\u6CE8\u518C ${this.toolDisposers.length} \u4E2A\u539F\u751F Remote SSH \u5DE5\u5177`);
  }
  async refreshHostTools() {
    if ((this.config.mcpRegistration ?? "native") === "off") return;
    try {
      const payload = await this.call("mcp_tools", "{}");
      const parsed = JSON.parse(payload);
      if (!Array.isArray(parsed)) throw new Error("mcp_tools \u8FD4\u56DE\u4E86\u65E0\u6548\u683C\u5F0F");
      this.toolSpecs = parsed.filter(
        (item) => typeof item === "object" && item !== null && typeof item.name === "string"
      );
      this.applyHostTools();
    } catch (error) {
      this.lastError = `\u8BFB\u53D6\u5DE5\u5177\u5217\u8868\u5931\u8D25\uFF1A${String(error)}`;
      log(this.lastError);
    }
  }
  async callTool(name2, args, signal) {
    const response = await this.adminFetch(
      "/api/mcp_tool",
      JSON.stringify({ name: name2, arguments: args ?? {} }),
      signal
    );
    const text = await response.text();
    if (!response.ok) {
      let message = text;
      try {
        const parsed2 = JSON.parse(text);
        if (parsed2.error) message = parsed2.error;
      } catch {
      }
      throw new Error(message || `\u7BA1\u7406\u63A5\u53E3\u8FD4\u56DE ${response.status}`);
    }
    const parsed = JSON.parse(text);
    return {
      isError: parsed.isError === true,
      text: typeof parsed.text === "string" ? parsed.text : ""
    };
  }
  async call(command, argsJson) {
    const response = await this.adminFetch(`/api/${encodeURIComponent(command)}`, argsJson || "{}");
    const text = await response.text();
    if (!response.ok) {
      let message = text;
      try {
        const parsed = JSON.parse(text);
        if (parsed.error) message = parsed.error;
      } catch {
      }
      throw new Error(message || `\u7BA1\u7406\u63A5\u53E3\u8FD4\u56DE ${response.status}`);
    }
    return text;
  }
  async status() {
    return JSON.stringify({
      running: this.child !== null && this.baseUrl !== null,
      adminUrl: this.baseUrl,
      mcp: this.mcp,
      error: this.lastError
    });
  }
  async stop() {
    this.disposeHostTools();
    const child = this.child;
    this.child = null;
    this.baseUrl = null;
    this.mcp = null;
    if (child !== null) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 5e3);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill();
      });
    }
    await this.aiBridge.stop();
  }
};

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
  id: "dsh-remote-ssh#remoteSsh/call",
  service: "remoteSsh",
  namespace: "remoteSsh",
  method: "call",
  invocation: Object.freeze({ kind: "direct" }),
  parameters: Object.freeze([
    Object.freeze({
      name: "command",
      wire: "command",
      source: "json",
      codec: strictCodec("dsh-remote-ssh/types#Command", z.string())
    }),
    Object.freeze({
      name: "argsJson",
      wire: "argsJson",
      source: "json",
      codec: strictCodec("dsh-remote-ssh/types#ArgsJson", z.string())
    })
  ]),
  result: strictCodec("dsh-remote-ssh/types#CallResult", z.string()),
  sourceLocation: Object.freeze({ file: "src/wire.ts", line: 1, column: 1 })
});
var STATUS_DESCRIPTOR = Object.freeze({
  id: "dsh-remote-ssh#remoteSsh/status",
  service: "remoteSsh",
  namespace: "remoteSsh",
  method: "status",
  invocation: Object.freeze({ kind: "direct" }),
  parameters: Object.freeze([]),
  result: strictCodec("dsh-remote-ssh/types#StatusJson", z.string()),
  sourceLocation: Object.freeze({ file: "src/wire.ts", line: 1, column: 1 })
});
var REMOTE_SSH_INVOCATIONS = Object.freeze([
  CALL_DESCRIPTOR,
  STATUS_DESCRIPTOR
]);

// src/typert.host.ts
var TYPERT = Object.freeze({
  package: "dsh-remote-ssh",
  face: "host",
  schemas: Object.freeze([]),
  invocations: REMOTE_SSH_INVOCATIONS,
  model: Object.freeze({
    services: Object.freeze([]),
    events: Object.freeze([]),
    objects: Object.freeze([])
  })
});

// src/index.ts
var name = "dsh-remote-ssh";
async function apply(ctx, config = {}) {
  await ctx.plugin(RemoteSshService, config);
  if (ctx.fiber?.uid === null) return;
  const service = ctx.get("remoteSsh");
  ctx.inject(["tools"], (scope) => {
    scope.effect(() => {
      const detach = service.attachToolRegistry({
        register: (definition) => scope.tools.register(definition)
      });
      return () => detach();
    }, "dsh-remote-ssh: native tools");
  });
  ctx.effect(
    () => {
      void service.start().catch((error) => {
        console.error(`[dsh-remote-ssh] \u540E\u7AEF\u542F\u52A8\u5931\u8D25\uFF1A${String(error)}`);
      });
      return () => {
        void service.stop();
      };
    },
    "dsh-remote-ssh: backend process"
  );
}
export {
  REMOTE_SSH_INVOCATIONS,
  RemoteSshService,
  TYPERT,
  apply,
  name
};
