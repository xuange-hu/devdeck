import type { DevDeckConfig } from "./config.js";
import type { PortEntry } from "./ports.js";

function toPort(value: unknown): number | null {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : Number.NaN;
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
}

function intList(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null;
  const seen = new Set<number>();
  for (const item of v) {
    const port = toPort(item);
    if (port !== null) seen.add(port);
  }
  return [...seen];
}

export function normalizeConfig(input: Partial<DevDeckConfig>, base: DevDeckConfig): DevDeckConfig {
  const source = input && typeof input === "object" ? input : {};
  const favorites = intList(source.favorites);
  const ignored = intList(source.ignored);
  const customPorts = intList(source.customPorts);
  const snapshotInterval =
    typeof source.snapshotInterval === "number" &&
    Number.isFinite(source.snapshotInterval) &&
    source.snapshotInterval >= 0 &&
    source.snapshotInterval <= 86400
      ? Math.round(source.snapshotInterval)
      : base.snapshotInterval;
  const reportInterval =
    typeof source.reportInterval === "number" &&
    Number.isFinite(source.reportInterval) &&
    source.reportInterval >= 0 &&
    source.reportInterval <= 86400
      ? Math.round(source.reportInterval)
      : base.reportInterval;
  const webhookUrl = typeof source.webhookUrl === "string" ? source.webhookUrl.trim() : base.webhookUrl;
  if (webhookUrl.length > 2048) throw new Error("Webhook URL 长度不能超过 2048 个字符");
  if (webhookUrl) {
    let protocol = "";
    try {
      protocol = new URL(webhookUrl).protocol;
    } catch {
      throw new Error("Webhook URL 格式无效");
    }
    if (protocol !== "http:" && protocol !== "https:") {
      throw new Error("Webhook URL 必须使用 http(s) 协议");
    }
  }
  const interval =
    typeof source.interval === "number" &&
    Number.isFinite(source.interval) &&
    source.interval >= 0 &&
    source.interval <= 60
      ? Math.round(source.interval)
      : base.interval;
  const scope =
    source.scope === "all" || source.scope === "dev" ? source.scope : base.scope;
  return {
    favorites: favorites ?? base.favorites,
    ignored: ignored ?? base.ignored,
    customPorts: customPorts ?? base.customPorts,
    reportInterval,
    snapshotInterval,
    webhookUrl,
    interval,
    scope,
  };
}

