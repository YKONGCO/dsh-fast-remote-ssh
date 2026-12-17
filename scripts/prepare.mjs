import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const folder = `${process.platform}-${process.arch}`;
const name = process.platform === "win32" ? "dsh-remote-ssh-core.exe" : "dsh-remote-ssh-core";
const target = join(root, "bin", folder, name);

if (existsSync(target)) {
  console.log(`[dsh-remote-ssh] backend binary present: ${target}`);
  process.exit(0);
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
    ["build", "--release", "--manifest-path", "core/Cargo.toml", "--bin", "dsh-remote-ssh-core"],
    { cwd: root, stdio: "inherit" },
  );
  const built = join(root, "core", "target", "release", name);
  mkdirSync(join(root, "bin", folder), { recursive: true });
  copyFileSync(built, target);
  console.log(`[dsh-remote-ssh] backend built: ${target}`);
} catch (error) {
  console.warn(`[dsh-remote-ssh] 后端构建失败：${String(error)}`);
}
