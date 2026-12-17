import { createRequire as __cr } from 'node:module';const require = __cr(import.meta.url);

// src/service.ts
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
var PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
var ENTRY_ID = "dsh-remote-ssh-mcp";
var TOKEN_ENV = "DSH_REMOTE_SSH_MCP_TOKEN";
var MCP_CLIENT_PACKAGE = "@deepseek-ai/dsh-mcp-client";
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
    const server = createServer();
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
function mcpFragment(options) {
  const authorization = options.tokenMode === "plain" ? `Bearer ${options.token}` : `"Bearer " + process.env.${TOKEN_ENV}`;
  return [
    "",
    "# dsh-remote-ssh: MCP server row managed by the plugin (append-only).",
    "- insert:",
    `    - id: ${ENTRY_ID}`,
    '      name: "@deepseek-ai/dsh-mcp-client"',
    "      config:",
    `        serverName: ${options.serverName}`,
    "        transport: streamable-http",
    `        url: ${options.url}`,
    "        headers:",
    `          Authorization: !!js ${authorization}`,
    ""
  ].join("\n");
}
var RemoteSshService = class extends TypertRemoteService {
  constructor(ctx, config = {}) {
    super(ctx, "remoteSsh");
    this.ctx = ctx;
    this.config = config;
  }
  child = null;
  token = "";
  baseUrl = null;
  lastError = null;
  mcp = null;
  starting = null;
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
    this.token = randomBytes(32).toString("hex");
    const child = spawn(binary, [dataDir, String(port), "127.0.0.1"], {
      env: { ...process.env, DSH_REMOTE_SSH_ADMIN_TOKEN: this.token },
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
      await this.registerMcp();
      this.lastError = null;
    } catch (error) {
      this.lastError = String(error);
      log(`\u542F\u52A8\u5931\u8D25\uFF1A${this.lastError}`);
      await this.stop();
      throw error;
    }
  }
  async adminFetch(path, body) {
    if (this.baseUrl === null) throw new Error("Remote SSH \u540E\u7AEF\u5C1A\u672A\u5C31\u7EEA");
    return fetch(`${this.baseUrl}${path}`, {
      method: body === void 0 ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${this.token}`,
        ...body === void 0 ? {} : { "content-type": "application/json" }
      },
      ...body === void 0 ? {} : { body }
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
    if (payload.token) process.env[TOKEN_ENV] = payload.token;
  }
  async registerMcp() {
    if ((this.config.mcpRegistration ?? "patch") === "off") return;
    if (this.mcp === null || !this.mcp.running) {
      log("MCP \u670D\u52A1\u672A\u8FD0\u884C\uFF0C\u8DF3\u8FC7\u81EA\u52A8\u6CE8\u518C");
      return;
    }
    const serverName = this.config.serverName ?? "remote_ssh";
    const host = this.mcp.host.includes(":") ? `[${this.mcp.host}]` : this.mcp.host;
    const url = `http://${host}:${this.mcp.port}/mcp`;
    const token = process.env[TOKEN_ENV] ?? "";
    const mode = this.config.mcpTokenMode ?? "credential";
    if (mode === "credential" && token) {
      const editor = this.ctx?.get?.("configEditor");
      const credentials = this.ctx?.get?.("credentials");
      if (editor && credentials) {
        try {
          await credentials.set(TOKEN_ENV, token);
          await this.ensureRow(editor, {
            serverName,
            transport: "streamable-http",
            url,
            expandTemplates: true,
            headers: { Authorization: `Bearer \${credential:${TOKEN_ENV}}` }
          });
          return;
        } catch (error) {
          log(`\u901A\u8FC7 configEditor \u6CE8\u518C\u5931\u8D25\uFF0C\u56DE\u9000\u5230\u5199\u5165 patch\uFF1A${String(error)}`);
        }
      } else {
        log("\u5BBF\u4E3B\u7F3A\u5C11 configEditor \u6216 credentials \u670D\u52A1\uFF0C\u56DE\u9000\u5230\u5199\u5165 patch");
      }
    }
    await this.writePatchRow(serverName, url, token, mode === "env" ? "env" : "plain");
  }
  /**
   * Make the MCP client row match the running backend and start it now.
   *
   * `configEditor.insert()` appends the row to the profile patch and reconciles
   * the Loader, so the tools appear without a DSH restart; `editRow()` rewrites
   * an existing row, which is what keeps a restarted backend's new port from
   * leaving a stale URL behind.
   */
  async ensureRow(editor, config) {
    const find = () => editor.entries().find((entry) => entry?.options?.id === ENTRY_ID);
    const existing = find();
    if (existing) {
      await editor.editRow(existing, () => config);
      log(`\u5DF2\u66F4\u65B0 MCP \u6761\u76EE ${ENTRY_ID} \u5E76\u91CD\u542F\u8BE5\u884C`);
      return;
    }
    try {
      await editor.insert({ id: ENTRY_ID, name: MCP_CLIENT_PACKAGE, config });
      log(`\u5DF2\u63D2\u5165\u5E76\u542F\u52A8 MCP \u6761\u76EE ${ENTRY_ID}`);
    } catch (error) {
      if (!/already exists/i.test(String(error))) throw error;
      const entry = find();
      if (!entry) throw error;
      await editor.editRow(entry, () => config);
      log(`\u5DF2\u66F4\u65B0 MCP \u6761\u76EE ${ENTRY_ID} \u5E76\u91CD\u542F\u8BE5\u884C`);
    }
  }
  /** Legacy path for hosts without `configEditor`: append the row to the patch file. */
  async writePatchRow(serverName, url, token, tokenMode) {
    const file = patchFilePath();
    try {
      const current = existsSync(file) ? readFileSync(file, "utf8") : "";
      if (current.includes(`id: ${ENTRY_ID}`)) {
        log(`MCP \u6761\u76EE\u5DF2\u5B58\u5728\uFF1A${file}`);
        return;
      }
      if (existsSync(file)) {
        copyFileSync(file, `${file}.${Date.now()}.bak`);
      }
      const fragment = mcpFragment({ serverName, url, token, tokenMode });
      writeFileSync(file, `${current.replace(/\s*$/, "")}
${fragment}`, "utf8");
      log(`\u5DF2\u5199\u5165 MCP \u6761\u76EE ${ENTRY_ID} \u2192 ${file}\uFF08\u91CD\u542F DSH \u540E\u751F\u6548\uFF09`);
    } catch (error) {
      log(`MCP \u81EA\u52A8\u6CE8\u518C\u5931\u8D25\uFF1A${String(error)}`);
    }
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
    const child = this.child;
    this.child = null;
    this.baseUrl = null;
    this.mcp = null;
    if (child === null) return;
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
