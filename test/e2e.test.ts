import { test as nodeTest, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const CLI = join(ROOT, "dist", "cli.js");
const VERSION = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8")) as { version: string }).version;
const tmpHome = mkdtempSync(join(tmpdir(), "devdeck-e2e-"));
const childEnv = { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome, TMP: tmpHome, TEMP: tmpHome, TMPDIR: tmpHome, NO_COLOR: "1" };
const test = (name: string, fn: () => void | Promise<void>) => nodeTest(name, { timeout: 60000 }, fn);

let child: ChildProcess | null = null;
let childClosed: Promise<void> | null = null;
let childError: Error | null = null;
let childOutput = "";
let base = "";
let port = 0;
let token = "";

async function unusedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  return address.port;
}

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(base + path, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(30000),
  });
}

function authHeaders(extra?: RequestInit["headers"]): Headers {
  const headers = new Headers(extra);
  headers.set("X-DevDeck-Token", token);
  return headers;
}

function api(path: string, init: RequestInit = {}): Promise<Response> {
  return request(path, { ...init, headers: authHeaders(init.headers) });
}

async function jsonApi<T>(path: string, init: RequestInit = {}, status = 200): Promise<T> {
  const response = await api(path, init);
  assert.equal(response.status, status, `${init.method ?? "GET"} ${path}`);
  assert.match(response.headers.get("content-type") ?? "", /application\/json/);
  return await response.json() as T;
}

async function runCli(args: string[], timeout = 30000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const proc = spawn(process.execPath, [CLI, ...args], {
    cwd: tmpHome,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  proc.stdout.setEncoding("utf-8");
  proc.stderr.setEncoding("utf-8");
  proc.stdout.on("data", (text: string) => { stdout += text; });
  proc.stderr.on("data", (text: string) => { stderr += text; });
  return new Promise((resolve, reject) => {
    let timedOut = false;
    let spawnError: Error | null = null;
    const timer = setTimeout(() => { timedOut = true; proc.kill("SIGKILL"); }, timeout);
    proc.once("error", (err) => { spawnError = err; });
    proc.once("close", (code, signal) => {
      clearTimeout(timer);
      if (spawnError) return reject(spawnError);
      if (timedOut || signal) return reject(new Error(`CLI ${args.join(" ")} 未正常退出 (${signal ?? "超时"})\n${stderr}`));
      resolve({ code, stdout, stderr });
    });
  });
}

function waitForAddress(proc: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`控制台启动超时\n${childOutput}`)), 20000);
    const onData = () => {
      const match = childOutput.match(/http:\/\/127\.0\.0\.1:(\d{1,5})(?=\s)/);
      if (match) finish(null, match[0]);
    };
    const onError = (err: Error) => finish(err);
    const onExit = (code: number | null) => finish(new Error(`控制台提前退出 (${code})\n${childOutput}`));
    function finish(err: Error | null, address?: string) {
      clearTimeout(timer);
      proc.stdout?.off("data", onData);
      proc.off("error", onError);
      proc.off("exit", onExit);
      if (err) reject(err);
      else resolve(address!);
    }
    proc.stdout?.on("data", onData);
    proc.once("error", onError);
    proc.once("exit", onExit);
    onData();
  });
}

async function sseFrames(interval: number, dataCount: number, timeout: number): Promise<string[]> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
  const frames: string[] = [];
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await request(`/api/events?token=${encodeURIComponent(token)}&interval=${interval}&scope=all`, { signal: controller.signal });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
    assert.ok(response.body);
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false, "SSE 在预期观察时间内提前关闭");
      buffer += decoder.decode(chunk.value, { stream: true });
      let separator: RegExpExecArray | null;
      while ((separator = /\r?\n\r?\n/.exec(buffer))) {
        frames.push(buffer.slice(0, separator.index));
        buffer = buffer.slice(separator.index + separator[0].length);
      }
      if (dataCount > 0 && frames.filter((frame) => /^data:/m.test(frame)).length >= dataCount) return frames;
    }
  } catch (err) {
    if (!timedOut || dataCount > 0 || !(err instanceof Error && err.name === "AbortError")) throw err;
    assert.ok(reader, "暂停模式也必须成功建立 SSE 连接");
    return frames;
  } finally {
    clearTimeout(timer);
    controller.abort();
    if (reader) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

function artifacts(directory: string, prefix: string): string[] {
  return existsSync(directory) ? readdirSync(directory).filter((name) => name.startsWith(prefix)) : [];
}

async function waitForHealth(attempts = 30): Promise<Response> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const response = await request("/api/health");
      if (response.status === 200) return response;
      lastError = new Error(`health 返回 ${response.status}`);
    } catch (err) {
      lastError = err;
    }
    await delay(100);
  }
  throw lastError instanceof Error ? lastError : new Error("health 检查失败");
}

