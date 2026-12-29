"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import ReactMarkdown from "react-markdown";
import { ArrowDownToLine, ArrowRight, ArrowUpRight, Check, CheckCheck, ChevronRight, CircleHelp, Copy, FlaskConical, History, Layers3, Lightbulb, LoaderCircle, Menu, MessageSquare, MessageSquareText, RotateCcw, Settings2, Shuffle, Sparkles, Square, Trash2, X } from "lucide-react";
import { Sidebar } from "@/components/sidebar";
import { PrismSymbol, ProviderMark } from "@/components/brand";
import { PROVIDERS, type DebateEvent, type DebateMessage, type DebateMode, type DebateRound, type ProductResearch, type ProviderId, type ResearchItem } from "@/lib/debate";
import { summarizeResearchItems } from "@/lib/research";
import { debateMarkdown, readSettings, type SavedDebate } from "@/lib/client-store";
import { notifyDebateComplete } from "@/lib/pwa";
import { useDebateHistory } from "@/lib/use-debate-history";
import { useSiteUser } from "@/components/site-user-provider";
import { DebateStartDialog } from "@/components/debate-start-dialog";
import { PhotoPicker, PhotoPreview, useDebatePhoto } from "@/components/debate-photo";
import { ProductResearchResults } from "@/components/product-research";
import { prepareDebateStart, type DebateStartConfiguration, type PreparedDebateStart } from "@/lib/debate-start";
import type { DebateRequest } from "@/lib/debate";

type StartReview = {
  topic: string;
  photo?: string;
  position: string;
  mode: DebateMode;
  research: boolean;
  ownerId: string;
  scope: object;
  prepared: PreparedDebateStart | null;
  loading: boolean;
  error: string;
};

const EXAMPLES = [
  { category: "기술과 미래", topic: "AI는 인간의 창의성을 대체할 수 있을까?", position: "AI는 기존의 정보를 조합하는 데 뛰어나지만, 인간의 경험과 감정에서 나오는 창의성을 완전히 대체하기는 어렵다고 생각합니다." },
  { category: "일과 삶", topic: "주 4일 근무제, 지금 도입해야 할까?", position: "근무 시간보다 몰입과 성과가 중요합니다. 주 4일 근무제가 생산성과 삶의 질을 함께 높일 수 있다고 생각합니다." },
  { category: "사회와 가치", topic: "기본소득은 더 나은 사회를 만들 수 있을까?", position: "자동화 시대에는 누구나 최소한의 경제적 안정을 보장받아야 하며, 기본소득은 이를 위한 현실적인 대안이라고 생각합니다." },
  { category: "교육", topic: "학교에서 AI 활용을 적극 허용해야 할까?", position: "AI를 금지하기보다 비판적으로 활용하는 방법을 가르치는 것이 학생들의 미래 역량에 도움이 된다고 생각합니다." },
];
const ROUND_INFO = [
  { id: 1 as DebateRound, title: "독립 입론", en: "INDEPENDENT VIEWS", description: "같은 주제, 서로 다른 출발점", detail: "세 AI가 서로의 의견을 보지 않고\n독립적인 관점을 제시합니다.", icon: Lightbulb },
  { id: 2 as DebateRound, title: "상호 반박", en: "CROSS DEBATE", description: "생각이 부딪히며 깊어지는 순간", detail: "다른 두 AI의 입론을 읽고\n논리의 빈틈과 새로운 쟁점을 찾습니다.", icon: MessageSquareText },
  { id: 3 as DebateRound, title: "최종 입장", en: "REFINED PERSPECTIVES", description: "반박을 넘어, 더 단단한 생각으로", detail: "반박에 답하며 자신의 관점을\n다듬고 최종 입장을 정리합니다.", icon: CheckCheck },
];
const PREVIEW = [
  { id: "gpt", tag: "가능성에 주목", title: "창의성의 대체보다, 확장에 가깝습니다.", content: "AI는 새로운 조합과 아이디어를 빠르게 제안합니다. 하지만 무엇이 의미 있는지 판단하고 방향을 정하는 일에는 여전히 인간의 맥락이 필요합니다." },
  { id: "claude", tag: "본질을 되묻기", title: "결과물이 같아도, 창작의 의미는 다릅니다.", content: "창의성에는 결과물뿐 아니라 그것을 만든 경험과 의도가 담깁니다. AI가 표현을 재현하는 것과 인간의 창의성을 대체하는 것은 구분해야 합니다." },
  { id: "gemini", tag: "관점 넓히기", title: "‘대체할 수 있는가’라는 질문부터 바꿔볼까요?", content: "분야와 과업에 따라 답이 달라집니다. 반복적인 제작은 자동화되겠지만, 인간과 AI의 협업이 새로운 형태의 창의성을 만들 수도 있습니다." },
];

