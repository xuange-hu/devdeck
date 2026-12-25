import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, win32, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "vscode", "extension.js"), "utf8");
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function harness(options: { platform?: string; executable?: string; port?: unknown; trusted?: boolean; folders?: string[]; files?: Record<string, string>; killResult?: boolean; killThrows?: boolean; externalResult?: boolean; externalReject?: boolean; execError?: any; stdout?: string; stderr?: string; picks?: any[]; input?: string } = {}) {
  const registered: Record<string, (...args: any[]) => any> = {};
  const spawned: any[] = [];
  const executed: any[] = [];
  const messages: string[] = [];
  const opened: string[] = [];
  const logs: string[] = [];
  const timers = new Map<number, () => void>();
  let clock = 0;
  const files = options.files || {};
  const platform = options.platform || "linux";
  const api = platform === "win32" ? win32 : posix;
  const canonical = (file: string) => file.replace(/\\/g, "/");
  const child = () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), killed: false, kills: 0, kill() { this.kills++; if (options.killThrows) throw new Error("EPERM"); if (options.killResult === false) return false; this.killed = true; return true; } });
  const output = { append: (v: string) => logs.push(v), appendLine: (v: string) => logs.push(v), show() {}, dispose() {} };
  const picks = [...(options.picks || [])];
  const vscode = {
    workspace: { isTrusted: options.trusted ?? true, workspaceFolders: (options.folders || []).map((fsPath) => ({ uri: { fsPath } })), getConfiguration: () => ({ get: (key: string) => key === "executable" ? options.executable : options.port }) },
    window: { createOutputChannel: () => output, createStatusBarItem: () => ({ show() {} }), showErrorMessage: async (v: string) => { messages.push(v); }, showInformationMessage: async (v: string) => { messages.push(v); }, showWarningMessage: async () => "终止", showQuickPick: async (items: any[]) => { const pick = picks.shift(); return typeof pick === "number" ? items[pick] : pick; }, showInputBox: async () => options.input },
    commands: { registerCommand: (name: string, fn: any) => { registered[name] = fn; return { dispose() {} }; } },
    env: { asExternalUri: async (uri: string) => "forwarded:" + uri, openExternal: async (uri: string) => { if (options.externalReject) throw new Error("浏览器拒绝"); opened.push(uri); return options.externalResult ?? true; }, clipboard: { writeText: async () => {} } },
    Uri: { parse: (v: string) => v }, StatusBarAlignment: { Right: 1 },
  };
  const sandbox: any = { module: { exports: {} }, process: { execPath: "editor-host", platform, env: { PATH: platform === "win32" ? "C:/npm;C:/tools" : "/bin" } }, setTimeout: (fn: () => void) => { timers.set(++clock, fn); return clock; }, clearTimeout: (id: number) => timers.delete(id), require: (name: string) => {
    if (name === "vscode") return vscode;
    if (name === "node:path") return api;
    if (name === "node:fs") return { existsSync: (file: string) => canonical(file) in files, statSync: (file: string) => { if (!(canonical(file) in files)) throw new Error("ENOENT"); return { isFile: () => true }; }, readFileSync: (file: string) => { if (!(canonical(file) in files)) throw new Error("ENOENT"); return files[canonical(file)]; } };
    if (name === "node:child_process") return { spawn: (cmd: string, args: string[], settings: any) => { const proc = child(); spawned.push({ cmd, args, settings, child: proc }); return proc; }, execFile: (cmd: string, args: string[], settings: any, callback: any) => { const proc = child(); executed.push({ cmd, args, settings, child: proc }); queueMicrotask(() => callback(options.execError, options.stdout ?? "[]", options.stderr ?? "")); return proc; } };
    throw new Error(name);
  } };
  vm.runInNewContext(source, sandbox, { filename: "extension.js" });
  sandbox.module.exports.activate({ subscriptions: [] });
  return { run: (name: string) => registered["devdeck." + name]!(), deactivate: () => sandbox.module.exports.deactivate(), spawned, executed, messages, opened, logs, timers };
}

test("扩展只执行 DevDeck 工作区产物，并遍历多根目录", async () => {
  const h = harness({ folders: ["/other", "/project"], files: { "/other/package.json": '{"name":"other"}', "/other/dist/cli.js": "", "/project/package.json": '{"name":"devdeck-cli"}', "/project/dist/cli.js": "" } });
  await h.run("openConsole");
  assert.equal(h.spawned[0].args[0], "/project/dist/cli.js");
  assert.equal(h.spawned[0].settings.env.ELECTRON_RUN_AS_NODE, "1");
});

test("普通项目的 dist/cli.js 不覆盖 PATH CLI", async () => {
  const h = harness({ folders: ["/other"], files: { "/other/dist/cli.js": "", "/other/package.json": '{"name":"other"}' } });
  await h.run("openConsole"); assert.equal(h.spawned[0].cmd, "devdeck");
});

