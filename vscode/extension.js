const vscode = require("vscode");
const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

let output;
let consoleProcess = null;
let startupTimer = null;
let stopping = false;
const commands = new Set();

function settings() {
  return vscode.workspace.getConfiguration("devdeck");
}

function assertTrusted() {
  if (vscode.workspace.isTrusted === false) throw new Error("请先信任工作区，再运行 DevDeck 命令。");
}

function localCli() {
  for (const folder of vscode.workspace.workspaceFolders || []) {
    try {
      const root = folder.uri.fsPath;
      const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
      const candidate = path.join(root, "dist", "cli.js");
      if (manifest.name === "devdeck-cli" && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // 非 DevDeck 工作区或尚未构建，继续检查其他根目录。
    }
  }
  return null;
}

function invocation(args) {
  assertTrusted();
  const configured = String(settings().get("executable") || "devdeck").trim() || "devdeck";
  const env = { ...process.env, NO_COLOR: "1" };
  const node = (script) => ({ cmd: process.execPath, args: [script, ...args], env: { ...env, ELECTRON_RUN_AS_NODE: "1" }, shell: false });
  const local = configured === "devdeck" ? localCli() : null;
  if (local) return node(local);
  if (/\.(?:c?js|mjs)$/i.test(configured)) return node(configured);
  let executable = configured;
  if (process.platform === "win32") {
    if (!path.isAbsolute(executable) && !/[\\/]/.test(executable)) {
      const dirs = String(process.env.PATH || process.env.Path || "").split(path.delimiter).filter(Boolean);
      const names = /\.[^.]+$/.test(executable) ? [executable] : [executable + ".exe", executable + ".cmd", executable + ".bat"];
      executable = dirs.flatMap((dir) => names.map((name) => path.join(dir.replace(/^"|"$/g, ""), name)))
        .find((file) => { try { return fs.statSync(file).isFile(); } catch { return false; } }) || configured;
    }
    if (/\.(?:cmd|bat)$/i.test(executable)) {
      const script = path.join(path.dirname(executable), "node_modules", "devdeck-cli", "dist", "cli.js");
      if (fs.existsSync(script)) return node(script);
      throw new Error("此批处理入口无法直接运行。请将 devdeck.executable 设置为 devdeck.exe 或 dist/cli.js 的完整路径。");
    }
  }
  return { cmd: executable, args, env, shell: false };
}

function exec(args, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const inv = invocation(args);
    // scan 要枚举全机进程，慢机器上 PowerShell 可能超过 30s，超时文案也会误导人。
    const effectiveTimeout = args[0] === "scan" ? 60000 : timeout;
    const child = execFile(inv.cmd, inv.args, { windowsHide: true, timeout: effectiveTimeout, maxBuffer: 8 * 1024 * 1024, shell: false, env: inv.env }, (err, stdout, stderr) => {
      commands.delete(child);
      if (err) {
        const reason = err.killed ? "命令执行超时或已取消" : err.code === "ENOENT" ? "找不到 DevDeck，请安装 devdeck-cli 或配置 devdeck.executable" : err.message;
        reject(new Error(reason + (String(stderr || "").trim() ? "\n" + String(stderr).trim() : "")));
        return;
      }
      resolve({ stdout, stderr });
    });
    commands.add(child);
  });
}

function showError(err) {
  const message = err instanceof Error ? err.message : String(err);
  output.appendLine(message);
  void vscode.window.showErrorMessage("DevDeck: " + message);
}

function clearStartupTimer() {
  if (startupTimer) clearTimeout(startupTimer);
  startupTimer = null;
}

