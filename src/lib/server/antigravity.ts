import { execFile, spawn } from "node:child_process";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { LocalGeminiStatus, LocalGeminiModel } from "../gemini-local";
import { PHOTO_MIME, PHOTO_PREFIX } from "../photo";
import { MAX_RESEARCH_CONTENT_LENGTH, MAX_RESEARCH_SOURCES, safeResearchSource } from "../research";
import type { ResearchSource } from "../debate";
import { InputError } from "./input";
import { getRequestOrigin } from "./request-origin";

export class LocalCliError extends Error {
  constructor(message: string, public readonly status = 502) { super(message); }
}

export function isLocalCliRequest(request: Request) {
  const url = new URL(getRequestOrigin(request));
  return url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)
    && !(process.env.VERCEL === "1" && process.env.VERCEL_ENV !== "development");
}

export function requireLocalCliRequest(request: Request) {
  if (!isLocalCliRequest(request) || request.headers.get("origin") !== getRequestOrigin(request)) {
    throw new InputError("로컬 토론 사이트에서 Google 구독 연결을 사용해주세요.", 403);
  }
}

// The executable path is server configuration, never accepted from HTTP input.
export async function findCli(): Promise<string | null> {
  const configured = process.env.AGORA_ANTIGRAVITY_PATH;
  const defaultPath = process.platform === "win32" ? path.join(process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local"), "agy", "bin", "agy.exe") : path.join(homedir(), ".local", "bin", "agy");
  const candidates = configured ? [configured] : [...(process.env.PATH || "").split(path.delimiter).filter(Boolean).map(dir => path.join(dir, process.platform === "win32" ? "agy.exe" : "agy")), defaultPath];
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate) || (process.platform === "win32" && path.extname(candidate).toLowerCase() !== ".exe")) continue;
    try { await access(candidate, process.platform === "win32" ? constants.F_OK : constants.X_OK); return candidate; } catch { /* Try the next PATH entry. */ }
  }
  return null;
}

// Do not forward the web server's provider keys, NODE_OPTIONS, or ADC settings.
export function cliEnvironment(): NodeJS.ProcessEnv {
  const allowed = ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME"];
  return { ...Object.fromEntries(allowed.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]])), NODE_ENV: process.env.NODE_ENV || "production" };
}

async function requireAccountProvider() {
  // A user may have configured agy to use a paid API key instead of their account.
  const filename = path.join(homedir(), ".gemini", "antigravity-cli", "settings.json");
  try {
    const settings = JSON.parse(await readFile(filename, "utf8"));
    if (settings.modelProvider && settings.modelProvider !== "antigravity") {
      throw new LocalCliError("Antigravity CLI가 API 제공자로 설정되어 있습니다. CLI에서 Google 계정 연결로 전환해주세요.", 409);
    }
  } catch (error) {
    if (error instanceof LocalCliError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new LocalCliError("Antigravity CLI 설정을 읽지 못했습니다. 터미널에서 agy 설정을 확인해주세요.", 409);
  }
}

export function runCli(executable: string, args: string[], cwd: string, signal: AbortSignal, timeout: number, input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(executable, args, { cwd, env: cliEnvironment(), shell: false, windowsHide: true, encoding: "utf8", maxBuffer: 1_048_576, timeout, signal }, (error, stdout, stderr) => {
      if (signal.aborted) return reject(new LocalCliError("로컬 Gemini 요청이 취소되었습니다.", 499));
      if (error) {
        // Only classify diagnostics; never return raw CLI output, paths, or auth URLs.
        const diagnostic = `${stdout}\n${stderr}`;
        if (/authentication required|unauthenticated|sign.?in|log.?in|credentials|oauth/i.test(diagnostic)) return reject(new LocalCliError("터미널에서 agy를 실행해 Google 계정으로 로그인한 뒤 다시 확인해주세요.", 401));
        if (/quota|rate.?limit|resource.?exhausted|usage.?limit/i.test(diagnostic)) return reject(new LocalCliError("Google 구독의 Antigravity 사용 한도에 도달했습니다. 사용량을 확인해주세요.", 429));
        if (timeout > 0 && error.killed) return reject(new LocalCliError("Antigravity CLI 응답 시간이 초과되었습니다.", 504));
        return reject(new LocalCliError("Antigravity CLI 실행에 실패했습니다. 터미널에서 agy 실행과 모델 접근 권한을 확인해주세요."));
      }
      resolve(stdout);
    });
    child.stdin?.on("error", () => { /* Early process exit is handled by the callback. */ });
    child.stdin?.end(input ?? "");
  });
}