async function waitForArtifacts(directory: string, prefix: string): Promise<string[]> {
  const deadline = Date.now() + 15000;
  do {
    const files = artifacts(directory, prefix);
    if (files.length) return files;
    await delay(100);
  } while (Date.now() < deadline);
  assert.fail(`等待 ${directory} 中的 ${prefix} 文件超时`);
}

before(async () => {
  assert.ok(existsSync(CLI), "dist/cli.js 不存在，请先 npm run build");
  const requestedPort = await unusedPort();
  child = spawn(process.execPath, [CLI, "ui", "-p", String(requestedPort), "--no-open", "--no-color"], {
    cwd: tmpHome,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  childClosed = new Promise<void>((resolve) => child!.once("close", () => resolve()));
  child.on("error", (err) => { childError = err; });
  const collect = (chunk: Buffer) => { childOutput = (childOutput + chunk.toString()).slice(-65536); };
  child.stdout!.on("data", collect);
  child.stderr!.on("data", collect);
  base = await waitForAddress(child);
  port = Number(new URL(base).port);
  const health = await waitForHealth();
  assert.equal(health.status, 200);
  const page = await request("/");
  assert.equal(page.status, 200);
  const html = await page.text();
  const match = html.match(/name="devdeck-token"\s+content="([^"]+)"/);
  assert.ok(match, "页面应包含 devdeck token");
  token = match[1]!;
  const config = await jsonApi<{ configPath: string }>("/api/config");
  assert.equal(resolve(config.configPath), resolve(tmpHome, ".devdeck.json"), "必须连接到本次测试启动的隔离实例");
  assert.equal(child.exitCode, null, childOutput);
  assert.equal(childError, null);
}, { timeout: 60000 });

after(async () => {
  if (child && childClosed) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        childClosed,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => { child?.kill("SIGKILL"); reject(new Error("测试控制台退出超时，保留临时目录供排查")); }, 10000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  rmSync(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}, { timeout: 15000 });

test("E2E: GET / 返回单文件控制台 HTML 与令牌", async () => {
  const response = await request("/");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/html/);
  assert.match(response.headers.get("content-security-policy") ?? "", /default-src/);
  const html = await response.text();
  assert.ok(html.includes("DevDeck"));
  assert.ok(html.includes("端口监管控制台"));
  assert.match(html, /name="devdeck-token"/);
  assert.doesNotMatch(html, /<script[^>]+src\s*=/i);
});

test("E2E: favicon 204，避免控制台 404", async () => {
  assert.equal((await request("/favicon.ico")).status, 204);
});

test("E2E: API 必须携带启动令牌", async () => {
  assert.equal((await request("/api/config")).status, 401);
  const data = await jsonApi<{ config: { favorites: number[] }; configPath: string }>("/api/config");
  assert.ok(Array.isArray(data.config.favorites));
  assert.equal(resolve(data.configPath), resolve(tmpHome, ".devdeck.json"));
});

test("E2E: 非法 Origin 被拒绝", async () => {
  const response = await api("/api/config", { headers: { Origin: "http://evil.example" } });
  assert.equal(response.status, 403);
});

test("E2E: GET /api/ports 扫描到本次控制台的端口与 PID", async () => {
  const data = await jsonApi<{
    ports: Array<{ port: number; pid: number; process: string; protocol: string; firstSeen: number; category: string }>;
    stats: { total: number };
    meta: { durationMs: number; platform: string };
  }>("/api/ports?scope=all");
  assert.ok(data.ports.some((entry) => entry.port === port && entry.pid === child!.pid), `应包含本次控制台 ${port}/${child!.pid}`);
  assert.equal(data.stats.total, data.ports.length);
  assert.equal(typeof data.meta.durationMs, "number");
  assert.equal(data.meta.platform, process.platform);
  for (const entry of data.ports) {
    assert.equal(typeof entry.port, "number");
    assert.equal(typeof entry.pid, "number");
    assert.equal(typeof entry.process, "string");
    assert.equal(typeof entry.firstSeen, "number");
    assert.ok(["tcp", "udp"].includes(entry.protocol));
    assert.ok(["dev", "db", "cache", "other"].includes(entry.category));
  }
});

test("E2E: GET/PUT /api/config 读写、校验与 Content-Type", async () => {
  const result = await jsonApi<{ ok: boolean; config: { favorites: number[]; interval: number } }>("/api/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ favorites: [8080, 8080], interval: 5 }),
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.config.favorites, [8080]);
  assert.equal(result.config.interval, 5);
  const persisted = JSON.parse(readFileSync(join(tmpHome, ".devdeck.json"), "utf-8"));
  assert.deepEqual(persisted.favorites, [8080]);
  const readBack = await jsonApi<{ config: { interval: number } }>("/api/config");
  assert.equal(readBack.config.interval, 5);

  const bad = await api("/api/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ webhookUrl: "file:///etc/passwd" }),
  });
  assert.equal(bad.status, 400);
  const wrongType = await api("/api/config", {
    method: "PUT",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ favorites: [] }),
  });
  assert.equal(wrongType.status, 415);
  const sameSite = await api("/api/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-site" },
    body: JSON.stringify({}),
  });
  assert.equal(sameSite.status, 403);
});

