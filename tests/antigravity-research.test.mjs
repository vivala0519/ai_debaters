import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const modules = new Map();
function load(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const mod = { exports: {} };
  modules.set(filename, mod);
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const nativeRequire = createRequire(filename);
  const require = name => name.startsWith(".") ? load(resolve(dirname(filename), `${name}.ts`)) : nativeRequire(name);
  new Function("require", "module", "exports", outputText)(require, mod, mod.exports);
  return mod.exports;
}

const { parseGeminiResearchAnswer, searchPermission, splitResearchModel } = load(fileURLToPath(new URL("../src/lib/server/antigravity.ts", import.meta.url)));
const source = { url: "https://manufacturer.example/specs", title: "공식 사양" };
const invented = "https://invented.example/prices";
const answer = findings => JSON.stringify({ findings });

test("Gemini plan research renders only claims linked to tool-returned grounding", () => {
  const toolOutputs = [
    JSON.stringify({
      summary: `Pricing ${invented}`,
      groundingMetadata: { groundingChunks: [{ web: { title: source.title, uri: source.url } }] },
    }),
  ];
  const text = answer([
    { text: "화면은 6.1인치입니다.", sourceUrls: [invented, source.url, source.url] },
    { text: "확인되지 않은 가격.", sourceUrls: [invented] },
  ]);
  assert.deepEqual(parseGeminiResearchAnswer(text, toolOutputs), {
    content: "화면은 6.1인치입니다. [1]",
    sources: [source],
  });
});

test("successful Google search summary text alone cannot establish a citation", () => {
  const text = answer([
    { text: "확인되지 않은 가격.", sourceUrls: [invented] },
  ]);
  assert.throws(() => parseGeminiResearchAnswer(text, [`Result\nSources:\n1. [Pricing](${invented})`]), /확인 가능한 출처/);
});

test("Gemini reports separate errors for missing tool sources, invalid responses and mismatched citations", () => {
  const output = [{ citations: [source] }];
  const valid = answer([{ text: "확인한 사실", sourceUrls: [source.url] }]);
  assert.throws(() => parseGeminiResearchAnswer(valid, [undefined]), /확인 가능한 출처/);
  assert.throws(() => parseGeminiResearchAnswer("plain text", output), /형식/);
  const unmatched = answer([{ text: "근거가 없는 주장", sourceUrls: [invented] }]);
  assert.throws(() => parseGeminiResearchAnswer(unmatched, output), /연결하지 못했습니다/);
});

test("a status-only ACP completion can use the numbered Google sources from PostToolUse", () => {
  const url = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/NASA-Example";
  const captured = `Sources:\n[1] [nasa.gov](${url})\n[2] [Other](${invented})`;
  const text = answer([{ text: "발사일을 확인했습니다.", sourceUrls: [url, invented] }]);
  assert.deepEqual(parseGeminiResearchAnswer(text, [undefined, captured]), {
    content: "발사일을 확인했습니다. [1]",
    sources: [{ title: "nasa.gov", url }],
  });
});

test("Gemini plan research approves only one confirmed search tool call in this session", () => {
  const params = {
    sessionId: "search-session",
    toolCall: { toolCallId: "confirmed-search-tool" },
    options: [{ optionId: "allow-always", kind: "allow_always" }, { optionId: "allow-once", kind: "allow_once" }],
  };
  const knownTools = new Map([["confirmed-search-tool", "search_web"]]);
  assert.deepEqual(searchPermission(params, "search-session", knownTools), { outcome: "selected", optionId: "allow-once" });
  assert.deepEqual(searchPermission(params, "different-session", knownTools), { outcome: "cancelled" });
  assert.deepEqual(searchPermission(params, "search-session", new Map()), { outcome: "cancelled" });
  assert.deepEqual(searchPermission({ ...params, toolCall: { name: "run_command" } }, "search-session", knownTools), { outcome: "cancelled" });
});

test("the CLI's suffixed model selects the matching ACP model and thinking level", () => {
  assert.deepEqual(splitResearchModel("gemini-4-hydrogen-high"), { model: "gemini-4-hydrogen", effort: "high" });
  assert.deepEqual(splitResearchModel("gemini-4-neon"), { model: "gemini-4-neon" });
  assert.deepEqual(splitResearchModel("gemini-4-carbon-preview"), { model: "gemini-4-carbon-preview" });
});