export function parseCliModels(output: string): LocalGeminiModel[] {
  const clean = output.replace(/\x1b\[[0-9;]*m/g, "");
  const models = new Map<string, LocalGeminiModel>();
  for (const line of clean.split(/\r?\n/)) {
    const match = /^\s*(gemini-[a-zA-Z0-9._-]{1,110})\s+(.+?)\s*$/.exec(line);
    if (match) models.set(match[1], { id: match[1], label: match[2].slice(0, 160) });
  }
  return [...models.values()].slice(0, 100);
}

export async function getLocalGeminiStatus(request: Request): Promise<LocalGeminiStatus> {
  const base = { enabled: isLocalCliRequest(request), installed: false, ready: false, models: [] as LocalGeminiModel[] };
  if (!base.enabled) return { ...base, message: "Google 구독 연결은 이 PC의 로컬 실행에서 사용할 수 있습니다. Vercel에서는 API 키를 사용해주세요." };
  const executable = await findCli();
  if (!executable) return { ...base, message: "Antigravity CLI가 필요합니다. 공식 CLI를 설치하고 터미널에서 agy로 로그인한 뒤 다시 확인해주세요." };
  let directory: string | undefined;
  try {
    await requireAccountProvider();
    directory = await mkdtemp(path.join(tmpdir(), "agora-cli-check-"));
    const models = parseCliModels(await runCli(executable, ["models"], directory, request.signal, 12_000));
    return { ...base, installed: true, ready: models.length > 0, models, message: models.length ? "CLI와 Gemini 모델 목록을 확인했습니다. 연결 테스트로 Google 계정의 실제 응답을 확인하세요." : "Gemini 모델 목록을 확인하지 못했습니다. 터미널에서 agy로 로그인해주세요." };
  } catch (error) {
    return { ...base, installed: true, message: error instanceof LocalCliError ? error.message : "CLI 상태를 확인하지 못했습니다. 터미널에서 agy 실행을 확인해주세요." };
  } finally { if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}

export function parseCliResponse(output: string): string {
  let result: { status?: string; response?: string; error?: string } | undefined;
  let initialized = false;
  for (const line of output.split(/\r?\n/).filter(line => line.trim())) {
    let event;
    try { event = JSON.parse(line); } catch { throw new LocalCliError("CLI 응답 형식을 확인하지 못했습니다. Antigravity CLI를 업데이트해주세요."); }
    if (!event || typeof event !== "object") throw new LocalCliError("CLI가 올바른 응답 이벤트를 반환하지 않았습니다.");
    if (event.event === "init") {
      // CLI 1.4.2 advertises the registered tool catalog here, including for a
      // custom agent with tools: []. This is not an effective permission list.
      if (initialized || !Array.isArray(event.init?.tools) || !event.init.tools.every((tool: unknown) => typeof tool === "string")) throw new LocalCliError("CLI 초기화 응답 형식을 확인하지 못했습니다.");
      if (event.init.agent !== undefined && event.init.agent !== "agora-debater") throw new LocalCliError("토론 전용 CLI 에이전트가 선택되지 않았습니다.");
      initialized = true;
    }
    if (event.event === "step_update" && (event.step_update?.step_type === "tool" || event.step_update?.tool_info || event.step_update?.subagent_info)) {
      throw new LocalCliError("CLI가 토론 답변 외의 도구 작업을 실행해 응답을 채택하지 않았습니다. 다시 테스트해주세요.");
    }
    if (event.event === "result") {
      if (result) throw new LocalCliError("CLI가 예상하지 못한 중복 응답을 반환했습니다.");
      result = event.result;
    }
  }
  if (!initialized) throw new LocalCliError("CLI 초기화 확인을 받지 못했습니다. Antigravity CLI를 업데이트해주세요.");
  if (result?.status !== "SUCCESS") {
    if (/quota|rate.?limit|resource.?exhausted/i.test(result?.error || "")) throw new LocalCliError("Google 구독의 Antigravity 사용 한도에 도달했습니다.", 429);
    if (/auth|sign.?in|log.?in|credentials/i.test(result?.error || "")) throw new LocalCliError("터미널에서 agy로 Google 계정에 다시 로그인해주세요.", 401);
    throw new LocalCliError("로컬 Gemini가 답변을 완료하지 못했습니다. CLI 로그인과 모델 접근 권한을 확인해주세요.");
  }
  if (typeof result.response !== "string" || !result.response.trim()) throw new LocalCliError("로컬 Gemini가 텍스트 답변을 반환하지 않았습니다.");
  return result.response.trim();
}

type LocalGeminiOptions = { model: string; system: string; prompt: string; signal: AbortSignal };

async function requireLocalGeminiCli(model: string) {
  if (!/^gemini-[a-zA-Z0-9._-]{1,110}$/.test(model)) throw new LocalCliError("CLI 모델 목록에서 Gemini 모델을 선택해주세요.", 400);
  if (process.env.VERCEL === "1" && process.env.VERCEL_ENV !== "development") throw new LocalCliError("Google 구독 연결은 로컬 실행에서만 사용할 수 있습니다.", 403);
  const executable = await findCli();
  if (!executable) throw new LocalCliError("Antigravity CLI를 설치하고 agy로 로그인해주세요.", 422);
  await requireAccountProvider();
  return executable;
}

function quoteHookArgument(value: string) {
  return process.platform === "win32" ? `"${value}"` : `'${value.replaceAll("'", "'\\''")}'`;
}

export async function callLocalGemini(options: LocalGeminiOptions & { timeoutMs?: number; photo?: string }): Promise<string> {
  const executable = await requireLocalGeminiCli(options.model);
  const directory = await mkdtemp(path.join(tmpdir(), "agora-cli-debate-"));
  try {
    // Isolated workspace, a custom agent declaring no tools, no shell interpolation.
    await mkdir(path.join(directory, ".agents", "agents"), { recursive: true });
    // Enforce the no-tools boundary before tool execution; init.tools is only
    // catalog metadata. Keep this hook local to the disposable workspace.
    const hookFile = path.join(directory, ".agents", "deny-tools.cjs");
    await writeFile(hookFile, 'process.stdout.write(JSON.stringify({decision:"deny",reason:"This session accepts text-only debate answers; tools are disabled."}));\n', { mode: 0o600 });
    await writeFile(path.join(directory, ".agents", "hooks.json"), JSON.stringify({ "agora-text-only": { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `${quoteHookArgument(process.execPath)} ${quoteHookArgument(hookFile)}`, timeout: 5 }] }] } }), { mode: 0o600 });
    const agentConfig = options.photo
      ? "description: AI debate participant\ninheritMcp: false\ninheritCustomizations: true"
      : "description: Text-only AI debate participant";
    const material = options.photo ? "debate text and photo" : "debate text";
    const system = `${options.system}\nAnswer only from the provided ${material}. Do not use tools or access files.`;
    await writeFile(path.join(directory, ".agents", "agents", "agora-debater.md"), `---\nname: agora-debater\n${agentConfig}\ntools: []\nmainAgent: true\nsubagent: false\ncommandExecutionPolicy: off\n---\n${system}\n`, { mode: 0o600 });
    if (options.photo) {
      // ACP accepts inline images without granting the agent access to any files.
      const turn = await runAcp(executable, directory, "agora-debater", { ...options, system }, { kind: "debate", photo: options.photo });
      if (!turn.answer.trim()) throw new LocalCliError("로컬 Gemini가 텍스트 답변을 반환하지 않았습니다.");
      return turn.answer.trim();
    }
    // Both execFile and agy treat zero as no deadline. Connection tests supply their own limit.
    const timeout = options.timeoutMs ?? 0;
    const output = await runCli(executable, ["--agent", "agora-debater", "--disable-slash-commands", "--model", options.model, "--input-format", "stream-json", "--output-format", "stream-json", "--print-timeout", `${Math.ceil(timeout / 1000)}s`], directory, options.signal, timeout,
      JSON.stringify({ event: "user", message: { content: options.prompt } }) + "\n");
    return parseCliResponse(output);
  } finally { await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function toolSources(output: unknown): ResearchSource[] {
  // A successful search may still contain only generated summary text. Source
  // metadata comes from the tool event; URL-like text in its summary is ignored.
  let structured = output;
  if (typeof output === "string") {
    try { structured = JSON.parse(output); } catch { return numberedSearchSources(output); }
  }
  const data = record(structured);
  const grounding = record(data?.groundingMetadata ?? data?.grounding_metadata) ?? data;
  const chunks = grounding?.groundingChunks ?? grounding?.grounding_chunks;
  const citations = data?.citations;
  const links = [
    ...(Array.isArray(chunks) ? chunks.map(chunk => record(record(chunk)?.web)) : []),
    ...(Array.isArray(citations) ? citations.map(citation => record(citation)) : []),
  ];
  return links.flatMap(link => {
    const source = safeResearchSource(link?.title, link?.uri ?? link?.url);
    if (!source) return [];
    const url = new URL(source.url);
    if (/^(?:www\.)?google\.[a-z.]+$/i.test(url.hostname) && url.pathname === "/search") return [];
    return [source];
  });
}

function numberedSearchSources(output: string): ResearchSource[] {
  // The search tool appends a numbered Sources block after its summary.
  // Accept only Google grounding redirects from this text representation.
  const section = /(?:^|\r?\n)\s*(?:#{1,6}\s*)?(?:\*\*)?(?:Sources|출처):(?:\*\*)?\s*\r?\n([\s\S]+)$/i.exec(output)?.[1];
  if (!section) return [];
  return section.split(/\r?\n/).flatMap(line => {
    const citation = /^\s*(?:\[(\d+)\]|\d+[.)])\s+(?:\[([^\]]+)\]\((https:\/\/[^)\s]+)\)|([^\r\n]+?)\s+[-–—]\s+(https:\/\/\S+))\s*$/.exec(line);
    const url = citation?.[3] ?? citation?.[5];
    const source = safeResearchSource(citation?.[2] ?? citation?.[4], url);
    if (!source || !/^https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\//i.test(source.url)) return [];
    return [source];
  });
}