export default function StudioPage() {
  const user = useSiteUser();
  const [topic, setTopic] = useState("");
  const attachment = useDebatePhoto();
  const [resultPhoto, setResultPhoto] = useState<string>();
  const [position, setPosition] = useState("");
  const [mode, setMode] = useState<DebateMode>("live");
  const [researchEnabled, setResearchEnabled] = useState(false);
  const [researching, setResearching] = useState(false);
  const [researchFindings, setResearchFindings] = useState<ProductResearch[]>([]);
  const [researchProgress, setResearchProgress] = useState<Partial<Record<ProviderId, ResearchItem[]>>>({});
  const [mobileMenu, setMobileMenu] = useState(false);
  const historySync = useDebateHistory();
  const history = historySync.history;
  const [messages, setMessages] = useState<DebateMessage[]>([]);
  const [retryingId, setRetryingId] = useState<string>();
  const [activeRound, setActiveRound] = useState<DebateRound>(1);
  const [currentRound, setCurrentRound] = useState<DebateRound>(1);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SavedDebate | null>(null);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [historyNotice, setHistoryNotice] = useState("");
  const [liveReady, setLiveReady] = useState(false);
  const [connectionLoading, setConnectionLoading] = useState(true);
  const [connectionError, setConnectionError] = useState("");
  const [usesChatGptPlan, setUsesChatGptPlan] = useState(false);
  const [usesGeminiLocal, setUsesGeminiLocal] = useState(false);
  const [startReview, setStartReview] = useState<StartReview | null>(null);
  const [availableProviders, setAvailableProviders] = useState<ProviderId[]>([]);
  const [completedRounds, setCompletedRounds] = useState<number[]>([]);
  const [exampleOffset, setExampleOffset] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  const resultRef = useRef<HTMLElement>(null);
  const displayedResultId = useRef<string | undefined>(undefined);
  const historyRef = useRef<HTMLDialogElement>(null);
  const historyCloseRef = useRef<HTMLButtonElement>(null);
  const openedHistoryLink = useRef(false);
  const refreshConnectionsRef = useRef<() => void>(() => {});
  const connectionScopeRef = useRef<object | null>(null);
  const activeOwnerRef = useRef(user?.id);
  const startReviewRef = useRef<StartReview | null>(null);
  const reviewControllerRef = useRef<AbortController | null>(null);
  activeOwnerRef.current = user?.id;
  displayedResultId.current = result?.id;

  useEffect(() => {
    let disposed = false;
    let pending: AbortController | null = null;
    const scope = {}; connectionScopeRef.current = scope;
    attachment.clear(); setResultPhoto(undefined);
    setRunning(false); setResearching(false); setResearchFindings([]); setResearchProgress({}); setLiveReady(false); setAvailableProviders([]);
    startReviewRef.current = null; setStartReview(null);
    async function refresh() {
      if (disposed || pending || document.visibilityState === "hidden") return;
      if (!user?.id) { setConnectionLoading(false); setConnectionError("Google 계정으로 다시 로그인해주세요."); return; }
      const settings = readSettings();
      const usePlan = settings?.gptAuthMode === "chatgpt";
      const useLocal = settings?.geminiAuthMode === "antigravity";
      setUsesGeminiLocal(useLocal); setUsesChatGptPlan(usePlan);
      setConnectionLoading(true); setLiveReady(false);
      const controller = new AbortController(); pending = controller;
      try {
        const response = await fetch(useLocal ? "/api/debate?gemini=antigravity" : "/api/debate", {
          headers: { "X-Prism-Api-Key-Owner": user.id }, cache: "no-store", credentials: "same-origin",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "AI 연결 상태를 확인하지 못했습니다.");
        if (typeof data.apiKeys?.enabled !== "boolean" || !Array.isArray(data.apiKeys.configuredProviders) || !Array.isArray(data.availableProviders)) {
          throw new Error("AI 연결 상태를 확인하지 못했습니다. 새로고침 후 다시 시도해주세요.");
        }
        if (disposed) return;
        const isProvider = (id: unknown): id is ProviderId => PROVIDERS.some(provider => provider.id === id);
        const enteredIds = PROVIDERS.filter(provider => !(provider.id === "gpt" && usePlan) && !(provider.id === "gemini" && useLocal) && !!settings?.credentials[provider.id]?.trim()).map(provider => provider.id);
        let available: ProviderId[] = data.apiKeys.enabled
          ? data.apiKeys.configuredProviders.filter(isProvider)
          : [...new Set<ProviderId>([...data.availableProviders.filter(isProvider), ...enteredIds])];
        if (usePlan) { available = available.filter(id => id !== "gpt"); if (data.chatgptConnected) available.push("gpt"); }
        if (useLocal) { available = available.filter(id => id !== "gemini"); if (data.geminiLocalReady) available.push("gemini"); }
        setAvailableProviders(available); setLiveReady(PROVIDERS.every(provider => available.includes(provider.id))); setConnectionError("");
      } catch (err) {
        if (!disposed) {
          setLiveReady(false); setAvailableProviders([]);
          setConnectionError(err instanceof Error && !controller.signal.aborted ? err.message : "AI 연결 상태를 확인하지 못했습니다. 연결을 확인하고 다시 시도해주세요.");
        }
      } finally {
        if (pending === controller) pending = null;
        if (!disposed) setConnectionLoading(false);
      }
    }
    const refreshIfVisible = () => { void refresh(); };
    refreshConnectionsRef.current = refreshIfVisible;
    refreshIfVisible();
    const interval = setInterval(refreshIfVisible, 120_000);
    window.addEventListener("focus", refreshIfVisible);
    window.addEventListener("pageshow", refreshIfVisible);
    window.addEventListener("online", refreshIfVisible);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      disposed = true; pending?.abort(); controllerRef.current?.abort(); reviewControllerRef.current?.abort(); clearInterval(interval);
      startReviewRef.current = null;
      if (connectionScopeRef.current === scope) connectionScopeRef.current = null;
      refreshConnectionsRef.current = () => {};
      window.removeEventListener("focus", refreshIfVisible);
      window.removeEventListener("pageshow", refreshIfVisible);
      window.removeEventListener("online", refreshIfVisible);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, [user?.id]);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("history") === "1") historyRef.current?.showModal();
  }, []);

  useEffect(() => {
    if (openedHistoryLink.current || running) return;
    const id = new URLSearchParams(window.location.search).get("debate");
    const selected = history.find(debate => debate.id === id);
    if (selected) { openedHistoryLink.current = true; selectDebate(selected); }
  }, [history, running]);

  useEffect(() => { if (!toast) return; const id = setTimeout(() => setToast(""), 3300); return () => clearTimeout(id); }, [toast]);

  function notify(message: string) { setToast(message); }
  function newDebate() {
    if (running) return notify("진행 중인 토론을 먼저 중지해주세요.");
    closeStartReview(); attachment.clear(); setResultPhoto(undefined);
    setTopic(""); setPosition(""); setMode("live"); setMessages([]); setResult(null); setError(""); setCompletedRounds([]); setActiveRound(1); setCurrentRound(1); setMobileMenu(false);
    setResearchEnabled(false); setResearching(false); setResearchFindings([]); setResearchProgress({});
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function selectDebate(debate: SavedDebate) {
    if (running) return notify("진행 중인 토론을 먼저 중지해주세요.");
    closeStartReview(); attachment.clear(); setResultPhoto(undefined);
    setTopic(debate.topic); setPosition(debate.position); setMode(debate.mode); setMessages(debate.messages); setResult(debate); setError("");
    setResearchEnabled(!!debate.research?.length); setResearching(false); setResearchFindings(debate.research ?? []); setResearchProgress({});
    const rounds = ROUND_INFO.filter(r => PROVIDERS.every(p => debate.messages.some(m => m.round === r.id && m.providerId === p.id))).map(r => r.id);
    setCompletedRounds(rounds); const last = (Math.max(1, ...debate.messages.map(m => m.round))) as DebateRound;
    setActiveRound(last); setCurrentRound(last); historyRef.current?.close(); setMobileMenu(false);
    setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  }
  async function deleteDebate(debate: SavedDebate) {
    if (historySync.clearing || historySync.deletingId !== null || !window.confirm(`“${debate.topic}” 토론 기록을 삭제할까요?`)) return;
    const owner = activeOwnerRef.current;
    const dialog = historyRef.current;
    const fromDialog = dialog?.open;
    setHistoryNotice("");
    try {
      await historySync.remove(debate.id);
      if (activeOwnerRef.current !== owner) return;
      if (displayedResultId.current === debate.id) {
        setResultPhoto(undefined);
        setResult(null); setMessages([]); setResearchFindings([]); setResearchProgress({}); setCompletedRounds([]);
        setActiveRound(1); setCurrentRound(1);
      }
      if (fromDialog && dialog?.open) {
        setHistoryNotice("토론 기록을 삭제했습니다.");
        historyCloseRef.current?.focus();
      } else {
        notify("토론 기록을 삭제했습니다.");
      }
    } catch {
      if (activeOwnerRef.current !== owner) return;
      const message = "기록을 삭제하지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해주세요.";
      if (fromDialog && dialog?.open) setHistoryNotice(message);
      else notify(message);
    }
  }
  function fillExample(index: number) {
    if (running) return;
    attachment.clear();
    const example = EXAMPLES[index % EXAMPLES.length]; setTopic(example.topic); setPosition(example.position); setError("");
  }

  function closeStartReview() {
    reviewControllerRef.current?.abort(); reviewControllerRef.current = null;
    startReviewRef.current = null; setStartReview(null);
  }

  async function loadStartReview(review: StartReview) {
    reviewControllerRef.current?.abort();
    const controller = new AbortController(); reviewControllerRef.current = controller;
    const pending = { ...review, prepared: null, loading: true, error: "" };
    startReviewRef.current = pending; setStartReview(pending);
    const current = () => startReviewRef.current === pending && !controller.signal.aborted && activeOwnerRef.current === pending.ownerId && connectionScopeRef.current === pending.scope;
    try {
      const settings = readSettings();
      let configuration: DebateStartConfiguration;
      if (pending.mode === "demo") {
        configuration = { providers: [...PROVIDERS], availableProviders: [], missingProviders: [], liveAvailable: false, apiKeys: { enabled: false, configuredProviders: [] } };
      } else {
        const response = await fetch(settings?.geminiAuthMode === "antigravity" ? "/api/debate?gemini=antigravity" : "/api/debate", {
          headers: { "X-Prism-Api-Key-Owner": pending.ownerId }, cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "AI 연결 설정을 확인하지 못했습니다.");
        const isProvider = (id: unknown): id is ProviderId => PROVIDERS.some(provider => provider.id === id);
        if (typeof data.apiKeys?.enabled !== "boolean" || !Array.isArray(data.apiKeys.configuredProviders) || !data.apiKeys.configuredProviders.every(isProvider)
          || !Array.isArray(data.availableProviders) || !data.availableProviders.every(isProvider)
          || !Array.isArray(data.providers) || !PROVIDERS.every(provider => data.providers.some((item: { id?: unknown; model?: unknown }) => item?.id === provider.id && typeof item.model === "string"))) {
          throw new Error("AI 연결 설정을 확인하지 못했습니다. 다시 확인해주세요.");
        }
        configuration = data;
      }
      const prepared = prepareDebateStart(pending.topic, pending.position, pending.mode, settings, configuration);
      if (pending.photo) prepared.request.photo = pending.photo;
      if (pending.research) prepared.request.research = true;
      if (!current()) return;
      const ready = { ...pending, prepared, loading: false };
      startReviewRef.current = ready; setStartReview(ready);
    } catch (err) {
      if (!current()) return;
      const failed = { ...pending, loading: false, error: err instanceof Error && !["TypeError", "SyntaxError", "TimeoutError"].includes(err.name) ? err.message : "AI 연결 설정을 불러오지 못했습니다. 연결을 확인하고 다시 시도해주세요." };
      startReviewRef.current = failed; setStartReview(failed);
    } finally {
      if (reviewControllerRef.current === controller) reviewControllerRef.current = null;
    }
  }

  function reviewDebate() {
    if (controllerRef.current || running || startReviewRef.current || attachment.processing || attachment.error) return;
    if (historySync.clearing) { notify("기록 삭제가 끝난 뒤 시작해주세요."); return; }
    const ownerId = user?.id;
    const scope = connectionScopeRef.current;
    if (!ownerId || !scope) { setError("Google 계정으로 다시 로그인해주세요."); return; }
    const inputTopic = topic.trim();
    if (!inputTopic) { setError("토론 주제를 입력해주세요."); return; }
    setError("");
    void loadStartReview({ topic: inputTopic, photo: mode === "live" ? attachment.photo : undefined, position: position.trim(), mode, research: mode === "live" && researchEnabled, ownerId, scope, prepared: null, loading: true, error: "" });
  }

  function confirmDebate(targets: string[]) {
    const review = startReviewRef.current;
    if (!review?.prepared?.ready || review.loading || review.error || controllerRef.current) return;
    if (activeOwnerRef.current !== review.ownerId || connectionScopeRef.current !== review.scope) {
      closeStartReview(); setError("로그인 계정이 변경되었습니다. 페이지를 새로고침해주세요."); return;
    }
    closeStartReview();
    const request = review.prepared.request;
    void startDebate(request.research && targets.length ? { ...request, researchTargets: targets } : request, review.ownerId, review.scope);
  }

  async function startDebate(input: DebateRequest, ownerId: string, scope: object) {
    if (controllerRef.current || activeOwnerRef.current !== ownerId || connectionScopeRef.current !== scope) return;
    const stillCurrent = () => activeOwnerRef.current === ownerId && connectionScopeRef.current === scope;
    if (historySync.clearing) { notify("기록 삭제가 끝난 뒤 시작해주세요."); return; }
    const inputTopic = input.topic; const inputPosition = input.position; const selectedMode = input.mode;
    setTopic(inputTopic); setPosition(inputPosition); setMode(selectedMode);
    setResultPhoto(input.photo);
    setMessages([]); setResult(null); setError(""); setRunning(true); setActiveRound(1); setCurrentRound(1); setCompletedRounds([]);
    setResearching(input.research === true); setResearchFindings([]); setResearchProgress({});
    const controller = new AbortController(); controllerRef.current = controller;
    let debateId = crypto.randomUUID() as string; let status: SavedDebate["status"] = "error"; let receivedComplete = false;
    const collected = new Map<string, DebateMessage>();
    const findings = new Map<ProviderId, ProductResearch>();
    let progress: Partial<Record<ProviderId, ResearchItem[]>> = {};
    const createdAt = new Date().toISOString();
    setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 150);
    function onEvent(event: DebateEvent) {
      if (!stillCurrent()) return;
      if (event.type === "start") debateId = event.debateId;
      if (event.type === "research-start") {
        setResearching(true);
        if (event.targets?.length) {
          const items: ResearchItem[] = event.targets.map(target => ({ target, status: "pending" }));
          progress = { gpt: items, claude: items, gemini: items };
          setResearchProgress(progress);
        }
      }
      if (event.type === "research-progress") {
        const { providerId, item } = event;
        const items = progress[providerId]?.map(previous => previous.target === item.target ? item : previous);
        progress = { ...progress, [providerId]: items };
        setResearchProgress(progress);
      }
      if (event.type === "research-result") {
        findings.set(event.finding.providerId, event.finding);
        setResearchFindings([...findings.values()]);
      }
      if (event.type === "round-start") { setResearching(false); setCurrentRound(event.round); setActiveRound(event.round); }
      if (event.type === "message-retry" || event.type === "message") {
        // Keep the first text if the user stops. A completed retry replaces it in place.
        const { message } = event;
        collected.set(message.id, message);
        setMessages([...collected.values()]);
        if (event.type === "message-retry") setRetryingId(message.id);
        else setRetryingId(id => id === message.id ? undefined : id);
      }
      if (event.type === "round-complete") setCompletedRounds(prev => [...prev, event.round]);
      if (event.type === "complete") { receivedComplete = true; status = event.hasErrors ? "error" : "complete"; }
      if (event.type === "error") throw new Error(event.message);
    }
    try {
      // Execute the same models and connection modes that the user reviewed.
      const response = await fetch("/api/debate", { method: "POST", headers: { "Content-Type": "application/json", "X-Prism-Api-Key-Owner": ownerId }, body: JSON.stringify(input), signal: controller.signal });
      if (!stillCurrent()) { await response.body?.cancel(); return; }
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        if (response.status === 413) throw new Error(data.error || "전송할 내용이 너무 큽니다. 주제나 첨부 사진의 크기를 줄여주세요.");
        refreshConnectionsRef.current();
        throw new Error(data.error || "토론 요청을 처리하지 못했습니다. 잠시 후 다시 시도해주세요.");
      }
      if (!response.body) throw new Error("응답 스트림을 열 수 없습니다.");
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (!stillCurrent()) { await reader.cancel(); return; }
        buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split("\n"); buffer = lines.pop() || "";
        for (const line of lines) if (line.trim()) onEvent(JSON.parse(line));
        if (done) break;
      }
      if (buffer.trim()) onEvent(JSON.parse(buffer));
      if (!receivedComplete) throw new Error("연결이 일찍 종료되었습니다. 저장할 수 있는 발언과 웹 검색 결과는 기록에 남습니다.");
      if (status === "error") setError("일부 웹 검색이나 발언을 완료하지 못했습니다. 각 카드의 안내를 확인해주세요.");
    } catch (err) {
      if (!stillCurrent()) return;
      if (controller.signal.aborted) { status = "stopped"; notify("토론을 중지했습니다. 저장할 수 있는 발언과 웹 검색 결과는 기록에 남습니다."); }
      else setError(err instanceof Error ? err.message : "토론 중 오류가 발생했습니다.");
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
      if (stillCurrent()) {
        setRunning(false); setResearching(false); setRetryingId(undefined);
        const savedFindings = PROVIDERS.flatMap(provider => {
          if (provider.id === "gemini") return [];
          const finding = findings.get(provider.id);
          if (finding) return [finding];
          const items = progress[provider.id];
          return items?.some(item => item.status === "verified") ? [summarizeResearchItems(provider.id, items)] : [];
        });
        const debate: SavedDebate = { id: debateId, topic: inputTopic, position: inputPosition, mode: selectedMode, createdAt, messages: [...collected.values()], status, ...(savedFindings.length ? { research: savedFindings } : {}) };
        setResult(debate);
        if (collected.size || savedFindings.some(finding => finding.status === "complete")) {
          void historySync.save(debate).catch(() => notify("기록 동기화를 완료하지 못했습니다. 기록 창에서 상태를 확인해주세요."));
        }
        if (receivedComplete && debate.status === "complete") void notifyDebateComplete(inputTopic, debateId);
      }
    }
  }

  async function copyAll() {
    if (!result) return;
    try { await navigator.clipboard.writeText(debateMarkdown(result)); notify("토론 내용을 복사했습니다."); } catch { notify("복사 권한이 없습니다. 내보내기를 이용해주세요."); }
  }
  function exportDebate() {
    if (!result) return;
    const url = URL.createObjectURL(new Blob([debateMarkdown(result)], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = `prism-${result.topic.replace(/[<>:"/\\|?*\r\n]/g, "").slice(0, 55)}.md`; a.click(); URL.revokeObjectURL(url); notify("Markdown 파일을 내보냈습니다.");
  }
  const hasResults = running || !!result;
  const hasExportableResults = messages.length > 0 || !!result?.research?.some(finding => finding.status === "complete");

  return <div className="app-shell">
    <Sidebar history={history} onNew={newDebate} onHistory={() => { setMobileMenu(false); setHistoryNotice(""); historyRef.current?.showModal(); void historySync.refresh().catch(() => {}); }}
      onSelect={selectDebate} onDelete={debate => void deleteDebate(debate)} deletingId={historySync.deletingId}
      deleteDisabled={historySync.clearing || historySync.deletingId !== null} open={mobileMenu} onClose={() => setMobileMenu(false)}/>
    <main className="main-shell" inert={mobileMenu || undefined}>
      <header className="topbar"><div className="breadcrumb"><button className="icon-button mobile-menu" onClick={() => setMobileMenu(true)} aria-label="메뉴 열기" aria-expanded={mobileMenu} aria-controls="main-sidebar"><Menu size={20}/></button><MessageSquare size={16}/><strong>토론 스튜디오</strong></div><div className="topbar-right"><Link className="icon-button" href="/settings" title="설정" aria-label="설정"><Settings2 size={18}/></Link></div></header>
      <div className="page-inner">
        <section className="hero"><div><div className="eyebrow"><span/>A SPACE FOR BETTER THINKING</div><h1>AI의 <span>시선</span></h1><p>서로 다른 AI의 생각이 만나, 당신의 관점이 더 깊어집니다.</p></div><div className="hero-symbol" aria-hidden="true"><PrismSymbol className="hero-prism"/></div></section>
        <div className="setup-grid">
          <form className="composer-card" onSubmit={e => { e.preventDefault(); reviewDebate(); }}>
            <div className="card-heading"><span className="heading-icon"><MessageSquareText size={18}/></span><span className="input-step">01 / START</span></div>
            <div className="topic-field">
              <div className="field-label-row">
                <label htmlFor="topic">토론 주제 <span>*</span></label>
                <span id="topic-count">{topic.length.toLocaleString("ko-KR")}자</span>
              </div>
              <textarea id="topic" rows={2} aria-describedby="topic-count" value={topic} onChange={e => setTopic(e.target.value)}
                onPaste={mode === "live" && !running ? attachment.paste : undefined}
                disabled={running} required autoComplete="off"/>
              {mode === "live" && <PhotoPicker attachment={attachment} disabled={running || !!startReview}/>}
            </div>
            <div className="position-field"><div className="field-label-row"><label htmlFor="position">나의 입론 (선택)</label></div><textarea id="position" placeholder="" value={position} onChange={e => setPosition(e.target.value)} maxLength={4000} disabled={running}/><span className="char-count">{position.length.toLocaleString()} / 4,000</span></div>
            {mode === "live" && <label className="product-research-option">
              <input type="checkbox" checked={researchEnabled} onChange={event => setResearchEnabled(event.target.checked)} disabled={running}/>
              <span><strong>웹 검색 사용</strong><small>각 AI가 자료를 찾아 출처를 표시합니다. 시작 전 확인 창에서 검색할 항목을 나눌 수 있습니다.</small></span>
            </label>}
            <div className="composer-footer">{running ? <button className="stop-button" type="button" onClick={() => controllerRef.current?.abort()}><Square size={13}/>토론 중지</button> : <button className="primary-button" type="submit" disabled={attachment.processing || !!attachment.error}>토론 시작하기<ArrowUpRight size={17}/></button>}</div>
          </form>
          <aside className="participants-card"><div className="panel-heading"><h2>토론 패널</h2><span>3 PARTICIPANTS</span></div><div className="provider-list">{PROVIDERS.map(provider => <div className="provider-row" key={provider.id}><ProviderMark id={provider.id}/><div className="provider-info"><strong>{provider.name}<span>{provider.company}</span></strong><p>{{ gpt: "논리적 분석과 균형 잡힌 시각", claude: "깊이 있는 사고와 섬세한 해석", gemini: "다각적 탐색과 새로운 연결" }[provider.id]}</p></div><span className="participant-status" title={mode === "demo" ? "데모 패널" : availableProviders.includes(provider.id) ? "연결 설정됨" : "연결 설정 필요"}><span/></span></div>)}</div><div className="panel-note"><span className="note-stars"><Sparkles size={17}/></span></div></aside>
        </div>
        {mode === "live" && !liveReady && <div className="inline-notice" role="status"><Settings2 size={16}/><span>{connectionError || (connectionLoading ? "AI 연결 상태를 확인하고 있습니다." : "실제 토론을 시작하려면 GPT·Claude·Gemini 연결 설정이 필요합니다.")}</span>{connectionError && <button type="button" className="text-button" disabled={connectionLoading} onClick={() => refreshConnectionsRef.current()}><RotateCcw size={13}/>다시 시도</button>}<Link href="/settings">설정하러 가기<ArrowUpRight size={13}/></Link></div>}
        {error && <div className="error-notice" role="alert"><span>{error}</span><button className="icon-button" onClick={() => setError("")} aria-label="오류 닫기"><X size={16}/></button></div>}
        {(usesChatGptPlan || usesGeminiLocal) && mode === "live" && <div className="inline-notice"><Check size={15}/><span>GPT: {usesChatGptPlan ? "ChatGPT 플랜" : "API"} · Claude: API · Gemini: {usesGeminiLocal ? "로컬 Antigravity 플랜" : "API"} 사용량이 적용됩니다.</span><Link href="/settings">연결 관리<ArrowUpRight size={13}/></Link></div>}
        <section className="flow-section"><div className="section-heading"><div><h2>생각이 깊어지는 3개의 라운드<span className="subtle-dot">.</span></h2></div><span className="flow-count"><Layers3 size={14}/>3 rounds<span>·</span>9 perspectives</span></div><div className="round-flow">{ROUND_INFO.map((round, i) => <div key={round.id} className={`round-step ${hasResults && currentRound === round.id ? "current" : ""}`}><div className="round-step-top"><span className="round-number">0{round.id}</span><span className="round-en">{round.en}</span><round.icon size={20}/></div><h3>{round.title}</h3><p>{round.detail}</p>{i < 2 && <span className="step-connector"><ChevronRight size={15}/></span>}</div>)}</div></section>
        <section className="results-section" ref={resultRef}>
          <div className="section-heading">
            <div>
              <div className="result-title-row"><h2>{"생각이 오가는 현장"}<span
                  className="subtle-dot">.</span></h2><span
                  className={`small-badge ${running ? "is-running" : ""}`}>{running ? <><span className="pulse-dot"/>토론
                진행
                중</> : result ? result.status === "complete" ? "토론 완료" : result.status === "stopped" ? "중지됨" : "일부 응답 실패" : " "}</span>
              </div>
            </div>
            {hasResults && <div className="result-actions">
              <button className="icon-button" onClick={copyAll} disabled={running || !hasExportableResults} title="전체 복사"
                      aria-label="토론 전체 복사"><Copy size={16}/></button>
              <button className="secondary-button export-button" onClick={exportDebate}
                      disabled={running || !hasExportableResults}><ArrowDownToLine size={15}/>내보내기
              </button>
            </div>}</div>
          {hasResults ? <>
            <div className="debate-topic-strip">
              {resultPhoto ? <PhotoPreview photo={resultPhoto}/> : <span className="quote-symbol">“</span>}
              <strong>{result?.topic ?? topic}</strong><span
                className="small-badge">{result?.mode === "live" || (running && mode === "live") ? "LIVE AI" : "DEMO"}</span>
            </div>
            {(researching || researchFindings.length > 0 || Object.keys(researchProgress).length > 0) &&
              <ProductResearchResults findings={researchFindings} researching={researching} progress={researchProgress}/>}
            {!researching && (running || messages.length > 0) && <>
            <div className="round-tabs" role="tablist" aria-label="토론 라운드">{ROUND_INFO.map(round => <button
                id={`round-tab-${round.id}`} key={round.id} role="tab" aria-selected={activeRound === round.id}
                aria-controls="round-panel" className={activeRound === round.id ? "active" : ""}
                onClick={() => setActiveRound(round.id)}
                disabled={round.id > currentRound && !completedRounds.includes(round.id)}>
              <span>{completedRounds.includes(round.id) ?
                  <Check size={12}/> : `0${round.id}`}</span>{round.title}{running && currentRound === round.id &&
                <LoaderCircle size={12} className="spin"/>}</button>)}</div>
            <div id="round-panel" role="tabpanel" aria-labelledby={`round-tab-${activeRound}`}
                 className="opinion-grid">{PROVIDERS.map(provider => {
              const message = messages.find(m => m.providerId === provider.id && m.round === activeRound);
              const retrying = running && message && retryingId === message.id;
              const partial = message?.status === "error" && !!message.content;
              const label = !message ? (running && activeRound === currentRound ? "생각하는 중" : "대기 중")
                : retrying ? (partial ? "이어서 작성 중" : "다시 작성 중")
                : partial ? "미완성 답변" : message.status === "error" ? "응답 오류" : "발언 완료";
              return <article className={`opinion-card ${provider.id}`} key={provider.id}>
                <div className="opinion-header">
                  <ProviderMark id={provider.id} small/><strong>{provider.name}</strong><span role="status">{label}</span>
                </div>
                {message ? <>
                  {message.content && <div className="markdown-content"><ReactMarkdown>{message.content}</ReactMarkdown></div>}
                  {retrying ? <p className="opinion-retry">
                    <LoaderCircle className="spin" size={14}/>출력 한도에 도달해 한 번 더 요청했습니다.
                  </p> : partial ? <p className="opinion-partial">{message.error || "답변이 끝나기 전에 중단되었습니다."}</p>
                    : !message.content && <p className="markdown-content failed-message">{message.error || "응답을 받지 못했습니다."}</p>}
                </> :
                    <div className="thinking-state">{running && activeRound === currentRound ? <>
                      <div className="thinking-dots"><i/><i/><i/></div>
                      <strong>{ROUND_INFO[activeRound - 1].description}</strong><p>{provider.name}가 의견을 준비하고
                      있습니다.</p></> : <><MessageSquareText size={25}/><p>이 라운드의 발언을 기다리고 있습니다.</p></>}</div>}
                <div className="opinion-footer"><span className={`provider-color-dot ${provider.id}`}/>{activeRound}라운드
                  · {ROUND_INFO[activeRound - 1].title}{message?.content &&
                      <button className="icon-button" aria-label={`${provider.name} 발언 복사`} title="발언 복사"
                              onClick={async () => {
                                try {
                                  await navigator.clipboard.writeText(partial ? `[미완성 답변]\n${message.content}` : message.content);
                                  notify("발언을 복사했습니다.");
                                } catch {
                                  notify("복사하지 못했습니다.");
                                }
                              }}><Copy size={13}/></button>}</div>
              </article>;
            })}</div>
            </>}
            {result && <div className="completion-note"><CheckCheck
                size={17}/><span>{result.status === "complete" ? "서로 다른 관점이 당신의 다음 생각으로 이어지길 바랍니다." : "수신한 발언을 확인하거나 같은 주제로 토론을 다시 시작할 수 있습니다."}</span>
              <button className="text-button" onClick={reviewDebate} disabled={attachment.processing || !!attachment.error}><RotateCcw size={13}/>다시 토론하기</button>
            </div>}</> : <>
          </>}
        </section>
        <footer className="page-footer"><span>서로 다른 생각이 만나는 곳, <strong>prism.</strong></span><span>Powered by curiosity<span className="footer-star">✳</span></span></footer>
      </div>
    </main>
    <DebateStartDialog open={!!startReview} loading={startReview?.loading ?? false} error={startReview?.error || ""} mode={startReview?.mode || mode} topic={startReview?.topic || ""} research={startReview?.research ?? false} geminiPlan={startReview?.prepared?.request.geminiAuthMode === "antigravity"}
      photo={startReview?.photo} participants={startReview?.prepared?.participants || []} onClose={closeStartReview} onConfirm={confirmDebate}
      onRetry={() => { if (startReviewRef.current) void loadStartReview(startReviewRef.current); }}/>
    <dialog ref={historyRef} className="history-dialog" aria-labelledby="history-title">
      <div className="dialog-header"><div><span className="eyebrow">YOUR PERSPECTIVES</span><h2 id="history-title">나의 토론 기록</h2></div><button ref={historyCloseRef} className="icon-button" onClick={() => historyRef.current?.close()} aria-label="기록 닫기"><X size={20}/></button></div>
      <p className="dialog-description">{historySync.enabled ? "같은 Google 계정으로 로그인한 기기에서 최근 30개의 토론을 이어 볼 수 있습니다." : historySync.enabled === false ? "이 브라우저에 최근 30개의 토론이 저장됩니다." : "최근 토론과 계정 동기화 상태를 확인하고 있습니다."}</p>
      <div className={`history-sync-status ${historySync.error ? "is-error" : ""}`} role="status" aria-live="polite">
        <span>{historySync.deletingId !== null || historySync.clearing ? "기록을 삭제하고 있습니다." : historySync.error || historyNotice || (historySync.syncing ? "기록을 동기화하고 있습니다." : historySync.enabled ? "계정에 기록을 동기화했습니다." : "기기에 기록을 보관합니다.")}</span>
        <button type="button" className="text-button" disabled={historySync.syncing || historySync.clearing || historySync.deletingId !== null}
          onClick={() => { setHistoryNotice(""); void historySync.refresh().catch(() => {}); }}><RotateCcw size={13}/>{historySync.error ? "다시 시도" : "새로고침"}</button>
      </div>
      <div className="history-items">{history.length ? history.map(debate => <div className="history-row" key={debate.id}>
        <button type="button" className="history-entry" onClick={() => selectDebate(debate)}>
          <span className="history-entry-icon"><MessageSquareText size={19}/></span>
          <div><strong>{debate.topic}</strong><span>{new Date(debate.createdAt).toLocaleDateString("ko-KR")} · {debate.mode === "demo" ? "데모" : "실제 AI"} · {debate.messages.length}개의 발언</span></div>
          <ChevronRight size={17}/>
        </button>
        <button type="button" className="icon-button history-delete" title="기록 삭제" aria-label={`${debate.topic} 기록 삭제`}
          disabled={historySync.clearing || historySync.deletingId !== null} aria-busy={historySync.deletingId === debate.id || undefined}
          onClick={() => void deleteDebate(debate)}>
          {historySync.deletingId === debate.id ? <LoaderCircle size={17} className="spin"/> : <Trash2 size={17}/>}
        </button>
      </div>) : <div className="empty-history"><History size={32}/><h3>아직 토론 기록이 없어요.</h3><p>첫 토론을 시작하면 여기에 모아둘게요.</p></div>}</div>
      {!!history.length && <button className="clear-history" disabled={running || historySync.clearing || historySync.deletingId !== null} onClick={() => {
        setHistoryNotice("");
        void historySync.clear().then(() => setHistoryNotice("모든 토론 기록을 삭제했습니다.")).catch(() => setHistoryNotice("기록을 삭제하지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해주세요."));
      }}><Trash2 size={14}/>{historySync.clearing ? "기록 삭제 중" : "모든 기록 삭제"}</button>}
    </dialog>
    {toast && <div className="toast" role="status"><Check size={16}/>{toast}</div>}
  </div>;
}


