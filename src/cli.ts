import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { startServer } from "./core/server.js";
import {
  killPort,
  listAllListening,
  listDevPorts,
  isProtectedPid,
  type PortEntry,
} from "./core/ports.js";
import { toCsv, toMarkdown, toHtml, toExcelXml } from "./core/serialize.js";
import { dispWidth, pad, terminalText } from "./core/text.js";

const exec = promisify(execFile);
const HERE = (() => {
  try {
    return dirname(fileURLToPath(import.meta.url));
  } catch {
    return process.cwd();
  }
})();

interface Flags {
  port?: number;
  interval?: number;
  format?: string;
  out?: string;
  noOpen: boolean;
  all: boolean;
  json: boolean;
  tree: boolean;
  unknown: string[];
  positionals: string[];
  provided: string[];
}

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m",
} as const;
type ColorName = keyof typeof ANSI;

// NO_COLOR 规范：变量存在即禁用（哪怕值为空串）。
let USE_COLOR = !("NO_COLOR" in process.env);

function color(text: string, c: ColorName): string {
  return USE_COLOR ? ANSI[c] + text + ANSI.reset : text;
}

const FALLBACK_VERSION = "0.8.0";
// devdeck free 单次最多返回的端口数（帮助文本同步说明，避免"为什么只给 20 个"的困惑）。
const FREE_PORT_LIMIT = 20;

// 构建期由 esbuild define 注入；SEA 单文件里没有 package.json，靠它拿到真实版本
declare const __DEVDECK_VERSION__: string | undefined;

function getVersion(): string {
  if (typeof __DEVDECK_VERSION__ === "string" && __DEVDECK_VERSION__) return __DEVDECK_VERSION__;
  const paths = [join(HERE, "../package.json"), join(HERE, "../../package.json")];
  for (const p of paths) {
    try {
      const pkg = JSON.parse(readFileSync(p, "utf-8")) as { version?: string };
      if (pkg.version) return pkg.version;
    } catch {
      continue;
    }
  }
  return FALLBACK_VERSION;
}

class UsageError extends Error {
  override name = "UsageError";
}

function parseDecimal(value: string, label: string, max: number): number {
  if (!/^\d+$/.test(value)) throw new UsageError(`无效${label}: ${value}`);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0 || n > max) throw new UsageError(`无效${label}: ${value}`);
  return n;
}

function positionalNumbers(args: string[], count: number, usage: string): number[] {
  if (args.length !== count || args.some((value) => !/^\d+$/.test(value))) throw new UsageError(`用法: ${usage}`);
  return args.map((value) => Number(value));
}

function validateCommand(command: string, flags: Flags): void {
  if (flags.unknown.length > 0) throw new UsageError(`未知选项: ${flags.unknown.join(" ")}`);
  const common = ["--no-color"];
  const allowedByCommand: Record<string, string[]> = {
    ui: [...common, "--port", "-p", "--no-open"],
    start: [...common, "--port", "-p", "--no-open"],
    scan: [...common, "--all", "-a", "--json"],
    list: [...common, "--all", "-a", "--json"],
    watch: [...common, "--all", "-a", "--interval", "-i"],
    find: [...common, "--all", "-a"],
    export: [...common, "--all", "-a", "--format", "-f", "--out", "-o"],
    free: common,
    check: common,
    "kill-port": common,
    kill: [...common, "--tree"],
    help: common,
    "--help": common,
    "-h": common,
    version: common,
    "--version": common,
    "-v": common,
  };
  const allowed = allowedByCommand[command];
  if (!allowed) throw new UsageError(`未知命令: ${command}`);
  const disallowed = flags.provided.filter((arg) => !allowed.includes(arg));
  if (disallowed.length > 0) throw new UsageError(`选项 ${disallowed.join(" ")} 不能用于 ${command}`);
  const expected = command === "find" ? "1" : command === "free" ? "2" : command === "check" ? "1" : command === "kill-port" || command === "kill" ? "至少 1" : "0";
  const min = command === "kill-port" || command === "kill" ? 1 : Number(expected);
  if (flags.positionals.length < min || (min === Number(expected) && flags.positionals.length !== Number(expected))) {
    const usage = command === "find" ? "devdeck find <端口|进程名|服务名>" : command === "free" ? "devdeck free <起> <止>" : command === "check" ? "devdeck check <端口>" : command === "kill-port" ? "devdeck kill-port <端口> [端口...]" : command === "kill" ? "devdeck kill <pid> [pid...]" : `devdeck ${command}`;
    throw new UsageError(`用法: ${usage}`);
  }
}

