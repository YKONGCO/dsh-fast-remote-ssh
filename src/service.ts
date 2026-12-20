import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { MCP_ENTRY_ID, stripManagedMcpRows } from "./mcp-patch.js";
import {
  createHostTool,
  type HostToolRegistry,
  type HostToolResult,
  type HostToolSpec,
} from "./host-tools.js";
import { AiBridgeServer } from "./ai-bridge.js";

export interface RemoteSshConfig {
  dataDir?: string;
  binaryPath?: string;
  adminPort?: number;
  /**
   * `patch` / `native` (default) registers the backend tools directly on the
   * host through `ctx.tools`, so no MCP client row is needed. `off` disables
   * tool registration. Legacy values stay accepted for config compatibility.
   */
  mcpRegistration?: "native" | "patch" | "off";
  /** Legacy field kept so old profile configs still type-check; native tools ignore it. */
  mcpTokenMode?: "credential" | "env" | "plain";
  serverName?: string;
}

export interface BackendStatus {
  running: boolean;
  adminUrl: string | null;
  mcp: { running: boolean; host: string; port: number; error: string | null } | null;
  error: string | null;
}

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function log(message: string): void {
  console.log(`[dsh-remote-ssh] ${message}`);
}

function platformFolder(): string {
  return `${process.platform}-${process.arch}`;
}

