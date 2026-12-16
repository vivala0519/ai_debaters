import { PROVIDERS, ROUNDS, type DebateMessage, type ProviderId } from "./debate";
import { validSavedResearch, type SavedDebate } from "./history";
import type { HistorySyncMetadata } from "./history-sync";
export type { SavedDebate } from "./history";

export type ApiSettings = {
  credentials: Record<ProviderId, string>;
  models: Record<ProviderId, string>;
  gptAuthMode?: "api-key" | "chatgpt";
  geminiAuthMode?: "api-key" | "antigravity";
};

export const SETTINGS_KEY = "agora-api-settings-v1";
export const HISTORY_KEY = "agora-debates-v1";
const scopedKey = (key: string) => `${key}:${typeof document !== "undefined" ? document.documentElement.dataset.userKey || "signed-out" : "signed-out"}`;
export const settingsStorageKey = () => scopedKey(SETTINGS_KEY);
// Connection modes and models (never API keys) persist across browser restarts.
export const PREFS_KEY = "agora-connection-prefs-v1";
export const prefsStorageKey = () => scopedKey(PREFS_KEY);
export function savePrefs(settings: ApiSettings) {
  try { localStorage.setItem(prefsStorageKey(), JSON.stringify({ models: settings.models, gptAuthMode: settings.gptAuthMode, geminiAuthMode: settings.geminiAuthMode })); } catch { /* Optional. */ }
}
export const historyStorageKey = () => scopedKey(HISTORY_KEY);

export function readSettings(): ApiSettings | null {
  try {
    const raw = sessionStorage.getItem(settingsStorageKey());
    const prefs = raw ? null : localStorage.getItem(prefsStorageKey());
    if (!raw && !prefs) return null;
    const data = raw ? JSON.parse(raw) : { ...JSON.parse(prefs!), credentials: { gpt: "", claude: "", gemini: "" } };
    const ids: ProviderId[] = ["gpt", "claude", "gemini"];
    if (!data.credentials || !data.models || !ids.every(id => typeof data.credentials[id] === "string" && typeof data.models[id] === "string")) return null;
    if (data.gptAuthMode !== undefined && data.gptAuthMode !== "api-key" && data.gptAuthMode !== "chatgpt") return null;
    if (data.geminiAuthMode !== undefined && data.geminiAuthMode !== "api-key" && data.geminiAuthMode !== "antigravity") return null;
    return data as ApiSettings;
  } catch { return null; }
}

export function readHistory(): SavedDebate[] {
  try {
    const stored = JSON.parse(localStorage.getItem(historyStorageKey()) || "[]");
    const data = stored?.version === 2 ? stored.history : stored;
    if (!Array.isArray(data)) return [];
    return data.filter(d => d && typeof d.id === "string" && typeof d.topic === "string" && typeof d.position === "string" && ["demo", "live"].includes(d.mode) && ["complete", "stopped", "error"].includes(d.status) && typeof d.createdAt === "string" && Number.isFinite(Date.parse(d.createdAt)) && Array.isArray(d.messages) && d.messages.every((m: DebateMessage) => m && typeof m.id === "string" && ["gpt", "claude", "gemini"].includes(m.providerId) && [1, 2, 3].includes(m.round) && typeof m.content === "string" && ["complete", "error"].includes(m.status) && (m.error === undefined || typeof m.error === "string"))).slice(0, 30).map(withSavedResearch);
  } catch { return []; }
}

function withSavedResearch({ research, ...debate }: SavedDebate): SavedDebate {
  const findings = debate.mode === "live" ? validSavedResearch(research) : undefined;
  return findings ? { ...debate, research: findings } : debate;
}

export function readHistoryMetadata(): HistorySyncMetadata {
  try {
    const data = JSON.parse(localStorage.getItem(historyStorageKey()) || "[]");
    if (data?.version !== 2 || !(data.generation === null || Number.isSafeInteger(data.generation) && data.generation >= 0)
      || !Array.isArray(data.knownIds) || data.knownIds.length > 30 || !data.knownIds.every((id: unknown) => typeof id === "string")) return { generation: null, knownIds: [] };
    return { generation: data.generation, knownIds: [...new Set<string>(data.knownIds)] };
  } catch { return { generation: null, knownIds: [] }; }
}

export function saveDebate(debate: SavedDebate): SavedDebate[] {
  const history = [debate, ...readHistory().filter(item => item.id !== debate.id)].slice(0, 30);
  writeHistory(history);
  return history;
}

export function writeHistory(history: SavedDebate[], metadata = readHistoryMetadata()): void {
  const ids = new Set(history.map(debate => debate.id));
  // Records and their server acknowledgements share one atomic storage write.
  // A reload can never retain an old record while losing its clear generation.
  localStorage.setItem(historyStorageKey(), JSON.stringify({ version: 2, history: history.map(withSavedResearch), generation: metadata.generation,
    knownIds: [...new Set(metadata.knownIds)].filter(id => ids.has(id)).slice(0, 30) }));
}

function literalMarkdown(value: string): string {
  // Escape Markdown punctuation and HTML, including anything that could start a link.
  return value.replace(/[\u0021-\u002f\u003a-\u0040\u005b-\u0060\u007b-\u007e]/g, character => `\\${character}`);
}

export function debateMarkdown(debate: SavedDebate) {
  const sections = [`# ${debate.topic}`];
  const providerName = (id: ProviderId) => PROVIDERS.find(provider => provider.id === id)?.name ?? id;
  if (debate.mode === "demo") sections.push("> 데모 토론: 실제 AI가 생성한 답변이 아닌 흐름 예시입니다.");
  if (debate.position) sections.push(`나의 입론: ${debate.position}`);
  const findings = debate.mode === "live" ? validSavedResearch(debate.research) : undefined;
  if (findings) {
    sections.push("## 토론 전 제품 조사");
    for (const finding of findings) {
      sections.push(`### ${providerName(finding.providerId)}`);
      if (finding.status === "error") {
        sections.push(`검색 실패: ${literalMarkdown(finding.error ?? "검색 결과를 받지 못했습니다.")}`);
        continue;
      }
      // Only citation markers tied to an actual provider source become links.
      const content = finding.content.split(/(\[[1-8]\])/g).map((part, index) => {
        const source = index % 2 === 1 ? finding.sources[Number(part[1]) - 1] : undefined;
        return source ? `[${literalMarkdown(part)}](<${source.url}>)` : literalMarkdown(part);
      }).join("");
      sections.push(content);
      sections.push(finding.sources.map(({ title, url }, index) => `${index + 1}. [${literalMarkdown(title)}](<${url}>)`).join("\n"));
    }
  }
  for (const round of findings && !debate.messages.length ? [] : ROUNDS) {
    sections.push(`## ${round.id}라운드 · ${round.title}`);
    for (const message of debate.messages.filter(item => item.round === round.id)) {
      sections.push(`### ${providerName(message.providerId)}\n\n${message.content}${message.status === "error" ? `\n\n오류: ${message.error ?? "응답 실패"}` : ""}`);
    }
  }
  return `${sections.join("\n\n")}\n`;
}