export function csvEscape(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  text = text.replace(/[\r\n]+/g, " ").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ");
  if (/^[\u0000-\u0020\ufeff]*[=+\-@%|]/.test(text)) text = "'" + text;
  if (/[",\r\n\t]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function toCsv(ports: PortEntry[]): string {
  const header = "port,protocol,address,process,pid,memory_kb,category,label";
  const rows = ports.map((p) =>
    [
      p.port,
      p.protocol,
      csvEscape(p.address ?? ""),
      csvEscape(p.process),
      p.pid,
      p.mem ?? "",
      p.category,
      csvEscape(p.label),
    ].join(","),
  );
  return "\uFEFF" + [header, ...rows].join("\r\n");
}

export function toCsvExtended(ports: PortEntry[], notes?: Record<string, string>, favorites?: number[]): string {
  const header = "port,protocol,address,process,pid,memory_kb,category,label,note,favorite";
  const favSet = new Set(favorites ?? []);
  const rows = ports.map((p) =>
    [
      p.port,
      p.protocol,
      csvEscape(p.address ?? ""),
      csvEscape(p.process),
      p.pid,
      p.mem ?? "",
      p.category,
      csvEscape(p.label),
      csvEscape(notes?.[String(p.port)] ?? ""),
      favSet.has(p.port) ? "true" : "false",
    ].join(","),
  );
  return "﻿" + [header, ...rows].join("\r\n");
}

function mdEscape(value: string): string {
  return value
    .split(/\r\n?|\n/)
    .map((line) =>
      line
        .replace(/\\/g, "\\\\")
        .replace(/`/g, "\\`")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\|/g, "\\|"),
    )
    .join("<br>");
}

export function toMarkdown(
  ports: PortEntry[],
  meta?: { scope?: string; generatedAt?: number },
): string {
  const catName: Record<string, string> = { dev: "开发", db: "数据库", cache: "缓存", other: "其他" };
  const generatedAt = meta?.generatedAt ?? Date.now();
  const scopeLabel = meta?.scope === "all" ? "全部监听" : "常用开发端口";
  const lines = [
    "# DevDeck 端口报告",
    "",
    `- 生成时间：${new Date(generatedAt).toLocaleString("zh-CN")}`,
    `- 范围：${scopeLabel}`,
    `- 监听条目数：${ports.length}`,
    "",
    "| 端口 | 协议 | 地址 | 分类 | 服务 | 进程 | PID | 内存(MB) |",
    "| ---: | --- | --- | --- | --- | --- | ---: | ---: |",
    ...ports.map(
      (p) =>
        `| ${p.port} | ${mdEscape(p.protocol)} | ${mdEscape(p.address ?? "")} | ${mdEscape(catName[p.category] ?? p.category)} | ${mdEscape(p.label)} | ${mdEscape(p.process)} | ${p.pid} | ${p.mem != null ? Math.round(p.mem / 1024) : "—"} |`,
    ),
    "",
  ];
  return lines.join("\n");
}

export function escHtml(v: string): string {
  return v
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "�")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function toHtml(
  ports: PortEntry[],
  meta?: { scope?: string; generatedAt?: number },
): string {
  const generatedAt = meta?.generatedAt ?? Date.now();
  const rows = ports
    .map(
      (p) =>
        `<tr><td>${p.port}</td><td>${escHtml(p.protocol)}</td><td>${escHtml(p.address ?? "")}</td><td>${escHtml(p.category)}</td><td>${escHtml(p.label)}</td><td>${escHtml(p.process)}</td><td>${p.pid}</td><td>${p.mem != null ? Math.round(p.mem / 1024) : "—"}</td></tr>`, 
    )
    .join("\n");
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>DevDeck 端口报告</title>
<style>body{font-family:system-ui,sans-serif;background:#0d1117;color:#e6edf3;padding:24px}h1{font-size:20px}table{border-collapse:collapse;width:100%;margin-top:16px}td,th{border:1px solid #30363d;padding:6px 10px;font-size:13px}th{background:#161b22;text-align:left}td:first-child{font-weight:600;color:#58a6ff}p{color:#8b949e}@media(max-width:700px){body{padding:12px}table{display:block;overflow-x:auto}}</style>
</head><body><h1>DevDeck 端口报告</h1>
<p>生成时间：${new Date(generatedAt).toLocaleString("zh-CN")} · 范围：${meta?.scope === "all" ? "全部监听" : "常用开发端口"} · 共 ${ports.length} 个监听条目</p>
<table><thead><tr><th>端口</th><th>协议</th><th>地址</th><th>分类</th><th>服务</th><th>进程</th><th>PID</th><th>内存(MB)</th></tr></thead>
<tbody>
${rows}
</tbody></table></body></html>`;
}

function xmlEscape(value: string): string {
  return [...value]
    .map((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff)
        ? char
        : "�";
    })
    .join("")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function toExcelXml(ports: PortEntry[]): string {
  const header = ["端口", "协议", "地址", "分类", "服务", "进程", "PID", "内存(MB)"];
  const rows = ports.map((p) => [
    String(p.port),
    p.protocol,
    p.address ?? "",
    p.category,
    p.label,
    p.process,
    String(p.pid),
    p.mem != null ? String(Math.round(p.mem / 1024)) : "",
  ]);
  const all = [header, ...rows];
  const body = all
    .map(
      (r) =>
        "    <Row>" +
        r
          .map(
            (c) =>
              `<Cell><Data ss:Type="String">${xmlEscape(c)}</Data></Cell>`,
          )
          .join("") +
        "</Row>",
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="Ports">
  <Table>
${body}
  </Table>
 </Worksheet>
</Workbook>`;
}