export function resolveBinary(config: RemoteSshConfig): string {
  if (config.binaryPath) return config.binaryPath;
  const name = process.platform === "win32" ? "dsh-fast-remote-ssh-core.exe" : "dsh-fast-remote-ssh-core";
  const candidates = [
    join(PACKAGE_ROOT, "bin", platformFolder(), name),
    join(PACKAGE_ROOT, "bin", name),
    join(PACKAGE_ROOT, "core", "target", "release", name),
    join(PACKAGE_ROOT, "core", "target", "debug", name),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    `未找到 Remote SSH 后端可执行文件，请先构建 core（查找路径：${candidates.join(", ")}）`,
  );
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("无法分配本地端口"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

function profileDirectory(): string | null {
  const here = fileURLToPath(import.meta.url);
  const marker = `${sep}node_modules${sep}`;
  const index = here.lastIndexOf(marker);
  if (index < 0) return null;
  return here.slice(0, index);
}

function patchFilePath(): string {
  const profile = profileDirectory();
  if (profile) return join(profile, "cordis.patch.yml");
  const home = process.env.DSH_HOME ?? join(homedir(), ".dsh");
  return join(home, "cordis.patch.yml");
}

/**
 * Host service exposing the SSH backend lifecycle and registering the backend
 * tool set directly on `ctx.tools` for the plugin frontend and AI agents.
 */
export class RemoteSshService extends TypertRemoteService {
  private child: ChildProcess | null = null;
  private token = "";
  private baseUrl: string | null = null;
  private lastError: string | null = null;
  private mcp: BackendStatus["mcp"] = null;
  private starting: Promise<void> | null = null;
  private toolRegistry: HostToolRegistry | null = null;
  private toolSpecs: HostToolSpec[] | null = null;
  private toolDisposers: (() => void)[] = [];
  private readonly aiBridge: AiBridgeServer;

  constructor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private readonly ctx: any,
    private readonly config: RemoteSshConfig = {},
  ) {
    super(ctx, "remoteSsh");
    this.aiBridge = new AiBridgeServer(ctx);
  }

  async start(): Promise<void> {
    if (this.child !== null) return;
    if (this.starting !== null) return this.starting;
    this.starting = this.spawnBackend().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async spawnBackend(): Promise<void> {
    const binary = resolveBinary(this.config);
    const dataDir =
      this.config.dataDir ?? join(process.env.DSH_HOME ?? join(homedir(), ".dsh"), "fast-remote-ssh");
    mkdirSync(dataDir, { recursive: true });
    const port = this.config.adminPort ?? (await freePort());
    this.token = randomBytes(32).toString("hex");

    try {
      const endpoint = await this.aiBridge.start();
      log(`DSH OpenAI 兼容桥接已启动：${endpoint.url}`);
    } catch (error) {
      log(`DSH OpenAI 兼容桥接启动失败：${String(error)}`);
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DSH_REMOTE_SSH_ADMIN_TOKEN: this.token,
    };

    const child = spawn(binary, [dataDir, String(port), "127.0.0.1"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("后端启动超时")), 30000);
      let buffer = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        buffer += chunk.toString();
        for (const line of buffer.split("\n")) {
          if (!line.trim().startsWith("{")) continue;
          try {
            const parsed = JSON.parse(line) as { ready?: boolean };
            if (parsed.ready) {
              clearTimeout(timer);
              resolve();
              return;
            }
          } catch {
            /* ignore partial lines */
          }
        }
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`后端进程提前退出（code ${code}）`));
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString().trim();
      if (text) log(`backend: ${text}`);
    });
    child.on("exit", (code) => {
      this.child = null;
      this.baseUrl = null;
      this.mcp = null;
      this.lastError = `后端进程已退出（code ${code}）`;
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
      log(`启动失败：${this.lastError}`);
      await this.stop();
      throw error;
    }
  }

  private async adminFetch(path: string, body?: string, signal?: AbortSignal): Promise<Response> {
    if (this.baseUrl === null) throw new Error("Remote SSH 后端尚未就绪");
    return fetch(`${this.baseUrl}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body }),
      ...(signal === undefined ? {} : { signal }),
    });
  }

  private async refreshMcpStatus(): Promise<void> {
    const response = await this.adminFetch("/api/mcp_status", "{}");
    const payload = (await response.json()) as {
      running?: boolean;
      host?: string;
      port?: number;
      error?: string | null;
    };
    this.mcp = {
      running: Boolean(payload.running),
      host: payload.host ?? "127.0.0.1",
      port: payload.port ?? 0,
      error: payload.error ?? null,
    };
  }

  /**
   * Remove a legacy `@deepseek-ai/dsh-mcp-client` row this plugin wrote into
   * the profile patch before native tool registration existed. The broken
   * `!!js Bearer …` row used to make the MCP client fail on load.
   */
  private cleanupLegacyMcpRow(): void {
    const file = patchFilePath();
    try {
      if (!existsSync(file)) return;
      const current = readFileSync(file, "utf8");
      if (!current.includes(MCP_ENTRY_ID)) return;
      const stripped = stripManagedMcpRows(current);
      const next = `${stripped.replace(/\s+$/, "")}\n`;
      if (next === current) return;
      try {
        writeFileSync(`${file}.${Date.now()}.bak`, current, "utf8");
      } catch {
        /* a best-effort backup must not block the repair */
      }
      const temporary = `${file}.${process.pid}.tmp`;
      writeFileSync(temporary, next, "utf8");
      renameSync(temporary, file);
      log(`已移除旧版 MCP 客户端条目 ${MCP_ENTRY_ID}，改用原生工具注册`);
    } catch (error) {
      log(`清理旧版 MCP 条目失败：${String(error)}`);
    }
  }

  /** Attach the host `ctx.tools` service; returns a disposer detaching it. */
  attachToolRegistry(registry: HostToolRegistry): () => void {
    this.toolRegistry = registry;
    this.applyHostTools();
    return () => {
      if (this.toolRegistry === registry) this.toolRegistry = null;
      this.disposeHostTools();
    };
  }

  private disposeHostTools(): void {
    for (const dispose of this.toolDisposers.splice(0)) {
      try {
        dispose();
      } catch {
        /* a failed disposer must not block the others */
      }
    }
  }

  private applyHostTools(): void {
    this.disposeHostTools();
    if (!this.toolRegistry || !this.toolSpecs) return;
    const bridge = {
      callTool: (name: string, args: unknown, signal?: AbortSignal) =>
        this.callTool(name, args, signal),
    };
    for (const spec of this.toolSpecs) {
      try {
        const dispose = this.toolRegistry.register(createHostTool(bridge, spec));
        if (typeof dispose === "function") this.toolDisposers.push(dispose as () => void);
      } catch (error) {
        log(`注册工具 ${spec.name} 失败：${String(error)}`);
      }
    }
    log(`已注册 ${this.toolDisposers.length} 个原生 Remote SSH 工具`);
  }

  private async refreshHostTools(): Promise<void> {
    if ((this.config.mcpRegistration ?? "native") === "off") return;
    try {
      const payload = await this.call("mcp_tools", "{}");
      const parsed: unknown = JSON.parse(payload);
      if (!Array.isArray(parsed)) throw new Error("mcp_tools 返回了无效格式");
      this.toolSpecs = parsed.filter(
        (item: unknown): item is HostToolSpec =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as HostToolSpec).name === "string",
      );
      this.applyHostTools();
    } catch (error) {
      this.lastError = `读取工具列表失败：${String(error)}`;
      log(this.lastError);
    }
  }

  async callTool(name: string, args: unknown, signal?: AbortSignal): Promise<HostToolResult> {
    const response = await this.adminFetch(
      "/api/mcp_tool",
      JSON.stringify({ name, arguments: args ?? {} }),
      signal,
    );
    const text = await response.text();
    if (!response.ok) {
      let message = text;
      try {
        const parsed = JSON.parse(text) as { error?: string };
        if (parsed.error) message = parsed.error;
      } catch {
        /* keep raw text */
      }
      throw new Error(message || `管理接口返回 ${response.status}`);
    }
    const parsed = JSON.parse(text) as { isError?: boolean; text?: string };
    return {
      isError: parsed.isError === true,
      text: typeof parsed.text === "string" ? parsed.text : "",
    };
  }

  async call(command: string, argsJson: string): Promise<string> {
    const response = await this.adminFetch(`/api/${encodeURIComponent(command)}`, argsJson || "{}");
    const text = await response.text();
    if (!response.ok) {
      let message = text;
      try {
        const parsed = JSON.parse(text) as { error?: string };
        if (parsed.error) message = parsed.error;
      } catch {
        /* keep raw text */
      }
      throw new Error(message || `管理接口返回 ${response.status}`);
    }
    return text;
  }

  async status(): Promise<string> {
    return JSON.stringify({
      running: this.child !== null && this.baseUrl !== null,
      adminUrl: this.baseUrl,
      mcp: this.mcp,
      error: this.lastError,
    } satisfies BackendStatus);
  }

  async stop(): Promise<void> {
    this.disposeHostTools();
    const child = this.child;
    this.child = null;
    this.baseUrl = null;
    this.mcp = null;
    if (child !== null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 5000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill();
      });
    }
    await this.aiBridge.stop();
  }
}
