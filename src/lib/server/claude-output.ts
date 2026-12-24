import { defaultClaudeEffort, type ClaudeEffort } from "../claude-effort";

// Anthropic counts reasoning and visible output against the same token cap.
const tokenLimit: Record<ClaudeEffort, number> = {
  low: 4_096, medium: 8_192, high: 16_384, xhigh: 32_768, max: 32_768,
};

export function claudeOutput(model: string, selected: ClaudeEffort | undefined, search: boolean) {
  const effort = selected ?? defaultClaudeEffort(model, search);
  return {
    max_tokens: selected ? tokenLimit[selected] : 4_096,
    ...(effort ? { output_config: { effort } } : {}),
  };
}