test("Windows npm shim 解析到 JS，包含空格的路径不经 shell", async () => {
  const h = harness({ platform: "win32", executable: "C:/Program Files/npm/devdeck.cmd", files: { "C:/Program Files/npm/node_modules/devdeck-cli/dist/cli.js": "" } });
  await h.run("openConsole"); assert.equal(h.spawned[0].settings.shell, false); assert.equal(h.spawned[0].cmd, "editor-host"); assert.match(h.spawned[0].args[0], /Program Files/);
});

test("Windows PATH 默认 devdeck 可找到标准 npm shim", async () => {
  const h = harness({ platform: "win32", files: { "C:/npm/devdeck.cmd": "", "C:/npm/node_modules/devdeck-cli/dist/cli.js": "" } });
  await h.run("openConsole"); assert.equal(h.spawned[0].cmd, "editor-host");
});

test("显式 JavaScript CLI 使用 Node 模式", async () => {
  const h = harness({ executable: "/space dir/cli.js" }); await h.run("scanPorts"); assert.equal(h.executed[0].args[0], "/space dir/cli.js"); assert.equal(h.executed[0].settings.env.ELECTRON_RUN_AS_NODE, "1");
});

test("可执行路径的 shell 元字符保持为单一参数", async () => {
  const h = harness({ platform: "win32", executable: "C:/space dir/a&b.exe" }); await h.run("openConsole"); assert.equal(h.spawned[0].cmd, "C:/space dir/a&b.exe"); assert.equal(h.spawned[0].settings.shell, false);
});

test("非标准批处理入口拒绝运行并给出可用配置说明", async () => {
  const h = harness({ platform: "win32", executable: "C:/custom.cmd" }); await h.run("openConsole"); assert.equal(h.spawned.length, 0); assert.match(h.messages.join(""), /完整路径/);
});

test("受限工作区的所有执行入口都拒绝启动", async () => {
  const h = harness({ trusted: false, input: "8080" }); for (const name of ["openConsole", "scanPorts", "killPort"]) await h.run(name); assert.equal(h.spawned.length + h.executed.length, 0); assert.equal(h.messages.length, 3);
});

test("端口配置拒绝负数、小数、字符串和越界值", async () => {
  for (const port of [0, -1, 1.5, 65536, "8080"]) { const h = harness({ port }); await h.run("openConsole"); assert.equal(h.spawned.length, 0); assert.match(h.messages.join(""), /1-65535/); }
});

test("拆分 stdout URL 不提前截短端口，使用完整就绪行与远程转发", async () => {
  const h = harness(); await h.run("openConsole"); const child = h.spawned[0].child; child.stdout.emit("data", "http://127.0.0.1:76"); await flush(); assert.equal(h.opened.length, 0); child.stdout.emit("data", "76\n"); await flush(); assert.deepEqual(h.opened, ["forwarded:http://127.0.0.1:7676"]); assert.equal(h.timers.size, 0);
});

test("带 ANSI 色彩的就绪地址也能打开完整端口", async () => {
  const h = harness(); await h.run("openConsole"); assert.equal(h.spawned[0].settings.env.NO_COLOR, "1"); h.spawned[0].child.stdout.emit("data", "地址: \u001b[36mhttp://127.0.0.1:7676\u001b[0m\n"); await flush(); assert.deepEqual(h.opened, ["forwarded:http://127.0.0.1:7676"]);
});

test("启动失败清理定时器和状态并允许再次启动", async () => {
  const h = harness(); await h.run("openConsole"); h.spawned[0].child.emit("error", new Error("ENOENT")); assert.equal(h.timers.size, 0); assert.equal(h.opened.length, 0); await h.run("openConsole"); assert.equal(h.spawned.length, 2);
});

test("未就绪退出不会打开浏览器且会报告失败", async () => {
  const h = harness(); await h.run("openConsole"); h.spawned[0].child.emit("close", 1); assert.equal(h.timers.size, 0); assert.equal(h.opened.length, 0); assert.match(h.messages.join(""), /异常退出/);
});

test("启动超时只终止扩展拥有的子进程且不打开猜测地址", async () => {
  const h = harness(); await h.run("openConsole"); [...h.timers.values()][0]!(); assert.equal(h.spawned[0].child.kills, 1); assert.equal(h.opened.length, 0); assert.match(h.messages.join(""), /启动超时/);
});

test("终止失败不丢失进程句柄且不虚报成功", async () => {
  for (const opt of [{ killResult: false }, { killThrows: true }]) { const h = harness(opt); await h.run("openConsole"); h.run("stopConsole"); await h.run("openConsole"); assert.equal(h.spawned.length, 1); assert.equal(h.logs.some((s) => s.includes("已停止")), false); assert.ok(h.messages.length); }
});

