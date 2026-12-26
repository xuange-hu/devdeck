import { build } from "esbuild";
import { copyFileSync, writeFileSync, readFileSync, mkdirSync, mkdtempSync, renameSync, readdirSync, unlinkSync, rmdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const exe = join(dist, "devdeck.exe");
const require = createRequire(import.meta.url);

if (process.platform !== "win32") throw new Error("build:exe 仅支持 Windows；生成的文件使用当前 Node 运行时的系统与架构。");
if (Number(process.versions.node.split(".")[0]) < 20) throw new Error("build:exe 需要 Node.js 20 或更新版本的 SEA 支持。");
const postject = require.resolve("postject/dist/cli.js");
mkdirSync(dist, { recursive: true });
const work = mkdtempSync(join(dist, ".sea-build-"));
try {
  const blob = join(work, "sea-prep.blob");
  const stagedExe = join(work, "devdeck.exe");
  const bundle = join(work, "sea.cjs");
  const cfg = join(work, "sea-config.json");
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  console.log("[1/5] 生成 CJS bundle …");
  await build({
    entryPoints: [join(root, "src", "cli.ts")], bundle: true, platform: "node", format: "cjs", target: "node20", outfile: bundle,
    loader: { ".html": "text" }, sourcemap: false, define: { __DEVDECK_VERSION__: JSON.stringify(pkg.version) }, logLevel: "warning",
  });
  console.log("[2/5] 写入 SEA 配置 …");
  writeFileSync(cfg, JSON.stringify({ main: bundle, output: blob, disableExperimentalSEAWarning: true }, null, 2) + "\n");
  console.log("[3/5] 生成 SEA blob …");
  execFileSync(process.execPath, ["--experimental-sea-config", cfg], { cwd: root, stdio: "inherit", timeout: 120000 });
  console.log("[4/5] 复制 Node 运行时 …");
  copyFileSync(process.execPath, stagedExe);
  console.log("[5/5] 注入 blob …");
  execFileSync(process.execPath, ["--max-old-space-size=8192", postject, stagedExe, "NODE_SEA_BLOB", blob, "--sentinel-fuse", "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"], { cwd: root, stdio: "inherit", timeout: 600000 });
  const version = execFileSync(stagedExe, ["version"], { encoding: "utf8", timeout: 120000, windowsHide: true }).trim();
  if (!version.includes(pkg.version)) throw new Error("生成的 exe 版本验证失败: " + version);
  copyFileSync(join(dirname(process.execPath), "LICENSE"), join(work, "NODE-LICENSE.txt"));
  renameSync(stagedExe, exe);
  copyFileSync(join(work, "NODE-LICENSE.txt"), join(dist, "NODE-LICENSE.txt"));
  copyFileSync(join(root, "LICENSE"), join(dist, "LICENSE"));
  console.log("单文件 exe 已生成并验证: " + exe + "（" + process.arch + "）");
} finally {
  try {
    for (const f of readdirSync(work)) unlinkSync(join(work, f));
    rmdirSync(work);
  } catch { /* 清理失败不影响构建产物 */ }
}