test("E2E: POST /api/kill 验证鉴权、无效 PID 与本次控制台保护", async () => {
  const invalidBody = JSON.stringify({ pids: [0] });
  const noToken = await request("/api/kill", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: invalidBody,
  });
  assert.equal(noToken.status, 401);
  const plain = await api("/api/kill", {
    method: "POST", headers: { "Content-Type": "text/plain" }, body: invalidBody,
  });
  assert.equal(plain.status, 415);
  for (const body of [invalidBody, "{}"]) {
    const invalid = await jsonApi<{ ok: boolean }>("/api/kill", {
      method: "POST", headers: { "Content-Type": "application/json" }, body,
    }, 400);
    assert.equal(invalid.ok, false);
  }
  assert.ok(child?.pid);
  const protectedResult = await jsonApi<{ ok: boolean; results: Array<{ pid: number; ok: boolean; message: string }> }>("/api/kill", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pids: [child.pid] }),
  }, 207);
  assert.equal(protectedResult.ok, false);
  assert.equal(protectedResult.results[0]?.pid, child.pid);
  assert.equal(protectedResult.results[0]?.ok, false);
  assert.match(protectedResult.results[0]?.message ?? "", /系统关键进程|自身|控制台/);
  assert.equal((await request("/api/health")).status, 200);
});

test("E2E: 未知 API 404", async () => {
  assert.equal((await api("/api/does-not-exist")).status, 404);
});

