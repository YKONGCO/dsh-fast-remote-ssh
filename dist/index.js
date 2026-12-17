import { createRequire as __cr } from 'node:module';const require = __cr(import.meta.url);

// src/service.ts
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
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
  toolRegistry = null;
  toolSpecs = null;
  toolDisposers = [];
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
