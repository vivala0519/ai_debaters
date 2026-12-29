export class ClaudeStreamError extends Error {
  constructor(message: string, public readonly partialText = "") {
    super(message);
    this.name = "ClaudeStreamError";
  }
}

// Includes SSE framing, signatures and thinking deltas for long generations.
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const INVALID = "Claude 응답을 읽지 못했습니다.";
const DISCONNECTED = "Claude가 답변을 완료하기 전에 연결이 종료되었습니다.";

type ClaudeReply = { text: string; stopReason: string };

export function parseClaudeMessage(data: unknown): ClaudeReply {
  if (!data || typeof data !== "object" || "error" in data || !("content" in data) || !Array.isArray(data.content)) {
    throw new ClaudeStreamError(INVALID);
  }
  const text = data.content.flatMap(block =>
    block?.type === "text" && typeof block.text === "string" && block.text ? [block.text] : [],
  ).join("\n");
  const stopReason = "stop_reason" in data ? data.stop_reason : "end_turn";
  if (typeof stopReason !== "string" || !stopReason) throw new ClaudeStreamError(INVALID, text);
  return { text, stopReason };
}

// https://platform.claude.com/docs/en/build-with-claude/streaming
export async function readClaudeResponse(response: Response, signal: AbortSignal): Promise<ClaudeReply> {
  signal.throwIfAborted();
  if (!response.body) throw new ClaudeStreamError(DISCONNECTED);
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });

  let bytes = 0;
  let pending = "";
  let text = "";
  let stopReason = "";
  let stopped = false;
  let lastIndex: number | undefined;
  const hidden = new Set<number>();
  const type = response.headers.get("content-type") ?? "";
  let json = type.includes("application/json") ? true : type.includes("text/event-stream") ? false : undefined;

  function addText(index: number, value: string) {
    if (!value) return;
    if (text && lastIndex !== index) text += "\n";
    lastIndex = index;
    text += value;
  }

  function handleEvent(block: string) {
    const data = block.split(/\r\n|\r|\n/).filter(line => line.startsWith("data:"))
      .map(line => line.slice(5).trimStart()).join("\n");
    if (!data) return;
    const event = JSON.parse(data);
    switch (event.type) {
      case "error":
        throw new ClaudeStreamError("Claude가 답변 생성을 중단했습니다. 잠시 후 다시 시도해주세요.", text);
      case "content_block_start":
        if (event.content_block?.type !== "text") hidden.add(event.index);
        else if (typeof event.content_block.text === "string") addText(event.index, event.content_block.text);
        break;
      case "content_block_delta":
        if (!hidden.has(event.index) && event.delta?.type === "text_delta" && typeof event.delta.text === "string") {
          addText(event.index, event.delta.text);
        }
        break;
      case "message_delta":
        if (typeof event.delta?.stop_reason === "string") stopReason = event.delta.stop_reason;
        break;
      case "message_stop":
        stopped = true;
        break;
      // Pings, usage and future event types carry no visible answer.
    }
  }

  try {
    const separator = /(?:\r\n|\r(?!\n)|\n){2}/g;
    while (!stopped) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      bytes += value?.byteLength ?? 0;
      if (bytes > MAX_RESPONSE_BYTES) throw new ClaudeStreamError("Claude 응답이 너무 큽니다.", text);
      // Retain only the current SSE frame across reads. A CRLF may span chunks.
      separator.lastIndex = Math.max(0, pending.length - 3);
      pending += decoder.decode(value, { stream: !done });
      if (json === undefined && pending.trimStart()) json = pending.trimStart().startsWith("{");
      if (!json) {
        let consumed = 0;
        for (const match of pending.matchAll(separator)) {
          const end = match.index + match[0].length;
          if (!done && end === pending.length && pending.endsWith("\r")) break;
          handleEvent(pending.slice(consumed, match.index));
          consumed = end;
          if (stopped) break;
        }
        pending = pending.slice(consumed);
      }
      if (done) break;
    }
    if (json) return parseClaudeMessage(JSON.parse(pending));
    if (!stopped && pending.trim()) handleEvent(pending);
    if (!stopped || !stopReason) throw new ClaudeStreamError(DISCONNECTED, text);
    return { text, stopReason };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ClaudeStreamError) throw error;
    // Never include raw parser errors or upstream payloads in user-facing errors.
    throw new ClaudeStreamError(INVALID, text);
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}
