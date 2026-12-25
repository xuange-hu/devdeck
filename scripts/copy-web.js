import { cpSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "src", "web", "index.html");
// 源文件缺失时给出可操作的报错，而不是让 cpSync 抛出晦涩的 ENOENT。
if (!existsSync(source)) {
  console.error("未找到 " + source + "，请确认 src/web/index.html 存在后再构建。");
  process.exitCode = 1;
} else {
  mkdirSync(join(root, "dist", "web"), { recursive: true });
  cpSync(source, join(root, "dist", "web", "index.html"));
  console.log("已复制 Web UI 资源到 dist/web");
}