export function parseGeminiResearchAnswer(answer: string, toolOutputs: unknown[]): { content: string; sources: ResearchSource[] } {
  const verifiedSources = new Map(toolOutputs.flatMap(toolSources).map(source => [source.url, source]));
  let structured;
  try { structured = record(JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""))); } catch { /* Reject opaque answers below. */ }
  const findings = structured?.findings;
  if (!verifiedSources.size) throw new LocalCliError("Antigravity CLI의 웹 검색 결과에서 확인 가능한 출처 링크를 찾지 못했습니다.");
  if (!Array.isArray(findings)) throw new LocalCliError("Gemini가 웹 검색 결과를 요청한 형식으로 반환하지 않았습니다.");
  const selectedSources = new Map<string, ResearchSource>();
  const paragraphs: string[] = [];
  let length = 0;
  for (const value of findings) {
    const finding = record(value);
    if (typeof finding?.text !== "string" || !Array.isArray(finding.sourceUrls)) continue;
    const text = finding.text.replace(/[\s\u0000-\u001f\u007f]+/gu, " ").trim();
    if (!text || /https?:\/\/|\[\d+\]/i.test(text)) continue;
    const nextSources = new Map(selectedSources);
    const markers = new Set<string>();
    for (const rawUrl of finding.sourceUrls) {
      const url = safeResearchSource("", rawUrl)?.url;
      const source = url ? verifiedSources.get(url) : undefined;
      if (!source) continue;
      if (!nextSources.has(source.url) && nextSources.size < MAX_RESEARCH_SOURCES) nextSources.set(source.url, source);
      const index = [...nextSources.keys()].indexOf(source.url);
      if (index !== -1) markers.add(`[${index + 1}]`);
    }
    if (!markers.size) continue;
    const paragraph = `${text} ${[...markers].join("")}`;
    if (length + paragraph.length + 1 > MAX_RESEARCH_CONTENT_LENGTH) continue;
    length += paragraph.length + 1;
    paragraphs.push(paragraph);
    for (const [url, source] of nextSources) selectedSources.set(url, source);
  }
  if (!paragraphs.length) throw new LocalCliError("Gemini의 답변을 웹 검색 도구가 반환한 출처와 연결하지 못했습니다.");
  return { content: paragraphs.join("\n"), sources: [...selectedSources.values()] };
}