test("E2E: 导出 CSV/JSON/MD/HTML/XLS 的响应与实际记录", async () => {
  const formats = [
    ["csv", /text\/csv/, /port,protocol,address,process,pid/],
    ["json", /application\/json/, /"ports"/],
    ["md", /text\/markdown/, /# DevDeck 端口报告/],
    ["html", /text\/html/, /<!DOCTYPE html>/],
    ["xls", /application\/vnd\.ms-excel/, /Workbook/],
  ] as const;
  for (const [format, contentType, marker] of formats) {
    const response = await api(`/api/export?format=${format}&scope=all`);
    assert.equal(response.status, 200, format);
    assert.match(response.headers.get("content-type") ?? "", contentType);
    assert.match(response.headers.get("content-disposition") ?? "", new RegExp(`attachment;.*\\.${format}"`));
    const text = await response.text();
    assert.match(text, marker);
    assert.ok(text.includes(String(port)), `${format} 必须包含本次控制台端口`);
    if (format === "json") {
      const data = JSON.parse(text) as { ports: Array<{ port: number; pid: number }> };
      assert.ok(data.ports.some((entry) => entry.port === port && entry.pid === child!.pid));
    }
  }
});

test("E2E: 历史、审计、系统信息、连接统计、扫描统计", async () => {
  const history = await jsonApi<{ events: unknown[] }>("/api/history");
  assert.ok(Array.isArray(history.events));
  const audit = await jsonApi<{ events: Array<{ action: string }> }>("/api/audit");
  assert.ok(audit.events.some((entry) => entry.action === "config"), "配置修改必须记录审计");
  const sys = await jsonApi<{ hostname: string; cpuCount: number; totalMemMB: number; processUptimeSec: number }>("/api/sysinfo");
  assert.equal(typeof sys.hostname, "string");
  assert.ok(sys.cpuCount > 0);
  assert.ok(sys.totalMemMB > 0);
  assert.equal(typeof sys.processUptimeSec, "number");
  const connections = await jsonApi<{ listening: number }>("/api/connections");
  assert.ok(connections.listening > 0);
  const stats = await jsonApi<{ count: number; recent: number[] }>("/api/stats");
  assert.ok(stats.count > 0);
  assert.ok(stats.recent.length > 0);
});

test("E2E: SSE 连续推送完整 JSON data 帧", async () => {
  const frames = await sseFrames(1, 2, 20000);
  const payloads = frames.filter((frame) => /^data:/m.test(frame));
  assert.ok(payloads.length >= 2, "握手 retry 帧不能代替实时数据");
  for (const frame of payloads) {
    const payload = frame.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
    const data = JSON.parse(payload) as { ports: Array<{ port: number; pid: number }>; meta: { scope: string }; stats: { total: number } };
    assert.ok(data.ports.some((entry) => entry.port === port && entry.pid === child!.pid));
    assert.equal(data.meta.scope, "all");
    assert.equal(data.stats.total, data.ports.length);
  }
});

test("E2E: SSE interval=0 发送一次初始推送后不再周期推送", async () => {
  const frames = await sseFrames(0, 0, 1500);
  assert.ok(frames.some((frame) => /^retry:/m.test(frame)));
  // CORE-018: interval=0 也做一次初始推送，但不再周期推送
  const dataFrames = frames.filter((frame) => /^data:/m.test(frame));
  assert.equal(dataFrames.length, 1, "interval=0 应恰好发送一次初始推送");
});

test("E2E: probe 本机、批量与非法 host", async () => {
  const self = await jsonApi<{ ok: boolean; port: number }>(`/api/probe?host=127.0.0.1&port=${port}`);
  assert.equal(self.ok, true);
  assert.equal(self.port, port);
  const freePort = await unusedPort();
  const batch = await jsonApi<{ results: Array<{ port: number; ok: boolean }> }>(`/api/probe?host=127.0.0.1&ports=${port},${freePort}`);
  assert.equal(batch.results.length, 2);
  assert.equal(batch.results.find((entry) => entry.port === port)?.ok, true);
  assert.equal(batch.results.find((entry) => entry.port === freePort)?.ok, false);
  assert.equal((await api("/api/probe?host=bad%20host&ports=1")).status, 400);
});

test("E2E: suggest-port 与 export-history", async () => {
  const occupied = await jsonApi<{ available: boolean; suggestion: number }>(`/api/suggest-port?port=${port}`);
  assert.equal(occupied.available, false);
  assert.notEqual(occupied.suggestion, port);
  const freePort = await unusedPort();
  const suggest = await jsonApi<{ available: boolean; suggestion: number }>(`/api/suggest-port?port=${freePort}`);
  assert.equal(suggest.available, true);
  assert.equal(suggest.suggestion, freePort);
  const start = Math.max(1, freePort - 1);
  const end = Math.min(65535, freePort + 1);
  const range = await jsonApi<{ free: number[] }>(`/api/suggest-port?start=${start}&end=${end}&count=3`);
  assert.ok(range.free.includes(freePort));
  assert.ok(range.free.every((entry) => entry >= start && entry <= end && entry !== port));
  const response = await api("/api/export-history?format=csv");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/csv/);
  assert.ok((await response.text()).includes("time,type,port,protocol,address,pid,process"));
});