function parseFlags(args: string[]): Flags {
  const flags: Flags = { noOpen: false, all: false, json: false, tree: false, unknown: [], positionals: [], provided: [] };
  function fail(message: string): never { throw new UsageError(message); }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--port" || arg === "-p") {
      const raw = args[i + 1];
      if (!raw || raw.startsWith("-")) fail(`选项 ${arg} 需要端口参数`);
      const value = Number(raw);
      if (!/^\d+$/.test(raw) || !Number.isInteger(value) || value <= 0 || value > 65535) fail(`无效端口: ${raw}`);
      flags.port = value;
      flags.provided.push(arg);
      i++;
    } else if (arg === "--interval" || arg === "-i") {
      const raw = args[i + 1];
      if (!raw || raw.startsWith("-")) fail(`选项 ${arg} 需要秒数参数`);
      const value = Number(raw);
      if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw) || !Number.isFinite(value) || value < 0.5 || value > 60) fail(`无效刷新间隔: ${raw}（范围 0.5-60 秒）`);
      flags.interval = value;
      flags.provided.push(arg);
      i++;
    } else if (arg === "--format" || arg === "-f") {
      const value = args[i + 1];
      if (!value || value.startsWith("-")) fail(`选项 ${arg} 需要格式参数`);
      if (!["csv", "json", "md", "html", "xls"].includes(value)) fail(`不支持的导出格式: ${value}`);
      flags.format = value;
      flags.provided.push(arg);
      i++;
    } else if (arg === "--out" || arg === "-o") {
      const value = args[i + 1];
      if (!value || value.startsWith("-")) fail(`选项 ${arg} 需要路径参数`);
      flags.out = value;
      flags.provided.push(arg);
      i++;
    } else if (arg === "--no-open") {
      flags.noOpen = true;
      flags.provided.push(arg);
    } else if (arg === "--all" || arg === "-a") {
      flags.all = true;
      flags.provided.push(arg);
    } else if (arg === "--json") {
      flags.json = true;
      flags.provided.push(arg);
    } else if (arg === "--tree") {
      flags.tree = true;
      flags.provided.push(arg);
    } else if (arg === "--no-color") {
      USE_COLOR = false;
      flags.provided.push(arg);
    } else if (arg && arg.startsWith("-")) {
      flags.unknown.push(arg);
    } else if (arg) {
      flags.positionals.push(arg);
    }
  }
  return flags;
}

const HELP = `DevDeck v${getVersion()} — 开发端口监管控制台

用法:
  devdeck                启动 Web 控制台（默认 http://127.0.0.1:7676）
  devdeck ui [选项]       启动 Web 控制台
                         --port, -p <端口>     指定控制台端口（默认 7676）
                         --no-open             不自动打开浏览器
  devdeck scan [选项]     终端列出监听端口
                         --all, -a             显示全部端口（默认仅常用开发端口）
                         --json                以 JSON 输出
  devdeck watch [选项]    终端实时监控刷新
                         --interval, -i <秒>   刷新间隔（默认 3 秒）
                         --all, -a             监控全部端口
  devdeck find <查询>     按端口/进程名/服务查找占用
                         --all, -a             在全部端口中查找
  devdeck export [选项]   导出端口列表到文件
                         --format, -f <csv|json|md|html|xls>  导出格式（默认 csv）
                         --out, -o <路径>         输出文件（默认 devdeck-ports-<时间>.<格式>）
                         --all, -a                导出全部端口
  devdeck free <起> <止>  查找范围内可用端口（最多返回 20 个）
  devdeck check <端口>    检查端口占用（退出码 0=空闲 / 1=占用）
  devdeck kill <pid>...  终止指定进程（可一次多个）
                         --tree  终止进程树
  devdeck kill-port <端口>...  按端口终止占用进程
  devdeck help           显示本帮助
  devdeck version        显示版本号

通用选项:
  --no-color             禁用彩色输出（或设置 NO_COLOR 环境变量）

快捷键（Web 控制台）:
  /  聚焦搜索框    r  立即刷新    Esc  关闭弹窗`;

