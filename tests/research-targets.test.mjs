import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-typescript.mjs";

const { suggestResearchTargets, parseResearchTargets, researchTargetsError } = loadModule("src/lib/research-targets.ts");
const names = ["Neon", "Carbon", "Hydrogen", "GPT 5.4", "Claude Sonnet 4.5", "모델 6", "모델 7", "모델 8"];

test("all eight comparison targets survive common Korean list and model name formats", () => {
  for (const text of [
    "다음 모델의 가격과 성능 비교: " + names.join(", "),
    names.join(",") + "을 각각 검색해줘",
    names.join(", ") + "을 각각 웹 검색해줘",
    "다음 8개 모델 " + names.join(", ") + "의 가격, 스펙, 판매처를 비교해 줘",
    names.join(" VS. ") + " 8개의 장단점을 비교해 줘",
    "비교 대상\n" + names.join("\n") + "\n항목마다 검색해줘",
    names.join("\n") + " 비교해줘",
    names.join(", ") + " 중에 뭐가 제일 좋아?",
    names.join(" vs ") + " 장단점은?",
    "아래 모델을 비교해줘\n" + names.map(name => "- " + name).join("\n"),
    names.map((name, index) => (index + 1) + ". " + name).join(" ") + "의 가격을 확인해줘",
    names.map((name, index) => "(" + (index + 1) + ") " + name).join(", "),
  ]) assert.deepEqual(suggestResearchTargets(text), names, text);
});

test("ordinary prose, URLs, prices and a single named item do not trigger multiple searches", () => {
  for (const text of [
    "주 4일 근무제, 지금 도입해야 할까?",
    "주 4일 근무제, 어떤 변화가 생길까?",
    "100,000원으로 무엇을 살 수 있을까?",
    "10,000원, 살 만한 상품 추천",
    "https://example.com/a,b,c 에서 가격 조사",
    "Gemini 3.1의 특징을 알려줘",
    "A, a, A",
  ]) assert.deepEqual(suggestResearchTargets(text), [], text);
});

test("edited targets split only on line breaks and keep the first spelling of each name", () => {
  assert.deepEqual(parseResearchTargets("  One, Two \r\n\n ONE, TWO\n네온 \r모델 2.0"), ["One, Two", "네온", "모델 2.0"]);
  assert.deepEqual(parseResearchTargets("\n  \n"), []);
});

test("raw target validation rejects malformed, repeated and over-budget inputs without truncating suggestions", () => {
  const many = Array.from({ length: 17 }, (_, i) => "모델 " + i);
  assert.deepEqual(suggestResearchTargets(many.join(", ")), many);
  for (const items of [[], ["A"], many.slice(0, 16), ["가".repeat(160)], many.slice(0, 16).map(name => name.padEnd(125, "가"))]) {
    assert.equal(researchTargetsError(items), "");
  }
  for (const items of [many, [" "], ["a\nb"], ["a\u0000b"], ["a\u2028b"], [123], ["A", " a "], ["가".repeat(161)], many.slice(0, 16).map(name => name.padEnd(126, "가"))]) {
    assert.ok(researchTargetsError(items));
  }
});
