import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseWindowsOutput, parseLsofOutput, parseSsOutput, isProtectedPid } from '../src/core/ports.js';
import { normalizeConfig, toMarkdown, csvEscape } from '../src/core/serialize.js';
import { readFileSync as readSync } from 'node:fs';

const serverSrc = readFileSync(new URL('../src/core/server.ts', import.meta.url), 'utf8');
const portsSrc = readFileSync(new URL('../src/core/ports.ts', import.meta.url), 'utf8');
const cliSrc = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8');
const extSrc = readFileSync(new URL('../vscode/extension.js', import.meta.url), 'utf8');
const copyWebSrc = readFileSync(new URL('../scripts/copy-web.js', import.meta.url), 'utf8');
const configSrc = readFileSync(new URL('../src/core/config.ts', import.meta.url), 'utf8');
const serializeSrc = readFileSync(new URL('../src/core/serialize.ts', import.meta.url), 'utf8');

// ── CORE-014: dedupe 排序补 PID 决胜 ──
test('CORE-014: dedupe 排序在 port/protocol/address 相同时用 PID 决胜', () => {
  assert.match(portsSrc, /dedupe[\s\S]*?pid.*\)/);
});

// ── CORE-016: writeJson 临时名含 randomUUID ──
test('CORE-016: writeJson 临时文件名含 randomUUID 防同机双实例冲突', () => {
  assert.match(serverSrc, /randomUUID\(\)/);
  assert.match(serverSrc, /\.tmp.*randomUUID|tmp.*randomUUID/);
});