test("等待 close 事件期间不允许重复启动", async () => {
  const h = harness(); await h.run("openConsole"); h.run("stopConsole"); await h.run("openConsole"); assert.equal(h.spawned.length, 1); h.spawned[0].child.emit("close", null, "SIGTERM"); await h.run("openConsole"); assert.equal(h.spawned.length, 2);
});

test("停止后的迟到输出不会打开浏览器", async () => {
  const h = harness(); await h.run("openConsole"); h.run("stopConsole"); h.spawned[0].child.stdout.emit("data", "http://127.0.0.1:7676\n"); await flush(); assert.equal(h.opened.length, 0);
});

test("浏览器失败返回值与异常均显示错误", async () => {
  for (const opt of [{ externalResult: false }, { externalReject: true }]) { const h = harness(opt); await h.run("openConsole"); h.spawned[0].child.stdout.emit("data", "http://127.0.0.1:7676\n"); await flush(); assert.match(h.messages.join(""), /浏览器/); }
});

test("命令未安装或超时具有明确错误且保留 stderr", async () => {
  for (const [execError, expected] of [[{ code: "ENOENT", message: "missing" }, /找不到 DevDeck/], [{ killed: true, message: "killed" }, /超时/]] as const) { const h = harness({ execError, stderr: "diagnostic" }); await h.run("scanPorts"); assert.match(h.messages.join(""), expected); assert.match(h.messages.join(""), /diagnostic/); }
});

test("无效 JSON 结构与端口记录不可触发 kill", async () => {
  for (const stdout of ["{}", "[null]", '[{"port":8080,"pid":"123"}]']) { const h = harness({ stdout }); await h.run("scanPorts"); assert.equal(h.executed.length, 1); assert.ok(h.messages.length); assert.equal(h.messages.includes("没有发现监听端口"), false); }
});

test("未知 PID 不能从列表执行终止", async () => {
  const h = harness({ stdout: '[{"port":8080,"pid":0,"process":"unknown"}]', picks: [0, { value: "kill" }] }); await h.run("scanPorts"); assert.equal(h.executed.length, 1); assert.match(h.messages.join(""), /PID/);
});

test("停用扩展清理启动计时器与执行中的短命令", async () => {
  const h = harness(); await h.run("openConsole"); const pending = h.run("scanPorts"); h.deactivate(); await pending; assert.equal(h.timers.size, 0); assert.equal(h.spawned[0].child.kills, 1); assert.equal(h.executed[0].child.kills, 1);
});

test("扩展清单限定工作区信任、宿主位置与端口范围", () => {
  const manifest = JSON.parse(readFileSync(join(root, "vscode/package.json"), "utf8")); assert.ok(manifest.activationEvents.includes("onStartupFinished")); assert.equal(manifest.capabilities.untrustedWorkspaces.supported, false); assert.equal(manifest.capabilities.virtualWorkspaces.supported, false); assert.deepEqual(manifest.extensionKind, ["workspace"]); assert.equal(manifest.contributes.configuration.properties["devdeck.port"].maximum, 65535); assert.equal(manifest.contributes.configuration.properties["devdeck.executable"].scope, "machine");
});

test("npm pack 先重建，发布包包含 CLI 和内置 UI", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")); assert.equal(pkg.scripts.prepack, "npx tsup --no-clean")  // matches package.json (drift fixed); assert.ok(pkg.files.includes("dist/cli.js")); assert.ok(pkg.files.includes("dist/web")); assert.ok(pkg.scripts.test.includes("test/audit-release.test.ts"));
});

test("发布流水线必须先测试、先 pack 再 SEA，且附带运行时许可证", () => {
  const workflow = readFileSync(join(root, ".github/workflows/release.yml"), "utf8"); assert.ok(workflow.indexOf("npm test") < workflow.indexOf("npm run build:exe")); assert.ok(workflow.indexOf("npm pack") < workflow.indexOf("npm run build:exe")); assert.match(workflow, /fail_on_unmatched_files: true/); assert.match(workflow, /dist\/NODE-LICENSE.txt/); assert.match(workflow, /npm run typecheck/);
});

test("SEA 使用本地 postject、临时产物、平台检查与版本冒烟验证", () => {
  const script = readFileSync(join(root, "scripts/build-exe.js"), "utf8"); assert.doesNotMatch(script, /execSync|npx postject/); assert.match(script, /require.resolve\("postject\/dist\/cli.js"\)/); assert.match(script, /process.platform !== "win32"/); assert.match(script, /renameSync\(stagedExe, exe\)/); assert.match(script, /execFileSync\(stagedExe, \["version"\]/); assert.match(script, /finally/);
});
