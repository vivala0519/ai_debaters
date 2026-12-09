export class PlanStreamError extends Error {
  constructor(message: string, public readonly status = 502) { super(message); }
}

function failed(code: unknown): never {
  if (code === "subscription_sharing_usage_limit_exceeded") throw new PlanStreamError("ChatGPT 플랜 사용량 한도에 도달했습니다. ChatGPT의 사용량 설정을 확인해주세요.", 429);
  if (code === "subscription_sharing_invalid_user") throw new PlanStreamError("ChatGPT 계정을 확인하지 못했습니다. 연결 설정에서 다시 로그인해 주세요.", 401);
  if (code === "subscription_sharing_user_not_eligible" || code === "chatpass_v2_scope_not_authorized" || code === "chatpass_v2_invalid_authorization_context") {
    throw new PlanStreamError("이 계정에서 ChatGPT 플랜을 사용할 수 없습니다. 설정에서 연결 권한을 확인해주세요.", 403);
  }
  if (code === "subscription_sharing_usage_unavailable" || code === "subscription_sharing_user_unavailable") {
    throw new PlanStreamError("ChatGPT 플랜 사용량이나 계정을 확인하지 못했습니다. 잠시 후 다시 시도해주세요.", 503);
  }
  if (code === "subscription_sharing_unsupported_capability") throw new PlanStreamError("선택한 모델 또는 계정에서 이 기능을 지원하지 않습니다.", 400);
  throw new PlanStreamError("ChatGPT가 응답을 완료하지 못했습니다. 잠시 후 다시 시도해주세요.");
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function objects(value: unknown) {
  return Array.isArray(value) ? value.map(object) : [];
}

// Plan-usage inference is successful only after the terminal completed event.
// A partial delta followed by a usage-limit error is never a successful answer.
export async function readCompletedPlanResponse(
  response: Response,
  onEvent: (event: Record<string, unknown>) => void,
): Promise<Record<string, unknown>> {
  if (!response.body) throw new PlanStreamError("ChatGPT 응답 스트림을 열지 못했습니다.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const separator = /(?:\r\n|\r(?!\n)|\n){2}/g;
  let pending = "";
  let completed: Record<string, unknown> | undefined;
  let total = 0;
  function handleEvent(block: string) {
    const data = block.split(/\r\n|\r|\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
    if (!data || data === "[DONE]") return;
    let value: Record<string, unknown>;
    try {
      value = object(JSON.parse(data));
    } catch {
      throw new PlanStreamError("ChatGPT 응답 스트림을 읽지 못했습니다.");
    }
    const result = object(value.response);
    if (value.type === "response.failed" || value.type === "error") failed(object(result.error).code ?? object(value.error).code ?? value.code);
    if (value.type === "response.incomplete") throw new PlanStreamError("ChatGPT 답변이 중단되었습니다. 다시 시도해주세요.");
    if (value.type === "response.completed") {
      if (result.status !== undefined && result.status !== "completed") failed(object(result.error).code);
      completed = result;
      return;
    }
    onEvent(value);
  }
  try {
    while (!completed) {
      const { done, value } = await reader.read();
      total += value?.byteLength || 0;
      if (total > 2_000_000) throw new PlanStreamError("ChatGPT 응답이 너무 큽니다.");
      pending += decoder.decode(value, { stream: !done });
      separator.lastIndex = 0;
      let consumed = 0;
      for (const match of pending.matchAll(separator)) {
        const end = match.index + match[0].length;
        // A terminal CR may be the first byte of CRLF split over two reads.
        if (!done && end === pending.length && pending.endsWith("\r")) break;
        handleEvent(pending.slice(consumed, match.index));
        consumed = end;
        if (completed) break;
      }
      pending = pending.slice(consumed);
      if (done) {
        if (!completed && pending.trim()) handleEvent(pending);
        break;
      }
    }
    if (!completed) throw new PlanStreamError("ChatGPT 응답이 완료되기 전에 연결이 종료되었습니다.");
    return completed;
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export async function readPlanResponse(response: Response): Promise<string> {
  const deltas: string[] = [];
  const completed = await readCompletedPlanResponse(response, event => {
    if (event.type === "response.output_text.delta" && typeof event.delta === "string") deltas.push(event.delta);
  });
  const final = objects(completed.output)
    .filter(item => item.type === "message")
    .flatMap(item => objects(item.content))
    .flatMap(part => part.type === "output_text" && typeof part.text === "string" ? [part.text] : [])
    .join("\n");
  const text = final.trim() || deltas.join("").trim();
  if (!text) throw new PlanStreamError("ChatGPT 응답이 완료되기 전에 연결이 종료되었습니다.");
  return text;
}
