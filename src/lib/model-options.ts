import type { ProviderId } from "./debate";

export interface ModelOption {
  id: string;
  label: string;
}

// Text generation models verified against official catalogs on 2026-12-09:
// https://developers.openai.com/api/docs/models
// https://platform.claude.com/docs/en/models/overview
// https://aistudio.google.com/docs/models
export const MODEL_OPTIONS: Record<ProviderId, readonly ModelOption[]> = {
  gpt: [
    { id: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
    { id: "gpt-6-luna", label: "GPT-6 Luna" },
    { id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
    { id: "gpt-5.4-mini", label: "GPT-5.4 Mini" },
    { id: "gpt-5.4", label: "GPT-5.4" },
    { id: "gpt-5.5", label: "GPT-5.5" },
  ],
  claude: [
    { id: "claude-fable-5-2", label: "Claude Fable 5.2" },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
    { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
  ],
  gemini: [
    { id: "gemini-4-carbon", label: "Gemini 4 Carbon · 유료 API" },
    { id: "gemini-4-neon", label: "Gemini 4 Neon · 유료 API" },
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
    { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
    { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite" },
  ],
};

export function getModelOptions(provider: ProviderId, currentModel?: string): readonly ModelOption[] {
  const options = MODEL_OPTIONS[provider];
  if (!currentModel || options.some(option => option.id === currentModel)) return options;
  // Preserve previously saved IDs and snapshots when changing the input to a select.
  return [...options, { id: currentModel, label: `${currentModel} · 기존 설정` }];
}