test("E2E: 定时快照与报告分别启用并写入有效内容", async () => {
  const snapshots = join(tmpHome, ".devdeck-snapshots");
  const reports = join(tmpHome, ".devdeck-reports");
  try {
    await jsonApi("/api/config", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ snapshotInterval: 1, reportInterval: 0 }),
    });
    const snapshotFiles = await waitForArtifacts(snapshots, "snap-");
    const snapshot = JSON.parse(readFileSync(join(snapshots, snapshotFiles[0]!), "utf-8")) as { entries: Array<{ port: number }> };
    assert.ok(snapshot.entries.some((entry) => entry.port === port));
    assert.equal(artifacts(reports, "health-").length, 0, "关闭的报告定时器不得落盘");
    await jsonApi("/api/config", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ snapshotInterval: 0, reportInterval: 1 }),
    });
    const reportFiles = await waitForArtifacts(reports, "health-");
    const report = JSON.parse(readFileSync(join(reports, reportFiles[0]!), "utf-8")) as { total: number; healthScore: number };
    assert.ok(report.total > 0);
    assert.ok(report.healthScore >= 0 && report.healthScore <= 100);
    const snapshotCount = artifacts(snapshots, "snap-").length;
    await delay(1200);
    assert.equal(artifacts(snapshots, "snap-").length, snapshotCount, "停用快照后不得继续定时生成");
  } finally {
    await jsonApi("/api/config", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ snapshotInterval: 0, reportInterval: 0 }),
    });
  }
});

test("E2E: health 无令牌可用", async () => {
  const response = await request("/api/health");
  assert.equal(response.status, 200);
  const data = await response.json() as { ok: boolean; uptime: number };
  assert.equal(data.ok, true);
  assert.equal(typeof data.uptime, "number");
});

test("E2E: CLI scan/version 使用隔离主目录和包版本", async () => {
  const scan = await runCli(["scan", "--all", "--json", "--no-color"]);
  assert.equal(scan.code, 0, scan.stderr);
  const entries = JSON.parse(scan.stdout) as Array<{ port: number; pid: number }>;
  assert.ok(entries.some((entry) => entry.port === port && entry.pid === child!.pid));
  const version = await runCli(["version"]);
  assert.equal(version.code, 0, version.stderr);
  assert.equal(version.stdout.trim(), `DevDeck v${VERSION}`);
});

test("E2E: CLI export 产物位于测试临时目录", async () => {
  const out = join(tmpHome, "ports.csv");
  const result = await runCli(["export", "--all", "--out", out]);
  assert.equal(result.code, 0, result.stderr);
  const csv = readFileSync(out, "utf-8");
  assert.ok(csv.includes("port,protocol,address,process,pid"));
  assert.ok(csv.includes(String(port)));
});

test("E2E: CLI check/free 使用动态端口", async () => {
  const occupied = await runCli(["check", String(port)]);
  assert.equal(occupied.code, 1, occupied.stderr);
  assert.ok(occupied.stdout.includes("被占用"));
  const freePort = await unusedPort();
  const free = await runCli(["check", String(freePort)]);
  assert.equal(free.code, 0, free.stderr);
  assert.ok(free.stdout.includes("空闲"));
  const range = await runCli(["free", String(Math.max(1, freePort - 1)), String(Math.min(65535, freePort + 1))]);
  assert.equal(range.code, 0, range.stderr);
  assert.ok(range.stdout.split(/[\s,]+/).includes(String(freePort)));
});

test("E2E: CLI kill-port 缺少参数时仅返回用法", async () => {
  const result = await runCli(["kill-port"]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr + result.stdout, /用法/);
});

test("E2E: config customPorts 去重过滤与 Webhook 校验", async () => {
  const data = await jsonApi<{ config: { customPorts: number[] } }>("/api/config", {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ customPorts: [1, 2, 2, 99999], webhookUrl: "" }),
  });
  assert.deepEqual(data.config.customPorts, [1, 2]);
});

