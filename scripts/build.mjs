import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, "dist");
mkdirSync(dist, { recursive: true });

const hostExternal = ["@deepseek-ai/*", "zod"];

await build({
  entryPoints: [join(root, "src/index.ts")],
  outfile: join(dist, "index.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: hostExternal,
  banner: { js: "import { createRequire as __cr } from 'node:module';const require = __cr(import.meta.url);" },
});

await build({
  entryPoints: [join(root, "src/typert.host.ts")],
  outfile: join(dist, "typert.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: hostExternal,
});

const viteBin = join(root, "node_modules", "vite", "bin", "vite.js");
execFileSync(process.execPath, [viteBin, "build"], { cwd: root, stdio: "inherit" });

const bundlePath = join(dist, "client.cjs");
if (!existsSync(bundlePath)) {
  throw new Error("vite 未生成 dist/client.cjs");
}
const code = readFileSync(bundlePath, "utf8");
const cssFiles = readdirSync(dist).filter((name) => name.endsWith(".css"));
const css = cssFiles.map((name) => readFileSync(join(dist, name), "utf8")).join("\n");
const styleInjector = css
  ? `;(function(){try{var s=document.createElement("style");s.setAttribute("data-dsh-remote-ssh","");s.textContent=${JSON.stringify(
      css,
    )};document.head.appendChild(s);}catch(e){console.error("[dsh-remote-ssh] 样式注入失败",e);}})();\n`
  : "";

// The bundle executes in the DSH renderer, where `process` is undefined. Vite
// folds `process.env.NODE_ENV` away (see vite.config.ts), but a dependency may
// still reference `process` directly, which throws ReferenceError and blanks the
// whole surface. A factory-scoped shim keeps such code on the browser branch
// without touching the host's globals.
const processShim = `var process=typeof globalThis!=="undefined"&&globalThis.process?globalThis.process:{env:{NODE_ENV:"production"},platform:"browser",versions:{},nextTick:function(f){queueMicrotask(f)},cwd:function(){return"/"}};\n`;

const leftovers = code.match(/process\.env\.NODE_ENV/g)?.length ?? 0;
if (leftovers > 0) {
  console.warn(
    `[dsh-remote-ssh] dist/client.js 仍含 ${leftovers} 处 process.env.NODE_ENV（已由运行时 shim 兜底，请检查 vite define）`,
  );
}

const wrapped = `window.__ModuleLoader__.load({id:"dsh-fast-remote-ssh",factory:(require)=>{var module={exports:{}};var exports=module.exports;\n${processShim}${styleInjector}${code}\nreturn module.exports;}});\n`;
writeFileSync(join(dist, "client.js"), wrapped, "utf8");
rmSync(bundlePath, { force: true });
for (const name of cssFiles) rmSync(join(dist, name), { force: true });
console.log("[dsh-remote-ssh] build finished: dist/index.js, dist/typert.js, dist/client.js");
