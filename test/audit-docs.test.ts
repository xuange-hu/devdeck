import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeConfig } from "../src/core/serialize.js";
import type { DevDeckConfig } from "../src/core/config.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(root, path), "utf-8").replace(/^\uFEFF/, "");
const docs = ["README.md", "CONTRIBUTING.md", "docs/route-a-launch.md", "docs/launch-zh.md", "docs/launch-en.md"];
const manifest = JSON.parse(read("package.json")) as { scripts: Record<string, string> };

function blocks(text: string, language: string): string[] {
  return [...text.matchAll(new RegExp("```" + language + "\\s*\\n([\\s\\S]*?)```", "g"))].map((match) => match[1]!);
}

test("文档回归：示例中的 npm run 命令存在于对应包", () => {
  let commands = 0;
  for (const path of docs) {
    for (const block of blocks(read(path), "(?:bash|powershell)")) {
      let directory = root;
      for (const line of block.split("\n")) {
        const cd = line.match(/^cd\s+(\S+)\s*$/);
        if (cd?.[1] === "vscode") directory = join(root, "vscode");
        if (cd?.[1] === "devdeck" || cd?.[1] === "..") directory = root;
        for (const match of line.matchAll(/\bnpm run ([\w:-]+)/g)) {
          const pkg = JSON.parse(readFileSync(join(directory, "package.json"), "utf-8")) as { scripts: Record<string, string> };
          assert.ok(pkg.scripts[match[1]!], `${path}: npm run ${match[1]} 在 ${directory} 中不存在`);
          commands++;
        }
      }
    }
  }
  assert.ok(commands >= 5, "必须实际验证文档里的命令示例");
});

test("文档回归：文档测试接入默认测试门禁", () => {
  assert.ok(manifest.scripts.test?.includes("test/audit-docs.test.ts"), "npm test 必须运行文档回归测试");
});

test("文档回归：手动发行先打包再构建 exe 并包含许可证", () => {
  const guide = read("docs/route-a-launch.md");
  const manual = blocks(guide, "bash").find((block) => block.includes("npm run build:exe"));
  assert.ok(manual);
  assert.ok(manual.indexOf("npm pack") >= 0 && manual.indexOf("npm pack") < manual.indexOf("npm run build:exe"), "prepack 清理 dist，必须先 pack 再构建 exe");
  assert.ok(guide.includes("dist/LICENSE") && guide.includes("dist/NODE-LICENSE.txt"));
});

test("文档回归：贡献指南在首次测试前构建 CLI", () => {
  const setup = blocks(read("CONTRIBUTING.md"), "bash").find((block) => /npm ci/.test(block));
  assert.ok(setup, "贡献指南必须提供可执行的开发环境命令");
  const buildIndex = setup.indexOf("npm run build");
  const testIndex = setup.indexOf("npm test");
  const pretestBuilds = /npm run build/.test(manifest.scripts.pretest ?? "");
  assert.ok(testIndex >= 0);
  assert.ok(pretestBuilds || (buildIndex >= 0 && buildIndex < testIndex), "首次端到端测试不能依赖不存在或过期的 dist/cli.js");
});

test("文档回归：README 配置示例经实际校验后保持不变", () => {
  const examples = blocks(read("README.md"), "json");
  const example = examples.map((block) => JSON.parse(block)).find((value) => value && Array.isArray(value.favorites)) as DevDeckConfig | undefined;
  assert.ok(example, "README 应给出完整有效的服务端配置示例");
  const base: DevDeckConfig = { favorites: [], ignored: [], customPorts: [], interval: 3, scope: "dev", webhookUrl: "", snapshotInterval: 0, reportInterval: 0 };
  assert.deepEqual(normalizeConfig(example, base), example, "示例不应依赖未知字段被丢弃或无效值被静默回退");
});

test("文档回归：Bash 示例不使用会被转义的 Windows 可执行路径", () => {
  for (const path of docs) {
    for (const block of blocks(read(path), "bash")) {
      assert.doesNotMatch(block, /(?:^|\n)\s*(?:\.\\)?dist\\[^\s]*\.exe/, `${path} 的 Bash 块应使用正斜杠路径或改为 PowerShell`);
    }
  }
});