test("E2E: 告警数据源包含全部监听端口且不受忽略列表影响", async () => {
  const before = await jsonApi<{
    ports: Array<{ port: number }>;
    meta: { listening: Array<{ port: number; pid: number; process: string }> };
  }>("/api/ports?scope=all");
  assert.ok(Array.isArray(before.meta.listening), "响应必须包含全量监听摘要");
  assert.ok(before.meta.listening.some((entry) => entry.port === port), "全量监听摘要必须包含控制台自身端口");
  for (const entry of before.meta.listening) {
    assert.ok(Number.isInteger(entry.port) && entry.port > 0 && entry.port < 65536);
    assert.ok(Number.isInteger(entry.pid));
    assert.equal(typeof entry.process, "string");
  }
  assert.ok(before.meta.listening.length >= before.ports.length);
  try {
    await jsonApi("/api/config", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ignored: [port] }),
    });
    const after = await jsonApi<{
      ports: Array<{ port: number }>;
      meta: { listening: Array<{ port: number }> };
    }>("/api/ports?scope=all");
    assert.ok(!after.ports.some((entry) => entry.port === port), "被忽略端口不应出现在列表中");
    assert.ok(after.meta.listening.some((entry) => entry.port === port), "被忽略端口仍必须出现在告警数据源中");
  } finally {
    await jsonApi("/api/config", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ignored: [] }),
    });
  }
});

test("E2E: 重启控制台不会把仍在监听的端口误判为关闭后重新打开", async () => {
  const home = mkdtempSync(join(tmpdir(), "devdeck-restart-"));
  const env = { ...process.env, HOME: home, USERPROFILE: home, TMP: home, TEMP: home, TMPDIR: home, NO_COLOR: "1" };
  interface Instance { proc: ChildProcess; base: string; token: string; closed: Promise<void> }
  const start = async (): Promise<Instance> => {
    const requested = await unusedPort();
    const proc = spawn(process.execPath, [CLI, "ui", "-p", String(requested), "--no-open", "--no-color"], {
      cwd: home, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    let output = "";
    proc.stdout!.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    proc.stderr!.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    const base = await new Promise<string>((resolveAddress, reject) => {
      const timer = setTimeout(() => reject(new Error(`重启实例启动超时\n${output}`)), 20000);
      const onData = () => {
        const match = output.match(/http:\/\/127\.0\.0\.1:\d{1,5}(?=\s)/);
        if (match) {
          clearTimeout(timer);
          proc.stdout?.off("data", onData);
          resolveAddress(match[0]);
        }
      };
      proc.stdout?.on("data", onData);
      proc.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`重启实例提前退出 (${code})\n${output}`));
      });
      onData();
    });
    const closed = new Promise<void>((resolveClosed) => proc.once("close", () => resolveClosed()));
    const html = await (await fetch(base + "/")).text();
    const match = html.match(/name="devdeck-token"\s+content="([^"]+)"/);
    assert.ok(match, "页面应包含 devdeck token");
    return { proc, base, token: match[1]!, closed };
  };
  const stop = async (instance: Instance): Promise<void> => {
    if (instance.proc.exitCode === null && instance.proc.signalCode === null) instance.proc.kill("SIGTERM");
    await instance.closed;
  };
  const scan = async (instance: Instance): Promise<void> => {
    const response = await fetch(instance.base + "/api/ports?scope=all", { headers: { "X-DevDeck-Token": instance.token } });
    assert.equal(response.status, 200);
  };
  const history = async (instance: Instance): Promise<Array<{ type: string; port: number; pid: number }>> => {
    const response = await fetch(instance.base + "/api/history", { headers: { "X-DevDeck-Token": instance.token } });
    assert.equal(response.status, 200);
    const data = await response.json() as { events: Array<{ type: string; port: number; pid: number }> };
    return data.events;
  };
  try {
    const first = await start();
    await scan(first);
    await stop(first);
    const second = await start();
    await scan(second);
    const events = await history(second);
    const types = new Map<string, Set<string>>();
    for (const event of events) {
      const key = `${event.port}|${event.pid}`;
      const seen = types.get(key) ?? new Set<string>();
      seen.add(event.type);
      types.set(key, seen);
    }
    for (const [key, seen] of types) {
      assert.ok(!(seen.has("open") && seen.has("close")), `仍在监听的端口被同时记为开启与关闭：${key}`);
    }
    await stop(second);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
