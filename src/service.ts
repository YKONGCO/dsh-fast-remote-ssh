import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";

export interface RemoteSshConfig {
  dataDir?: string;
  binaryPath?: string;
  adminPort?: number;
  mcpRegistration?: "patch" | "off";
  serverName?: string;
  mcpTokenMode?: "env" | "plain";
}

export interface BackendStatus {
  running: boolean;
  adminUrl: string | null;
  mcp: { running: boolean; host: string; port: number; error: string | null } | null;
  error: string | null;
}

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ENTRY_ID = "dsh-remote-ssh-mcp";
const TOKEN_ENV = "DSH_REMOTE_SSH_MCP_TOKEN";

function log(message: string): void {
  console.log(`[dsh-remote-ssh] ${message}`);
}

function platformFolder(): string {
  return `${process.platform}-${process.arch}`;
}

export function resolveBinary(config: RemoteSshConfig): string {
  if (config.binaryPath) return config.binaryPath;
  const name = process.platform === "win32" ? "dsh-remote-ssh-core.exe" : "dsh-remote-ssh-core";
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

function mcpFragment(options: {
  serverName: string;
  url: string;
  token: string;
  tokenMode: "env" | "plain";
}): string {
  const authorization =
    options.tokenMode === "plain"
      ? `Bearer ${options.token}`
      : `"Bearer " + process.env.${TOKEN_ENV}`;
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
    "",
  ].join("\n");
}

export class RemoteSshService extends TypertRemoteService {
  private child: ChildProcess | null = null;
  private token = "";
  private baseUrl: string | null = null;
  private lastError: string | null = null;
  private mcp: BackendStatus["mcp"] = null;
  private starting: Promise<void> | null = null;

  constructor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ctx: any,
    private readonly config: RemoteSshConfig = {},
  ) {
    super(ctx, "remoteSsh");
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
      this.config.dataDir ?? join(process.env.DSH_HOME ?? join(homedir(), ".dsh"), "remote-ssh");
    mkdirSync(dataDir, { recursive: true });
    const port = this.config.adminPort ?? (await freePort());
    this.token = randomBytes(32).toString("hex");
    const child = spawn(binary, [dataDir, String(port), "127.0.0.1"], {
      env: { ...process.env, DSH_REMOTE_SSH_ADMIN_TOKEN: this.token },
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
      await this.registerMcp();
      this.lastError = null;
    } catch (error) {
      this.lastError = String(error);
      log(`启动失败：${this.lastError}`);
      await this.stop();
      throw error;
    }
  }

  private async adminFetch(path: string, body?: string): Promise<Response> {
    if (this.baseUrl === null) throw new Error("Remote SSH 后端尚未就绪");
    return fetch(`${this.baseUrl}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body }),
    });
  }

  private async refreshMcpStatus(): Promise<void> {
    const response = await this.adminFetch("/api/mcp_status", "{}");
    const payload = (await response.json()) as {
      running?: boolean;
      host?: string;
      port?: number;
      token?: string;
      error?: string | null;
    };
    this.mcp = {
      running: Boolean(payload.running),
      host: payload.host ?? "127.0.0.1",
      port: payload.port ?? 0,
      error: payload.error ?? null,
    };
    if (payload.token) process.env[TOKEN_ENV] = payload.token;
  }

  private async registerMcp(): Promise<void> {
    if ((this.config.mcpRegistration ?? "patch") === "off") return;
    if (this.mcp === null || !this.mcp.running) {
      log("MCP 服务未运行，跳过自动注册");
      return;
    }
    const serverName = this.config.serverName ?? "remote_ssh";
    const url = `http://${this.mcp.host.includes(":") ? `[${this.mcp.host}]` : this.mcp.host}:${this.mcp.port}/mcp`;
    const file = patchFilePath();
    try {
      const current = existsSync(file) ? readFileSync(file, "utf8") : "";
      if (current.includes(`id: ${ENTRY_ID}`)) {
        log(`MCP 条目已存在：${file}`);
        return;
      }
      if (existsSync(file)) {
        copyFileSync(file, `${file}.${Date.now()}.bak`);
      }
      const token = process.env[TOKEN_ENV] ?? "";
      const fragment = mcpFragment({
        serverName,
        url,
        token,
        tokenMode: this.config.mcpTokenMode ?? "env",
      });
      writeFileSync(file, `${current.replace(/\s*$/, "")}\n${fragment}`, "utf8");
      log(`已写入 MCP 条目 ${ENTRY_ID} → ${file}（重启 DSH 后生效）`);
    } catch (error) {
      log(`MCP 自动注册失败：${String(error)}`);
    }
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
    const child = this.child;
    this.child = null;
    this.baseUrl = null;
    this.mcp = null;
    if (child === null) return;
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
}
