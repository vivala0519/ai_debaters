import type { ProviderId } from "../debate";
import { isClaudeEffort, type ClaudeEffort } from "../claude-effort";
import { claudeOutput } from "./claude-output";
import { ClaudeStreamError, parseClaudeMessage, readClaudeResponse } from "./claude-stream";
import type { GptAuthMode } from "../chatgpt";
import { PHOTO_MIME, PHOTO_PREFIX } from "../photo";
import { PlanStreamError, readPlanResponse } from "./plan-stream";
import { callLocalGemini, LocalCliError } from "./antigravity";

export class ProviderError extends Error {
  constructor(message: string, public readonly status = 502, public readonly partialText = "") {
    super(message);
    this.name = "ProviderError";
  }
}

type JsonRecord = Record<string, unknown>;
const record = (value: unknown): JsonRecord => typeof value === "object" && value !== null && !Array.isArray(value) ? value as JsonRecord : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

const GPT_LOW_EFFORT_MODELS = ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"];
const GEMINI_LOW_THINKING_MODELS = ["gemini-4-carbon", "gemini-4-neon", "gemini-4-hydrogen"];

export function extractProviderText(provider: ProviderId, data: unknown): string {
  const response = record(data);
  let text = "";
  if (provider === "gpt") {
    if (response.status === "incomplete") throw new ProviderError("출력 제한으로 답변이 중단되었습니다. 모델 설정을 확인해 주세요.");
    if (response.status === "failed" || response.error) throw new ProviderError("AI가 답변을 생성하지 못했습니다.");
    text = list(response.output).flatMap((item) => {
      const output = record(item);
      return output.type === "message" ? list(output.content) : [];
    }).filter((part) => record(part).type === "output_text").map((part) => record(part).text).filter((part): part is string => typeof part === "string").join("\n");
  } else if (provider === "claude") {
    text = parseClaudeMessage(response).text;
  } else {
    const candidate = record(list(response.candidates)[0]);
    if (candidate.finishReason && candidate.finishReason !== "STOP") {
      throw new ProviderError(candidate.finishReason === "MAX_TOKENS" ? "출력 제한으로 답변이 중단되었습니다. 모델 설정을 확인해 주세요." : "AI가 이 요청의 답변을 완료하지 못했습니다.");
    }
    text = list(record(candidate.content).parts).filter((part) => record(part).thought !== true).map((part) => record(part).text).filter((part): part is string => typeof part === "string").join("\n");
  }
  if (!text.trim()) throw new ProviderError("AI가 텍스트 답변을 반환하지 않았습니다. 요청 또는 모델 설정을 확인해 주세요.");
  return text.trim();
}

function httpError(status: number): ProviderError {
  if (status === 401 || status === 403) return new ProviderError("API 키 또는 모델 접근 권한을 확인해 주세요.", status);
  if (status === 429) return new ProviderError("API 사용 한도에 도달했습니다. 잔액과 요청 한도를 확인해 주세요.", 429);
  if (status === 404) return new ProviderError("모델을 찾을 수 없습니다. 설정의 모델 이름을 확인해 주세요.", 404);
  if (status >= 500) return new ProviderError("AI 서비스에 일시적인 문제가 있습니다. 잠시 후 다시 시도해 주세요.");
  return new ProviderError("AI 요청이 거절되었습니다. API 설정과 입력 내용을 확인해 주세요.", 400);
}

interface ProviderOptions {
  providerId: ProviderId;
  model: string;
  apiKey: string;
  system: string;
  prompt: string;
  photo?: string;
  signal: AbortSignal;
  timeoutMs?: number;
  connectionTest?: boolean;
  onClaudeRetry?: (partialText: string) => void;
  claudeEffort?: ClaudeEffort;
  authMode?: GptAuthMode;
  geminiAuthMode?: "api-key" | "antigravity";
}

function appendContinuation(first: string, next: string) {
  // Keep whitespace at the cut, even mid-word. Some models repeat the full prefix.
  if (!first.trim()) return next;
  if (next.trimStart().startsWith(first.trim())) return next.trimStart();
  return first + next;
}

