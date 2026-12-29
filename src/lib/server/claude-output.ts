import { defaultClaudeEffort, type ClaudeEffort } from "../claude-effort";

// Preserve the smaller budgets for web searches, probes and unknown model IDs.
const tokenLimit: Record<ClaudeEffort, number> = {
  low: 4_096, medium: 8_192, high: 16_384, xhigh: 32_768, max: 32_768,
};

// Standard Messages API limits include thinking. Allow dated IDs in saved settings.
// https://platform.claude.com/docs/en/models/overview
function debateTokenLimit(model: string, fallback: number) {
  const id = model.replace(/-\d{8}$/, "");
  if (/^claude-(?:fable-5(?:-[12])?|(?:sonnet|opus)-5(?:-[56])?|haiku-5-5|opus-4-[678]|sonnet-4-6)$/.test(id)) return 128_000;
  if (/^claude-(?:opus-4-5|haiku-4-5|sonnet-4(?:-5)?)$/.test(id)) return 64_000;
  if (/^claude-opus-4(?:-1)?$/.test(id)) return 32_000;
  return fallback;
}

export function claudeOutput(model: string, selected: ClaudeEffort | undefined, purpose: "debate" | "search" | "test") {
  const effort = selected ?? defaultClaudeEffort(model, purpose === "search");
  const budget = selected ? tokenLimit[selected] : 4_096;
  return {
    max_tokens: purpose === "debate" ? debateTokenLimit(model, budget) : budget,
    ...(purpose === "debate" ? { stream: true } : {}),
    ...(effort ? { output_config: { effort } } : {}),
  };
}