function renderTable(entries: PortEntry[], title: string, newPorts?: Set<number> | null): void {
  if (title) console.log(color(title, "bold"));
  if (entries.length === 0) {
    console.log(color("  （无监听端口）", "dim"));
    return;
  }
  const catName: Record<string, string> = { dev: "开发", db: "数据库", cache: "缓存", other: "其他" };
  const catColor: Record<string, ColorName> = {
    dev: "blue",
    db: "magenta",
    cache: "yellow",
    other: "gray",
  };
  const head = ["端口", "分类", "服务", "进程", "PID", "内存"];
  const body = entries.map((e) => [
    String(e.port),
    catName[e.category] ?? e.category,
    terminalText(e.label),
    terminalText(e.process),
    String(e.pid),
    e.mem != null ? `${Math.round(e.mem / 1024)} MB` : "—",
  ]);
  const widths = head.map((h, i) =>
    Math.max(dispWidth(h), ...body.map((r) => dispWidth(r[i] ?? "")), i === 0 ? 6 : 0),
  );
  console.log(head.map((h, i) => pad(h, widths[i] ?? 0)).join("  "));
  console.log(widths.map((w) => "─".repeat(w)).join("  "));
  body.forEach((r, idx) => {
    const e = entries[idx];
    const isNew = e && newPorts ? newPorts.has(e.port) : false;
    const cells = r.map((cell, i) => {
      const p = pad(cell, widths[i] ?? 0);
      if (i === 0) return color(p, isNew ? "green" : "cyan");
      if (i === 1 && e) return color(p, catColor[e.category] ?? "gray");
      if (i === 3) return color(p, "dim");
      if (i === 4) return color(p, "gray");
      return p;
    });
    console.log(cells.join("  ") + (isNew ? "  " + color("NEW", "green") : ""));
  });
}

function summarize(entries: PortEntry[], all: boolean): string {
  const c = { dev: 0, db: 0, cache: 0, other: 0 };
  for (const e of entries) c[e.category] += 1;
  const range = all ? "全部端口" : "常用开发端口（--all 查看全部）";
  return color(
    `共 ${entries.length} 个监听端口  开发 ${c.dev}  数据库 ${c.db}  缓存 ${c.cache}  其他 ${c.other}  · ${range}`,
    "green",
  );
}

// CLI 内存版 firstSeen：多次 scan/watch 之间保留端口首次出现时间，--json 输出与服务端对齐。
const firstSeenMap = new Map<number, number>();
function stampFirstSeen(entries: PortEntry[]): PortEntry[] {
  const now = Date.now();
  for (const e of entries) {
    if (!firstSeenMap.has(e.port)) firstSeenMap.set(e.port, now);
  }
  return entries.map((e) => ({ ...e, firstSeen: firstSeenMap.get(e.port) ?? 0 }));
}

async function cmdScan(flags: Flags): Promise<void> {
  const entries = flags.all ? await listAllListening() : await listDevPorts();
  if (flags.json) {
    // --json 输出与服务端 /api/ports 结构对齐：补 firstSeen（CLI 内存记录首次见到时间）。
    console.log(JSON.stringify(stampFirstSeen(entries), null, 2));
    return;
  }
  renderTable(entries, "⬢ DevDeck 端口扫描");
  console.log("");
  console.log(summarize(entries, flags.all));
}

async function cmdWatch(flags: Flags): Promise<void> {
  const interval = flags.interval ?? 3;
  let prev: Set<number> | null = null;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const entries = flags.all ? await listAllListening() : await listDevPorts();
      const current = new Set(entries.map((e) => e.port));
      if (process.stdout.isTTY) process.stdout.write("\x1b[2J\x1b[H");
      const now = new Date().toLocaleTimeString("zh-CN", { hour12: false });
      const previous = prev;
      const added = previous ? new Set([...current].filter((port) => !previous.has(port))) : null;
      renderTable(entries, `⬢ DevDeck 实时监控  ${now}  · 每 ${interval}s 刷新  · Ctrl+C 退出`, added);
      prev = current;
      console.log("");
      console.log(summarize(entries, flags.all));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(color("✗", "red") + " 扫描失败：" + message);
    } finally {
      running = false;
    }
  };
  await tick();
  const timer = setInterval(() => {
    void tick();
  }, interval * 1000);
  process.on("SIGINT", () => {
    clearInterval(timer);
    process.stdout.write("\n已停止监控\n");
    process.exit(0);
  });
}

async function cmdFind(query: string, flags: Flags): Promise<void> {
  if (!query) {
    console.error("用法: devdeck find <端口|进程名|服务名>");
    process.exitCode = 1;
    return;
  }
  const entries = flags.all ? await listAllListening() : await listDevPorts();
  const kw = query.toLowerCase();
  // 端口号查询时精确端口优先，避免「find 80」被 8080/8081 等子串命中排在前面。
  const exact = entries.filter((e) => String(e.port) === query.trim());
  const matched = entries
    .filter(
      (e) =>
        String(e.port).includes(kw) ||
        e.process.toLowerCase().includes(kw) ||
        e.label.toLowerCase().includes(kw),
    )
    .sort((a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol) || (a.address ?? "").localeCompare(b.address ?? "") || a.pid - b.pid);
  const rows = [...exact, ...matched.filter((e) => !exact.includes(e))];
  if (rows.length === 0) {
    console.log(color(`未找到匹配「${query}」的监听端口`, "yellow"));
    if (!flags.all) console.log(color("提示: 加 --all 可在全部端口中查找", "dim"));
    return;
  }
  renderTable(rows, `匹配「${query}」的端口`);
}

