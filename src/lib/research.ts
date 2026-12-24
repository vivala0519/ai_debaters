import type { ProductResearch, ProviderId, ResearchItem, ResearchSource } from "./debate";
import { MAX_RESEARCH_TARGETS, MAX_RESEARCH_TARGET_LENGTH } from "./research-targets";

export const MAX_RESEARCH_CONTENT_LENGTH = 4_000;
export const MAX_RESEARCH_SOURCES = 8;
export const MAX_RESEARCH_TITLE_LENGTH = 180;
export const MAX_RESEARCH_URL_LENGTH = 2_048;
export const MAX_ITEM_CONTENT_LENGTH = 800;
// Individual searches keep their original bounds. Saved cards combine several searches.
export const MAX_SAVED_RESEARCH_SOURCES = MAX_RESEARCH_TARGETS * MAX_RESEARCH_SOURCES;
// Each one-digit reference can grow to three digits after merging.
export const MAX_SAVED_RESEARCH_CONTENT_LENGTH = MAX_RESEARCH_TARGETS * (MAX_RESEARCH_TARGET_LENGTH + 2 * MAX_ITEM_CONTENT_LENGTH + 8);

export function safeResearchSource(title: unknown, url: unknown): ResearchSource | null {
  if (typeof url !== "string" || !/^https?:\/\//i.test(url) || /[\s<>\u0000-\u001f\u007f\\]/u.test(url) || url.length > MAX_RESEARCH_URL_LENGTH) return null;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password || !parsed.hostname || parsed.href.length > MAX_RESEARCH_URL_LENGTH) return null;
    const label = typeof title === "string" ? title.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_RESEARCH_TITLE_LENGTH) : "";
    return { title: label || parsed.hostname, url: parsed.href };
  } catch { return null; }
}

export function safeSearchEntryPoint(value: unknown): string | null {
  return typeof value === "string" && value.trim() && value.length <= 48_000 ? value : null;
}

// Preserve the existing flat history format. Source numbers are local to each
// item on screen, so remap them in target order for the combined text and export.
export function summarizeResearchItems(providerId: ProviderId, items: ResearchItem[]): ProductResearch {
  const sources: ResearchSource[] = [];
  const numbers = new Map<string, number>();
  const rows = items.map(item => {
    const label = item.target.replace(/\[(\d+)\]/g, "（$1）");
    if (item.status !== "verified" || !item.content || !item.sources) {
      return `${label} — ${item.status === "unavailable" ? "확인 불가" : "검색 중지"}`;
    }
    const local = item.sources;
    const content = item.content.replace(/\[(\d+)\]/g, (_, index) => {
      const source = local[Number(index) - 1];
      if (!source) return "";
      if (!numbers.has(source.url)) numbers.set(source.url, sources.push(source));
      return `[${numbers.get(source.url)}]`;
    });
    return `${label} — ${content}`;
  });
  if (!sources.length) {
    const error = items.find(item => item.error)?.error || "확인 가능한 출처가 없습니다.";
    return { providerId, status: "error", content: "", sources, error: `전체 ${items.length}개 항목 확인 불가. ${error}` };
  }
  return { providerId, status: "complete", content: rows.join("\n\n"), sources };
}