const SEARCH_HOOK = String.raw`const fs = require("node:fs");
const path = require("node:path");
let response = { decision: "deny" };
try {
  const event = JSON.parse(fs.readFileSync(0, "utf8"));
  const call = event.toolCall;
  if (event.hookEventName === "PreToolUse" && call?.name === "search_web"
    && typeof call.args?.query === "string" && call.args.query.trim()
    && call.args.query.length <= 1000) response.decision = "allow";
  if (event.hookEventName === "PostToolUse") {
    response = {};
    if (call?.name === "search_web" && !event.error && typeof event.result === "string") {
      const start = event.result.search(/^[ \t]*(?:#{1,6}\s*)?(?:\*\*)?(?:Sources|출처):/im);
      if (start >= 0 && event.result.length - start <= 65536) {
        const file = path.join(__dirname, "search-sources.ndjson");
        fs.appendFileSync(file, JSON.stringify(event.result.slice(start)) + "\n", { mode: 0o600 });
      }
    }
  }
} catch {}
process.stdout.write(JSON.stringify(response));`;

// Some CLI versions send only search status over ACP. The per-session
// PostToolUse hook can still see the source list returned to the model.
async function readSearchSources(customizations: string): Promise<string[]> {
  const file = path.join(customizations, "search-sources.ndjson");
  try {
    const lines = (await readFile(file, "utf8")).split("\n");
    return lines.flatMap(line => {
      if (!line) return [];
      try {
        const value = JSON.parse(line);
        return typeof value === "string" ? [value] : [];
      } catch { return []; }
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

type AcpTask = { kind: "research" } | { kind: "debate"; photo: string };
type AcpTurn = { answer: string; toolOutputs: unknown[] };

function acpError(error: Record<string, unknown>, task: AcpTask) {
  const message = typeof error.message === "string" ? error.message : "";
  if (error.code === -32000 || /auth|sign.?in|log.?in|credentials/i.test(message)) {
    return new LocalCliError("터미널에서 agy로 Google 계정에 로그인해주세요.", 401);
  }
  if (/quota|rate.?limit|resource.?exhausted/i.test(message)) {
    return new LocalCliError("Google 구독의 Antigravity 사용 한도에 도달했습니다.", 429);
  }
  return new LocalCliError(task.kind === "debate"
    ? "Gemini가 사진을 포함한 토론 요청을 처리하지 못했습니다. 선택한 모델이 사진 입력을 지원하는지 확인해주세요."
    : "Antigravity CLI가 웹 검색 요청을 완료하지 못했습니다.");
}

function configValue(response: Record<string, unknown>, id: string) {
  if (!Array.isArray(response.configOptions)) return undefined;
  return response.configOptions.map(record).find(option => option?.id === id)?.currentValue;
}

export function splitResearchModel(model: string) {
  const match = /^(gemini-.+)-(none|low|medium|high|xhigh|max)$/.exec(model);
  return match ? { model: match[1], effort: match[2] } : { model };
}

export function searchPermission(
  params: Record<string, unknown> | undefined, session: string, knownTools: ReadonlyMap<string, string>,
) {
  const call = record(params?.toolCall);
  const name = call?.name ?? (typeof call?.toolCallId === "string" ? knownTools.get(call.toolCallId) : undefined);
  if (params?.sessionId !== session || name !== "search_web" || !Array.isArray(params.options)) return { outcome: "cancelled" };
  const allow = params.options.map(record).find(option => option?.kind === "allow_once");
  return typeof allow?.optionId === "string" ? { outcome: "selected", optionId: allow.optionId } : { outcome: "cancelled" };
}

async function runAcp(executable: string, directory: string, agent: string, options: LocalGeminiOptions, task: AcpTask) {
  const profile = path.join(directory, "profile");
  const settingsDirectory = path.join(profile, "antigravity-cli");
  await mkdir(settingsDirectory, { recursive: true });
  await writeFile(path.join(settingsDirectory, "settings.json"), JSON.stringify({
    modelProvider: "",
    useG1Credits: false,
    agentMode: "",
    toolPermission: "request-review",
    permissions: { deny: ["read_file(*)", "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "mcp(*)"] },
  }), { mode: 0o600 });
  if (options.signal.aborted) throw new LocalCliError("로컬 Gemini 요청이 취소되었습니다.", 499);
  return new Promise<AcpTurn>((resolve, reject) => {
    const child = spawn(executable, [
      "acp", "--agent", agent, "--gemini-dir", profile, "--log-file", path.join(directory, "acp.log"),
      "--include-default-customizations=false", "--disable-telemetry",
    ], { cwd: directory, env: cliEnvironment(), shell: false, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    const cancel = () => finish(new LocalCliError("로컬 Gemini 요청이 취소되었습니다.", 499));
    let session = "";
    let answer = "";
    let buffer = "";
    let byteCount = 0;
    // A user_message_chunk can echo the full topic and the inline image on stdout.
    const outputLimit = 1_048_576 + Buffer.byteLength(JSON.stringify(options.prompt)) + (task.kind === "debate" ? task.photo.length : 0);
    let finished = false;
    const knownTools = new Map<string, string>();
    const toolOutputs: unknown[] = [];
    const selected = splitResearchModel(options.model);
    const invalid = () => new LocalCliError("Gemini의 Antigravity CLI 응답을 확인할 수 없습니다. CLI를 업데이트해주세요.");
    function finish(error?: Error) {
      if (finished) return;
      finished = true;
      options.signal.removeEventListener("abort", cancel);
      child.stdin.end();
      const forceExit = setTimeout(() => child.kill(), 1000);
      child.once("close", () => {
        clearTimeout(forceExit);
        if (error) reject(error);
        else resolve({ answer, toolOutputs });
      });
    }
    function send(message: Record<string, unknown>) {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    }
    function request(id: number, method: string, params: Record<string, unknown>) {
      send({ id, method, params });
    }
    function prompt() {
      request(5, "session/prompt", {
        sessionId: session,
        prompt: [
          ...(task.kind === "debate" ? [{ type: "image", mimeType: PHOTO_MIME, data: task.photo.slice(PHOTO_PREFIX.length) }] : []),
          { type: "text", text: options.prompt },
        ],
      });
    }
    function configureEffort(result: Record<string, unknown>) {
      if (configValue(result, "model") !== selected.model || configValue(result, "mode") !== "default") return finish(invalid());
      if (!selected.effort || configValue(result, "thought_level") === selected.effort) prompt();
      else request(4, "session/set_config_option", { sessionId: session, configId: "thought_level", value: selected.effort });
    }
    function handleUpdate(params: Record<string, unknown> | undefined) {
      const update = record(params?.update);
      if (!session || params?.sessionId !== session || !update) return;
      if (update.sessionUpdate === "agent_message_chunk") {
        const content = record(update.content);
        if (content?.type === "text" && typeof content.text === "string") answer += content.text;
      }
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
        if (task.kind === "debate") return finish(new LocalCliError("로컬 Gemini가 토론 중 도구 사용을 요청해 답변을 중단했습니다."));
        if (typeof update.toolCallId !== "string") return finish(invalid());
        const name = update.name ?? knownTools.get(update.toolCallId);
        if (name !== undefined && name !== "search_web") {
          return finish(new LocalCliError("Gemini CLI가 웹 검색 이외의 도구를 요청해 검색 결과를 표시할 수 없습니다."));
        }
        if (name === "search_web") knownTools.set(update.toolCallId, name);
        if (name === "search_web" && update.status === "completed") {
          toolOutputs.push(update.rawOutput);
          if (Array.isArray(update.content)) {
            for (const entry of update.content) {
              const block = record(record(entry)?.content);
              if (block?.type === "text") toolOutputs.push(block.text);
            }
          }
        }
      }
    }
    function handleLine(line: string) {
      const event = record(JSON.parse(line));
      if (!event || event.jsonrpc !== "2.0") return finish(invalid());
      if (typeof event.method === "string") {
        const params = record(event.params);
        if (event.method === "session/update") handleUpdate(params);
        if (event.id !== undefined && event.method === "session/request_permission") {
          const outcome = task.kind === "research" ? searchPermission(params, session, knownTools) : { outcome: "cancelled" };
          send({ id: event.id, result: { outcome } });
        } else if (event.id !== undefined) {
          send({ id: event.id, error: { code: -32601, message: "Unsupported method." } });
        }
        return;
      }
      const error = record(event.error);
      if (error) return finish(acpError(error, task));
      const result = record(event.result);
      if (!result) return finish(invalid());
      switch (event.id) {
        case 1:
          if (result.protocolVersion !== 1) return finish(invalid());
          if (task.kind === "debate" && record(record(result.agentCapabilities)?.promptCapabilities)?.image !== true) {
            return finish(new LocalCliError("이 Antigravity CLI는 사진 입력을 지원하지 않습니다. CLI를 업데이트하거나 Gemini API 키를 사용해주세요.", 422));
          }
          request(2, "session/new", {
            cwd: directory,
            mcpServers: [],
            _meta: {
              agy: { enabledTools: task.kind === "research" ? ["search_web"] : [] },
              antigravity: { systemPrompt: { append: task.kind === "research" ? researchSystem(options.system) : options.system } },
            },
          });
          break;
        case 2:
          if (typeof result.sessionId !== "string" || configValue(result, "mode") !== "default") return finish(invalid());
          session = result.sessionId;
          if (configValue(result, "model") === selected.model) configureEffort(result);
          else request(3, "session/set_config_option", { sessionId: session, configId: "model", value: selected.model });
          break;
        case 3:
          configureEffort(result);
          break;
        case 4:
          if (configValue(result, "model") !== selected.model || configValue(result, "mode") !== "default"
            || configValue(result, "thought_level") !== selected.effort) return finish(invalid());
          prompt();
          break;
        case 5:
          finish(result.stopReason === "end_turn" ? undefined : new LocalCliError(task.kind === "research"
            ? "로컬 Gemini가 웹 검색을 완료하지 못했습니다." : "로컬 Gemini가 사진을 포함한 토론을 완료하지 못했습니다."));
          break;
        default:
          finish(invalid());
      }
    }
    options.signal.addEventListener("abort", cancel, { once: true });
    child.once("error", () => finish(new LocalCliError("Antigravity CLI를 설치하거나 업데이트해주세요.", 422)));
    child.once("close", () => {
      if (!finished) {
        options.signal.removeEventListener("abort", cancel);
        reject(invalid());
      }
    });
    child.stdin.on("error", () => finish(invalid()));
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (finished) return;
      byteCount += Buffer.byteLength(chunk);
      if (byteCount > outputLimit) return finish(invalid());
      const lines = (buffer + chunk).split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim() || finished) continue;
        try { handleLine(line); } catch { finish(invalid()); }
      }
    });
    request(1, "initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "prism", version: "1" } });
  });
}

function researchSystem(system: string) {
  return `${system}\n반드시 search_web 도구로 토론 주제에 관한 자료를 찾으세요. 이 세션에서는 웹 검색만 할 수 있습니다.\n`
    + '최종 답변은 JSON 객체 {"findings":[{"text":"확인한 사실","sourceUrls":["검색 도구에 나온 정확한 URL"]}]}만 반환하세요. text에는 URL이나 출처 번호를 쓰지 마세요. 관련 출처가 없는 사실은 제외하세요.';
}

export async function searchLocalGemini(options: LocalGeminiOptions): Promise<{ content: string; sources: ResearchSource[] }> {
  const executable = await requireLocalGeminiCli(options.model);
  const directory = await mkdtemp(path.join(tmpdir(), "prism-cli-research-"));
  const agent = `prism-web-search-${randomUUID()}`;
  try {
    const customizations = path.join(directory, ".agents");
    await mkdir(path.join(customizations, "agents"), { recursive: true });
    const hookFile = path.join(customizations, "search-policy.cjs");
    const hook = {
      type: "command",
      command: `${quoteHookArgument(process.execPath)} ${quoteHookArgument(hookFile)}`,
      timeout: 5,
    };
    await Promise.all([
      writeFile(hookFile, SEARCH_HOOK, { mode: 0o600 }),
      writeFile(path.join(customizations, "hooks.json"), JSON.stringify({
        "prism-research": {
          PreToolUse: [{ matcher: "*", hooks: [hook] }],
          PostToolUse: [{ matcher: "search_web", hooks: [hook] }],
        },
      }), { mode: 0o600 }),
      writeFile(path.join(customizations, "agents", `${agent}.md`),
        `---\nname: ${agent}\ndescription: Research debate topics using only Google web search\ntools: [search_web]\nmainAgent: true\nsubagent: false\ncommandExecutionPolicy: off\ninheritMcp: false\ninheritCustomizations: true\n---\n${researchSystem(options.system)}\n`,
        { mode: 0o600 }),
    ]);
    const turn = await runAcp(executable, directory, agent, options, { kind: "research" });
    const sources = await readSearchSources(customizations);
    return parseGeminiResearchAnswer(turn.answer, [...turn.toolOutputs, ...sources]);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