async function cmdExport(flags: Flags): Promise<void> {
  const entries = flags.all ? await listAllListening() : await listDevPorts();
  const format = flags.format ?? "csv";
  let content: string;
  if (format === "json") {
    content = JSON.stringify(entries, null, 2);
  } else if (format === "md") {
    content = toMarkdown(entries, { scope: flags.all ? "all" : "dev" });
  } else if (format === "html") {
    content = toHtml(entries, { scope: flags.all ? "all" : "dev" });
  } else if (format === "xls") {
    content = toExcelXml(entries);
  } else {
    content = toCsv(entries);
  }
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const out = flags.out ?? `devdeck-ports-${stamp}.${format}`;
  const resolvedOut = resolve(process.cwd(), out);
  try {
    mkdirSync(dirname(resolvedOut), { recursive: true });
    writeFileSync(resolvedOut, content, { encoding: "utf-8", flag: "w" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(color("✗", "red") + ` 导出失败：${message}（请检查路径是否已存在同名目录）`);
    process.exitCode = 1;
    return;
  }
  console.log(color("✓", "green") + ` 已导出 ${entries.length} 条端口记录 → ${out}`);
}

async function cmdFree(start: number, end: number): Promise<void> {
  if (!Number.isInteger(start) || !Number.isInteger(end) || end < start || start < 1 || end > 65535) {
    console.error("用法: devdeck free <起> <止>   （示例: devdeck free 8000 8100）");
    process.exitCode = 2;
    return;
  }
  const entries = await listAllListening();
  const used = new Set(entries.map((e) => e.port));
  const free: number[] = [];
  for (let p = start; p <= end && free.length < FREE_PORT_LIMIT; p++) {
    if (!used.has(p)) free.push(p);
  }
  if (free.length === 0) {
    console.log(color(`范围 ${start}-${end} 内无空闲端口`, "yellow"));
  } else {
    console.log(color(`范围 ${start}-${end} 内空闲端口（前 ${free.length} 个，上限 ${FREE_PORT_LIMIT} 个）：`, "green"));
    console.log(free.join(", "));
  }
}

async function cmdCheck(query: string): Promise<void> {
  const port = Number(query);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    console.error("用法: devdeck check <端口>");
    process.exitCode = 2;
    return;
  }
  const entries = await listAllListening();
  const hits = entries.filter((e) => e.port === port);
  if (hits.length > 0) {
    for (const hit of hits) {
      console.log(
        color(`端口 ${port} 被占用`, "yellow") +
          `：${hit.process}（PID ${hit.pid}，${hit.protocol.toUpperCase()} ${hit.address ?? ""}）`,
      );
    }
    process.exitCode = 1;
  } else {
    console.log(color(`端口 ${port} 空闲`, "green"));
  }
}

async function cmdKillByPort(ports: string[]): Promise<void> {
  if (ports.length === 0 || ports.some((raw) => !/^\d+$/.test(raw))) {
    console.error("用法: devdeck kill-port <端口> [端口...]");
    process.exitCode = 2;
    return;
  }
  ports.forEach((raw) => parseDecimal(raw, "端口", 65535));
  const entries = await listAllListening();
  let failed = 0;
  const terminated = new Set<number>();
  for (const raw of [...new Set(ports.map(Number).map(String))]) {
    const port = Number(raw);
    const hits = entries.filter((e) => e.port === port);
    if (hits.length === 0) {
      failed++;
      console.error(color("✗", "red") + ` 端口 ${port} 当前未被监听`);
      continue;
    }
    const pids = [...new Set(hits.map((e) => e.pid).filter((pid) => pid > 0))];
    if (pids.length === 0) {
      failed++;
      console.error(color("✗", "red") + ` 端口 ${port} 没有可终止的进程信息`);
      continue;
    }
    for (const pid of pids) {
      if (terminated.has(pid)) continue;
      const processName = hits.find((e) => e.pid === pid)?.process ?? "unknown";
      // 与 Web 端一致：系统关键进程与 devdeck 自身拒绝终止。
      if (isProtectedPid(pid, processName)) {
        failed++;
        console.error(color("✗", "red") + ` PID ${pid}（${processName}）是系统关键进程，拒绝终止`);
        continue;
      }
      try {
        await killPort(pid);
        terminated.add(pid);
        console.log(color("✓", "green") + ` 端口 ${port}（${processName}，PID ${pid}）已终止`);
      } catch (err) {
        failed++;
        const message = err instanceof Error ? err.message : String(err);
        console.error(color("✗", "red") + " " + message);
      }
    }
  }
  if (failed > 0) process.exitCode = 1;
}

async function cmdKill(pids: string[], tree = false): Promise<void> {
  if (pids.length === 0 || pids.some((raw) => !/^\d+$/.test(raw))) {
    console.error("用法: devdeck kill <pid> [pid...]");
    process.exitCode = 2;
    return;
  }
  pids.forEach((raw) => parseDecimal(raw, "PID", 2147483647));
  // 拉一次扫描结果用于进程名判定：受保护进程黑名单需要进程名才能识别。
  const entries = await listAllListening();
  const nameByPid = new Map(entries.map((e) => [e.pid, e.process] as const));
  let failed = 0;
  for (const raw of [...new Set(pids.map(Number).map(String))]) {
    const pid = Number(raw);
    if (isProtectedPid(pid, nameByPid.get(pid) ?? "")) {
      failed++;
      console.error(color("✗", "red") + ` PID ${pid}（${nameByPid.get(pid) ?? "unknown"}）是系统关键进程，拒绝终止`);
      continue;
    }
    try {
      await killPort(pid, tree);
      console.log(color("✓", "green") + ` 已终止进程 ${pid}`);
    } catch (err) {
      failed++;
      const message = err instanceof Error ? err.message : String(err);
      console.error(color("✗", "red") + ` ${message}`);
    }
  }
  if (failed > 0) process.exitCode = 1;
}


async function openBrowser(url: string): Promise<void> {
  try {
    if (process.platform === "win32") {
      // URL 用引号包裹：路径含空格或特殊字符时 cmd start 会解析错位。
      await exec("cmd", ["/c", "start", "", `"${url}"`], { windowsHide: true });
    } else if (process.platform === "darwin") {
      await exec("open", [url]);
    } else {
      await exec("xdg-open", [url]);
    }
  } catch {
    console.log(`无法自动打开浏览器，请手动访问: ${url}`);
  }
}

async function cmdUi(flags: Flags): Promise<void> {
  const running = await startServer(flags.port ?? 7676);
  const url = `http://127.0.0.1:${running.port}`;
  console.log("");
  console.log(color("  ⬢ DevDeck 端口监管控制台 已启动", "bold"));
  console.log(`  ➜ 地址: ${color(url, "cyan")}`);
  console.log("  ➜ 按 Ctrl+C 停止服务");
  console.log("");
  if (!flags.noOpen) {
    await openBrowser(url);
  }
  const shutdown = () => {
    console.log("\n正在停止 DevDeck…");
    running.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function main(): Promise<void> {
  const [rawCmd, ...rest] = process.argv.slice(2);
  const cmd = rawCmd ?? "ui";
  const flags = parseFlags(rest);
  const canonical = cmd === "start" ? "start" : cmd === "list" ? "list" : cmd;
  validateCommand(canonical, flags);
  switch (cmd) {
    case "ui":
    case "start":
      await cmdUi(flags);
      break;
    case "scan":
    case "list":
      await cmdScan(flags);
      break;
    case "watch":
      await cmdWatch(flags);
      break;
    case "find": {
      if (flags.positionals.length > 1) throw new UsageError("用法: devdeck find <端口|进程名|服务名>");
      await cmdFind(flags.positionals[0]!, flags);
      break;
    }
    case "export":
      await cmdExport(flags);
      break;
    case "free": {
      const [a, b] = positionalNumbers(flags.positionals, 2, "devdeck free <起> <止>");
      await cmdFree(a!, b!);
      break;
    }
    case "check":
      await cmdCheck(String(parseDecimal(flags.positionals[0]!, "端口", 65535)));
      break;
    case "kill-port":
      await cmdKillByPort(flags.positionals);
      break;
    case "kill":
      await cmdKill(flags.positionals, flags.tree);
      break;
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      break;
    case "version":
    case "--version":
    case "-v":
      console.log(`DevDeck v${getVersion()}`);
      break;
    default:
      throw new UsageError(`未知命令: ${cmd}`);
  }
}

process.on("uncaughtException", (err) => {
  console.error("未捕获异常:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  console.error("未处理的 Promise rejection:", reason);
  process.exit(1);
});

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof UsageError) {
    console.error(message);
    process.exitCode = 2;
  } else {
    console.error(`执行出错: ${message}`);
    process.exitCode = 1;
  }
});