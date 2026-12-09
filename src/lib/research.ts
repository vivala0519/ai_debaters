import type { ResearchSource } from "./debate";

export const MAX_RESEARCH_CONTENT_LENGTH = 4_000;
export const MAX_RESEARCH_SOURCES = 8;
export const MAX_RESEARCH_TITLE_LENGTH = 180;
export const MAX_RESEARCH_URL_LENGTH = 2_048;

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

