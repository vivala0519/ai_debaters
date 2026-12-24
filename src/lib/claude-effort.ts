// https://platform.claude.com/docs/en/build-with-claude/effort
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type ClaudeEffort = typeof CLAUDE_EFFORTS[number];

export const CLAUDE_EFFORT_LABELS: Record<ClaudeEffort, string> = {
  low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max",
};

// The model selector also retains older IDs from saved browser sessions.
export function claudeEffortsFor(model: string): readonly ClaudeEffort[] {
  if (/^claude-(?:(?:fable|opus|sonnet|haiku)-5(?:-\d+)?|opus-4-[78])(?:-\d{8})?$/.test(model)) return CLAUDE_EFFORTS;
  if (/^claude-(?:opus|sonnet)-4-6(?:-\d{8})?$/.test(model)) return ["low", "medium", "high", "max"];
  if (/^claude-opus-4-5(?:-\d{8})?$/.test(model)) return ["low", "medium", "high"];
  return [];
}

export function isClaudeEffort(model: string, value: unknown): value is ClaudeEffort {
  return claudeEffortsFor(model).some(effort => effort === value);
}

// When unset, keep the app's original defaults for existing sessions.
export function defaultClaudeEffort(model: string, search: boolean): ClaudeEffort | undefined {
  if (model === "claude-fable-5-2" || (search && /^claude-(?:fable|opus|sonnet|haiku)-5(?:-|$)/.test(model))) return "low";
}

export function describeClaudeEffort(model: string, effort: ClaudeEffort | undefined, search: boolean) {
  if (effort) return CLAUDE_EFFORT_LABELS[effort];
  const debateLevel = defaultClaudeEffort(model, false);
  const searchLevel = defaultClaudeEffort(model, true);
  const debateLabel = debateLevel ? CLAUDE_EFFORT_LABELS[debateLevel] : "모델 기본값";
  return search && searchLevel && searchLevel !== debateLevel
    ? `토론 ${debateLabel} · 검색 ${CLAUDE_EFFORT_LABELS[searchLevel]}`
    : debateLabel;
}