async function openConsole() {
  try {
    assertTrusted();
    const port = settings().get("port") ?? 7676;
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("控制台端口必须是 1-65535 的整数");
    if (consoleProcess) {
      void vscode.window.showInformationMessage(stopping ? "DevDeck 控制台正在退出" : "DevDeck 控制台已在运行");
      return;
    }
    const inv = invocation(["ui", "-p", String(port), "--no-open"]);
    output.show(true);
    output.appendLine("启动: " + inv.cmd + " " + inv.args.join(" "));
    const child = spawn(inv.cmd, inv.args, { windowsHide: true, shell: false, env: inv.env, stdio: ["ignore", "pipe", "pipe"] });
    consoleProcess = child;
    stopping = false;
    let opened = false;
    let pending = "";
    const release = () => {
      if (consoleProcess !== child) return;
      clearStartupTimer();
      consoleProcess = null;
      stopping = false;
    };
    const open = async (url) => {
      if (opened || consoleProcess !== child || stopping) return;
      opened = true;
      clearStartupTimer();
      try {
        const external = await vscode.env.asExternalUri(vscode.Uri.parse(url));
        if (consoleProcess !== child || stopping) return;
        if (!(await vscode.env.openExternal(external))) throw new Error("浏览器未能打开控制台，可从输出面板复制地址");
      } catch (err) { showError(err); }
    };
    child.stdout.on("data", (chunk) => {
      const text = String(chunk);
      output.append(text);
      pending += text;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop().slice(-8192);
      for (const line of lines) {
        const plain = line.replace(/\x1b\[[0-9;]*m/g, "");
        const match = plain.match(/http:\/\/127\.0\.0\.1:(\d{1,5})(?=\s|\/|$)/);
        if (match && Number(match[1]) > 0 && Number(match[1]) <= 65535) void open(match[0]);
      }
    });
    child.stderr.on("data", (chunk) => output.append(String(chunk)));
    child.on("error", (err) => {
      release();
      showError(new Error("DevDeck 启动失败: " + err.message + "。请安装 devdeck-cli，或配置 devdeck.executable。"));
    });
    child.on("close", (code, signal) => {
      const expected = stopping;
      release();
      output.appendLine("DevDeck 已退出，code=" + code + (signal ? "，signal=" + signal : ""));
      if (!expected && code !== 0) showError(new Error("DevDeck 异常退出，请查看输出面板（code=" + code + "）"));
    });
    startupTimer = setTimeout(() => {
      if (consoleProcess !== child || opened) return;
      showError(new Error("DevDeck 启动超时，未收到控制台地址"));
      stopConsole();
    }, 30000);
  } catch (err) { showError(err); }
}

function stopConsole() {
  if (!consoleProcess) {
    void vscode.window.showInformationMessage("DevDeck 控制台未在运行");
    return;
  }
  if (stopping) return;
  try {
    if (!consoleProcess.kill()) throw new Error("未能发送终止信号，请查看进程状态后重试");
    stopping = true;
    clearStartupTimer();
    output.appendLine("已发送终止信号，等待 DevDeck 退出");
  } catch (err) { showError(err); }
}

async function scanPorts() {
  try {
    const { stdout } = await exec(["scan", "--all", "--json"]);
    const list = JSON.parse(stdout);
    if (!Array.isArray(list)) throw new Error("DevDeck 返回了无效的端口列表");
    if (list.length === 0) {
      void vscode.window.showInformationMessage("没有发现监听端口");
      return;
    }
    if (list.some((entry) => !entry || !Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65535 || !Number.isInteger(entry.pid) || entry.pid < 0)) throw new Error("DevDeck 端口记录格式无效");
    const items = list.map((entry) => ({ label: entry.port + " " + String(entry.protocol || "tcp").toUpperCase(), description: entry.process + " · PID " + entry.pid, detail: entry.label || "", entry }));
    const picked = await vscode.window.showQuickPick(items, { placeHolder: "选择端口查看详情或终止", matchOnDescription: true, matchOnDetail: true });
    if (!picked) return;
    const action = await vscode.window.showQuickPick([{ label: "查看详情", value: "detail" }, { label: "终止进程", value: "kill" }, { label: "复制端口号", value: "copy" }], { placeHolder: picked.entry.port + " " + picked.entry.process });
    if (!action) return;
    if (action.value === "copy") {
      await vscode.env.clipboard.writeText(String(picked.entry.port));
      void vscode.window.showInformationMessage("已复制端口 " + picked.entry.port);
      return;
    }
    if (action.value === "kill") {
      if (picked.entry.pid <= 0) throw new Error("此端口没有可终止的进程 PID");
      const confirm = await vscode.window.showWarningMessage("终止 " + picked.entry.process + "（PID " + picked.entry.pid + "）？", { modal: true }, "终止");
      if (confirm !== "终止") return;
      await exec(["kill", String(picked.entry.pid)]);
      void vscode.window.showInformationMessage("已终止 PID " + picked.entry.pid);
      return;
    }
    output.show(true);
    output.appendLine(JSON.stringify(picked.entry, null, 2));
  } catch (err) { showError(err); }
}

async function killPort() {
  try {
    assertTrusted();
    const value = await vscode.window.showInputBox({ prompt: "要终止的端口号", placeHolder: "例如 8080", validateInput: (v) => /^\d+$/.test(v) && Number(v) > 0 && Number(v) < 65536 ? undefined : "请输入 1-65535" });
    if (!value) return;
    // 先扫一次进程，确认框里显示占用进程名，避免盲杀。
    let processLabel = "";
    try {
      const { stdout } = await exec(["scan", "--all", "--json"]);
      const list = JSON.parse(stdout);
      if (Array.isArray(list)) {
        const hit = list.find((entry) => Number(entry.port) === Number(value));
        if (hit && hit.process) processLabel = hit.process + "（PID " + hit.pid + "）";
      }
    } catch { /* 扫描失败不阻塞确认 */ }
    const confirm = await vscode.window.showWarningMessage("终止端口 " + value + " 上的进程？" + (processLabel ? "：" + processLabel : ""), { modal: true }, "终止");
    if (confirm !== "终止") return;
    const { stdout } = await exec(["kill-port", value]);
    void vscode.window.showInformationMessage(stdout.trim() || "已终止端口 " + value);
  } catch (err) { showError(err); }
}

function activate(context) {
  output = vscode.window.createOutputChannel("DevDeck");
  context.subscriptions.push(output);
  context.subscriptions.push(vscode.commands.registerCommand("devdeck.openConsole", openConsole), vscode.commands.registerCommand("devdeck.stopConsole", stopConsole), vscode.commands.registerCommand("devdeck.scanPorts", scanPorts), vscode.commands.registerCommand("devdeck.killPort", killPort));
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.text = "$(plug) DevDeck";
  status.tooltip = "打开 DevDeck 端口控制台";
  status.command = "devdeck.openConsole";
  status.show();
  context.subscriptions.push(status);
}

function deactivate() {
  clearStartupTimer();
  if (consoleProcess) stopConsole();
  for (const child of commands) { try { child.kill(); } catch { /* 进程可能已退出。 */ } }
  commands.clear();
}

module.exports = { activate, deactivate };