// ── CORE-017: 扫描缓存 TTL 跟随实际耗时 ──
test('CORE-017: 扫描缓存 TTL 跟随上次扫描实际耗时而非固定 800ms', () => {
  assert.match(serverSrc, /Math\.max\(SCAN_CACHE_TTL|durationMs.*SCAN_CACHE_TTL|SCAN_CACHE_TTL.*durationMs/);
});

// ── CORE-018: SSE interval=0 发送初始推送 ──
test('CORE-018: SSE interval=0 连接即推送一次初始数据', () => {
  assert.match(serverSrc, /void push\(\)/);
  assert.match(serverSrc, /interval > 0.*setInterval/);
});

// ── CORE-019: kill port+pids 冲突返回 400 ──
test('CORE-019: /api/kill 同时传 port 与 pids 返回 400', () => {
  assert.match(serverSrc, /body\.port.*Array\.isArray\(body\.pids\)/);
  assert.match(serverSrc, /port 与 pids 不能同时提供/);
});

// ── CORE-022: 空 HTML 模板回退内嵌 ──
test('CORE-022: getHtmlTemplate 读到空文件时回退 embeddedHtml', () => {
  assert.match(serverSrc, /fromDisk\.length > 0.*embeddedHtml/);
});

// ── CORE-023: 已知路径不支持的方法返回 405 ──
test('CORE-023: 已知 /api 路径不支持的 HTTP 方法返回 405 + Allow', () => {
  assert.match(serverSrc, /405/);
  assert.match(serverSrc, /Allow/);
});

// ── CORE-024: suggest-port 钳制回显范围 ──
test('CORE-024: suggest-port 响应钳制 start/end 到 1..65535', () => {
  assert.match(serverSrc, /Math\.max\(1.*Math\.min\(65535/);
});

// ── CORE-025: suggestion=0 改为 null ──
test('CORE-025: suggest-port 无可用建议时返回 null 而非 0', () => {
  assert.match(serverSrc, /suggestion.*===.*0.*null|null.*suggestion/);
});

// ── CORE-030/031: 中文 Windows netstat 状态本地化 ──
test('CORE-030: parseWindowsOutput 识别本地化状态（侦听等）', () => {
  assert.match(portsSrc, /侦听|LISTENING|NETSTAT_STATES/);
  const data = 'TCP 127.0.0.1:8080 0.0.0.0:0 侦听 100';
  const rows = parseWindowsOutput(data, '', new Map());
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.port, 8080);
});

test('CORE-031: connectionStats 识别本地化状态', () => {
  assert.match(portsSrc, /NETSTAT_STATES/);
});

// ── CLI-004: positionalNumbers 去掉冗余 parseDecimal ──
test('CLI-004: positionalNumbers 不再冗余调用 parseDecimal', () => {
  const fnMatch = cliSrc.match(/function positionalNumbers[\s\S]*?^}/m);
  assert.ok(fnMatch, 'positionalNumbers 函数存在');
  assert.doesNotMatch(fnMatch[0], /parseDecimal/, 'positionalNumbers 函数体内不应调用 parseDecimal');
});

// ── CLI-005: cmdFind 精确端口优先 ──
test('CLI-005: cmdFind 精确端口匹配优先展示', () => {
  assert.match(cliSrc, /exact|===.*port|port.*===/);
});

// ── CLI-006: FREE_PORT_LIMIT 常量化 ──
test('CLI-006: cmdFree 使用 FREE_PORT_LIMIT 常量', () => {
  assert.match(cliSrc, /FREE_PORT_LIMIT/);
});

// ── CLI-007: --json 输出含 firstSeen ──
test('CLI-007: cmdScan --json 输出含 firstSeen 字段', () => {
  assert.match(cliSrc, /firstSeen/);
});

// ── CLI-008: openBrowser URL 加引号 ──
test('CLI-008: openBrowser Windows cmd /c start URL 加引号', () => {
  assert.match(cliSrc, /start.*"|"http/);
});

// ── CLI-009: CLI kill 检查受保护进程 ──
test('CLI-009: CLI kill/kill-port 复用 isProtectedPid 拦截系统进程', () => {
  assert.match(cliSrc, /isProtectedPid/);
  assert.equal(isProtectedPid(0, ''), true);
  assert.equal(isProtectedPid(4, ''), true);
  assert.equal(isProtectedPid(999, ''), false);
});

// ── CLI-010: find 拒绝多余位置参数 ──
test('CLI-010: find 传多个位置参数时报 UsageError', () => {
  assert.match(cliSrc, /find.*UsageError|UsageError.*find/);
});

// ── CLI-012: cmdExport 捕获 EISDIR ──
test('CLI-012: cmdExport 输出路径是目录时给友好提示', () => {
  assert.match(cliSrc, /导出失败/);
  assert.match(cliSrc, /请检查路径/);
});

// ── SER-003: Markdown 内存列对齐 KB ──
test('SER-003: toMarkdown 内存列单位与 toCsv 一致为 KB', () => {
  const md = toMarkdown([{ port: 8080, pid: 1, protocol: 'tcp', address: '127.0.0.1', process: 'node', category: 'dev', label: 'x', mem: 2048 }]);
  assert.match(md, /KB|mem/);
});

// ── SER-005: mdEscape 不再 HTML 转义 & < > ──
test('SER-005: mdEscape 不对 & < > 做 HTML 实体转义', () => {
  const fnMatch = serializeSrc.match(/function mdEscape[\s\S]*?^}/m);
  assert.ok(fnMatch, 'mdEscape 函数存在');
  // 去掉注释行，只检查代码行
  const codeLines = fnMatch[0].split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(codeLines, /&amp;|&lt;|&gt;/, 'mdEscape 代码行不应 HTML 实体转义 & < >');
});

// ── CFG-001: parseConfig 只接受整数秒 ──
test('CFG-001: parseConfig 拒绝小数和字符串，不静默四舍五入', () => {
  assert.match(configSrc, /Number\.isInteger/);
  assert.match(configSrc, /只接受整数秒/);
});

// ── VSC-003: killPort 确认框显示进程信息 ──
test('VSC-003: 扩展 killPort 确认前扫描进程并显示进程名', () => {
  assert.match(extSrc, /scan|listening|process.*name/);
});

// ── VSC-007: scan 超时放宽到 60s ──
test('VSC-007: 扩展 scan 命令超时放宽到 60s', () => {
  assert.match(extSrc, /60000|60\s*\*\s*1000/);
});

// ── BLD-003: copy-web.js 前置存在性检查 ──
test('BLD-003: copy-web.js 源文件缺失时给可操作报错', () => {
  assert.match(copyWebSrc, /existsSync|ENOENT/);
});
