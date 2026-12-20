import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const folder = `${process.platform}-${process.arch}`;
const ext = process.platform === "win32" ? ".exe" : "";
const name = `dsh-fast-remote-ssh-core${ext}`;
const target = join(root, "bin", folder, name);

if (existsSync(target)) {
  console.log(`[dsh-remote-ssh] backend binary present: ${target}`);
  process.exit(0);
}

/** Fetch the prebuilt binary attached to the matching GitHub release. */
async function downloadPrebuilt() {
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const asset = `dsh-fast-remote-ssh-core-${version}-${folder}${ext}`;
  const url = `https://github.com/YKONGCO/dsh-fast-remote-ssh/releases/download/v${version}/${asset}`;
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 1024 * 1024) {
    throw new Error(`downloaded file is unexpectedly small (${bytes.length} bytes)`);
  }
  mkdirSync(join(root, "bin", folder), { recursive: true });
  writeFileSync(target, bytes);
  if (process.platform !== "win32") chmodSync(target, 0o755);
  console.log(`[dsh-remote-ssh] backend downloaded: ${target}`);
}

try {
  await downloadPrebuilt();
  process.exit(0);
} catch (error) {
  console.warn(`[dsh-remote-ssh] 预编译后端下载失败：${String(error)}`);
}

const cargo = spawnSync(process.platform === "win32" ? "cargo.exe" : "cargo", ["--version"], {
  stdio: "ignore",
});
if (cargo.status !== 0) {
  console.warn(
    "[dsh-remote-ssh] 未找到预编译后端，且本机没有 cargo；插件可安装，但需要手动提供 bin/<platform>-<arch>/ 下的可执行文件。",
  );
  process.exit(0);
}

try {
  execFileSync(
    process.platform === "win32" ? "cargo.exe" : "cargo",
    ["build", "--release", "--manifest-path", "core/Cargo.toml", "--bin", "dsh-fast-remote-ssh-core"],
    { cwd: root, stdio: "inherit" },
  );
  const built = join(root, "core", "target", "release", name);
  mkdirSync(join(root, "bin", folder), { recursive: true });
  copyFileSync(built, target);
  console.log(`[dsh-remote-ssh] backend built: ${target}`);
} catch (error) {
  console.warn(`[dsh-remote-ssh] 后端构建失败：${String(error)}`);
}
