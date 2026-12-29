export const MAX_RESEARCH_TARGETS = 16;
export const MAX_RESEARCH_TARGET_LENGTH = 160;
const MAX_RESEARCH_TARGETS_TOTAL_LENGTH = 2_000;

const key = (value: string) => value.trim().normalize("NFC").toLowerCase();

function distinctNames(values: string[]): string[] {
  const seen = new Set<string>();
  return values.map(value => value.trim()).filter(value => {
    const name = key(value);
    if (!name || seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}

// Once edited, only line breaks separate targets. Keep punctuation in names intact.
export function parseResearchTargets(text: string): string[] {
  return distinctNames(text.split(/\r\n?|\n/));
}

export function researchTargetsError(targets: readonly string[]): string {
  if (targets.length > MAX_RESEARCH_TARGETS) return `검색 항목은 최대 ${MAX_RESEARCH_TARGETS}개까지 입력할 수 있어요.`;
  if (targets.some(value => typeof value !== "string" || !value.trim() || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value))) {
    return "검색할 이름을 한 줄에 하나씩 입력해 주세요.";
  }
  if (targets.some(value => value.length > MAX_RESEARCH_TARGET_LENGTH)) {
    return `검색 항목 하나당 ${MAX_RESEARCH_TARGET_LENGTH}자 이내로 입력해 주세요.`;
  }
  if (targets.join("").length > MAX_RESEARCH_TARGETS_TOTAL_LENGTH) return "검색 항목을 모두 합쳐 2,000자 이내로 입력해 주세요.";
  if (new Set(targets.map(key)).size !== targets.length) return "중복된 검색 항목을 지워 주세요.";
  return "";
}

// Match numbered or bulleted entries, but leave decimals in model names intact.
const marker = /(?:^|[\s,，:：])(?:\(\d{1,2}\)|\[\d{1,2}\]|\d{1,2}[.)](?!\d)|[-*]\s+|[•▪●])\s*/u;
const separator = /(?:[，、;；]|\s+vs\.?\s+|\s+\/\s+|(?<!\d),|,(?!\d))/iu;
const instruction = /비교|검색|조사|분석|추천|정리|확인|알려|찾아|차이/;
const intro = /^(?:다음|아래|이)\s*(?:\d+\s*(?:개|가지|종)의?\s*)?(?:제품|모델|항목|대상)들?\s+/;
const trailingRequest = /(?:[을를의]?\s+|[을를])(?:(?:등|총|이렇게|각각|하나씩|모두|전부|각|위|이|\d+\s*(?:개|가지|종)|제품|모델|항목)[을를의씩]?\s+)*(?:웹(?:에서)?\s*)?(?:가격|스펙|사양|장단점|차이|성능|효과|비교|검색|조사|분석|추천|정리|확인|알려|찾아|중(?=\s|에)|어떤|어느|뭐가).*/;

function splitList(text: string): string[] {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length > 1 && (instruction.test(lines[0]) || /[:：]$/.test(lines[0]))) lines.shift();
  if (lines.length > 1) {
    const last = lines[lines.length - 1];
    if (instruction.test(last) && !separator.test(last)) {
      const name = last.replace(trailingRequest, "").trim();
      if (!name || name === last || /^(?:각각|모두|전부|위|이|(?:제품|항목|모델)마다|\d+개)$/.test(name)) lines.pop();
      else lines[lines.length - 1] = name;
    }
  }
  let list = lines.join("\n").replace(/^[^\n:：]+[:：](?!\/\/)\s*/u, "").replace(intro, "");
  if (!list || /https?:\/\//i.test(list)) return [];
  if (instruction.test(list) || /[?？]/.test(list)) {
    list = list.replace(/^.*?(?:해줘|해 줘|해주세요|해 주세요|해)[.!]\s+/, "");
    // Strip the instruction before splitting, so "가격, 스펙, 판매처 비교" adds no extra targets.
    const first = separator.exec(list);
    if (first) {
      const start = first.index + first[0].length;
      list = list.slice(0, start) + list.slice(start).replace(trailingRequest, "");
    }
  }
  if (/[?？!]|(?:할까|인가|나요|까요|습니다|한다)[.。]?$/.test(list)) return [];
  return list.split("\n").flatMap(line => line.split(separator));
}

/** Suggest a list for review. Ambiguous prose stays a single topic. */
export function suggestResearchTargets(topic: string): string[] {
  const text = topic.trim();
  // A pasted document should default to whole-topic search, not an invalid list.
  if (text.length > MAX_RESEARCH_TARGETS_TOTAL_LENGTH) return [];
  const entries = text.split(marker);
  // The part before the first marker describes the task.
  const numbered = entries.length >= 3;
  const items = numbered
    ? entries.slice(1).map(entry => entry.trim().split(/\r?\n/)[0].replace(/[,，]$/, ""))
    : splitList(text);
  if (numbered && instruction.test(text)) {
    const last = items.length - 1;
    items[last] = items[last].trim().replace(trailingRequest, "");
  }
  const names = distinctNames(items);
  if (!numbered && names.some(name => /^(?:[₩$]\s*)?[\d,]+\s*(?:원|달러)$/.test(name))) return [];
  return names.length > 1 ? names : [];
}