async function callClaude(options: ProviderOptions, signal: AbortSignal, post: (body: unknown) => Promise<Response>): Promise<string> {
  const { model, prompt, system, photo, connectionTest } = options;
  const content = photo ? [
    { type: "image", source: { type: "base64", media_type: PHOTO_MIME, data: photo.slice(PHOTO_PREFIX.length) } },
    { type: "text", text: prompt },
  ] : prompt;
  const original = { role: "user", content };
  const purpose = connectionTest ? "test" : "debate";
  async function generate(partial: string, retry: boolean) {
    // Thinking alone can consume the entire budget. Never send an empty assistant turn.
    const restart = retry && !partial;
    const effort = restart && isClaudeEffort(model, "low") ? "low" : options.claudeEffort;
    const messages = [original];
    if (partial) {
      messages.push(
        { role: "assistant", content: partial },
        { role: "user", content: "답변이 중간에 끊겼습니다. 앞부분과 제목을 반복하지 말고 끊긴 지점부터 이어서 이번 라운드의 발언만 간결하게 마무리하세요." },
      );
    }
    try {
      const response = await post({
        model, messages, ...claudeOutput(model, effort, purpose),
        system: restart ? system + "\n핵심 주장과 근거에 집중해 이번 발언을 500자 이내로 간결하게 작성하세요." : system,
      });
      return await readClaudeResponse(response, signal);
    } catch (error) {
      signal.throwIfAborted();
      const visible = error instanceof ClaudeStreamError ? appendContinuation(partial, error.partialText) : partial;
      const reason = error instanceof ProviderError || error instanceof ClaudeStreamError ? error.message : "Claude에 연결하지 못했습니다.";
      throw new ProviderError(reason, error instanceof ProviderError ? error.status : 502, visible.trim());
    }
  }

  let partial = "";
  let reply = await generate("", false);
  signal.throwIfAborted();
  if (reply.stopReason === "max_tokens" && !connectionTest) {
    partial = reply.text.trim() ? reply.text : "";
    options.onClaudeRetry?.(partial.trim());
    reply = await generate(partial, true);
    signal.throwIfAborted();
  }
  const combined = appendContinuation(partial, reply.text).trim();
  if (reply.stopReason === "max_tokens") {
    throw new ProviderError(combined
      ? "Claude가 출력 한도에 도달해 답변이 중간에 끝났습니다."
      : "Claude가 답변을 작성하기 전에 출력 한도에 도달했습니다.", 502, combined);
  }
  if (reply.stopReason === "model_context_window_exceeded") {
    throw new ProviderError("Claude의 입력과 출력이 모델의 처리 한도에 도달했습니다. 토론 주제를 줄여주세요.", 502, combined);
  }
  if (reply.stopReason !== "end_turn" && reply.stopReason !== "stop_sequence") {
    throw new ProviderError("Claude가 이번 발언을 완료하지 못했습니다.", 502, partial.trim());
  }
  if (!reply.text.trim() || combined === partial.trim()) {
    throw new ProviderError(partial ? "Claude가 나머지 답변을 보내지 않았습니다." : "Claude가 텍스트 답변을 반환하지 않았습니다.", 502, partial.trim());
  }
  return combined;
}

export async function callProvider(options: ProviderOptions): Promise<string> {
  const { providerId, model, apiKey, system, prompt, photo, signal } = options;
  if (providerId === "gemini" && options.geminiAuthMode === "antigravity") {
    try { return await callLocalGemini(options); }
    catch (error) {
      if (signal.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
      if (error instanceof LocalCliError) throw new ProviderError(error.message, error.status);
      throw new ProviderError("로컬 Gemini 요청을 처리하지 못했습니다.");
    }
  }
  // Debate turns use the caller's cancellation signal. Connection tests set a deadline.
  const timeout = options.timeoutMs === undefined ? undefined : AbortSignal.timeout(options.timeoutMs);
  const requestSignal = timeout ? AbortSignal.any([signal, timeout]) : signal;
  let url: string;
  let headers: Record<string, string>;
  let body: unknown;
  if (providerId === "gpt") {
    url = "https://api.openai.com/v1/responses";
    headers = { Authorization: `Bearer ${apiKey}` };
    const content = photo ? [
      { type: "input_text", text: prompt },
      { type: "input_image", image_url: photo, detail: "auto" },
    ] : prompt;
    const input = photo || options.authMode === "chatgpt" ? [{ role: "user", content }] : prompt;
    // Leave room for the short text answer within the existing combined token budget.
    body = options.authMode === "chatgpt"
      ? { model, instructions: system, input, store: false, stream: true }
      : {
          model, instructions: system, input, max_output_tokens: 4096, store: false,
          ...(GPT_LOW_EFFORT_MODELS.includes(model) ? { reasoning: { effort: "low" } } : {}),
        };
  } else if (providerId === "claude") {
    url = "https://api.anthropic.com/v1/messages";
    headers = { "x-api-key": apiKey, "anthropic-version": "2023-06-01" };
  } else {
    url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    headers = { "x-goog-api-key": apiKey };
    const parts = photo ? [
      { inlineData: { mimeType: PHOTO_MIME, data: photo.slice(PHOTO_PREFIX.length) } },
      { text: prompt },
    ] : [{ text: prompt }];
    body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts }],
      generationConfig: {
        maxOutputTokens: 4096,
        ...(GEMINI_LOW_THINKING_MODELS.includes(model) ? { thinkingConfig: { thinkingLevel: "low" } } : {}),
      },
    };
  }
  async function post(payload: unknown) {
    requestSignal.throwIfAborted();
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(payload), signal: requestSignal, cache: "no-store", redirect: "error" });
    if (!response.ok) {
      // Never return or log upstream response bodies: they may contain submitted secrets.
      await response.body?.cancel();
      if (providerId === "gpt" && options.authMode === "chatgpt") {
        if (response.status === 401) throw new ProviderError("ChatGPT 인증이 만료되었습니다. 설정에서 다시 연결해주세요.", 401);
        if (response.status === 403) throw new ProviderError("ChatGPT 플랜 또는 선택한 모델의 접근 권한을 확인해주세요.", 403);
        if (response.status === 429) throw new ProviderError("ChatGPT 플랜 사용 한도에 도달했습니다. ChatGPT 사용량 설정을 확인해주세요.", 429);
      }
      if (photo && [400, 413, 422].includes(response.status)) {
        throw new ProviderError("사진이 포함된 요청이 거절되었습니다. 선택한 모델의 이미지 지원 여부와 사진 크기를 확인해 주세요.", response.status);
      }
      throw httpError(response.status);
    }
    return response;
  }
  try {
    if (providerId === "claude") return await callClaude(options, requestSignal, post);
    const response = await post(body);
    return providerId === "gpt" && options.authMode === "chatgpt" ? await readPlanResponse(response) : extractProviderText(providerId, await response.json());
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
    if (timeout?.aborted) throw new ProviderError("응답 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.", 504);
    if (error instanceof ProviderError) throw error;
    if (error instanceof PlanStreamError) throw new ProviderError(error.message, error.status);
    throw new ProviderError("AI 서비스에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }
}
