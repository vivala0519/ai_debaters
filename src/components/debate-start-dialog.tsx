"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowRight, Check, LoaderCircle, Search, Settings2, X } from "lucide-react";
import { ProviderMark } from "@/components/brand";
import { PhotoPreview } from "@/components/debate-photo";
import type { DebateMode } from "@/lib/debate";
import type { DebateStartParticipant } from "@/lib/debate-start";
import { claudeEffortsFor, describeClaudeEffort } from "@/lib/claude-effort";
import { MAX_RESEARCH_TARGETS, parseResearchTargets, researchTargetsError, suggestResearchTargets } from "@/lib/research-targets";
import "./debate-start-dialog.css";

interface DebateStartDialogProps {
  open: boolean;
  loading: boolean;
  error: string;
  mode: DebateMode;
  topic: string;
  photo?: string;
  research: boolean;
  geminiPlan: boolean;
  participants: readonly DebateStartParticipant[];
  onClose: () => void;
  onConfirm: (targets: string[]) => void;
  onRetry: () => void;
}

export function DebateStartDialog({ open, loading, error, mode, topic, photo, research, geminiPlan, participants, onClose, onConfirm, onRetry }: DebateStartDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const backdropPointerRef = useRef(false);
  const titleId = useId();
  const descriptionId = useId();
  const targetsId = useId();
  const [targetText, setTargetText] = useState("");
  const targets = research ? parseResearchTargets(targetText) : [];
  const targetError = researchTargetsError(targets);
  const settingsReady = !loading && !error && participants.length === 3 && participants.every(participant => participant.ready);
  const canConfirm = settingsReady && !targetError;

  useEffect(() => {
    setTargetText(open && research ? suggestResearchTargets(topic).join("\n") : "");
  }, [open, research, topic]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!open) {
      if (dialog.open) dialog.close();
      return;
    }

    const previousOverflow = document.body.style.overflow;
    const previousPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = "hidden";
    if (scrollbarWidth > 0) {
      document.body.style.paddingRight = `${parseFloat(window.getComputedStyle(document.body).paddingRight) + scrollbarWidth}px`;
    }
    if (!dialog.open) dialog.showModal();
    cancelRef.current?.focus({ preventScroll: true });
    dialog.scrollTop = 0;

    return () => {
      document.body.style.overflow = previousOverflow;
      document.body.style.paddingRight = previousPaddingRight;
      if (dialog.open) dialog.close();
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [open]);

  return <dialog
    ref={dialogRef}
    className="debate-start-dialog"
    aria-labelledby={titleId}
    aria-describedby={descriptionId}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClose={() => { if (open && dialogRef.current && !dialogRef.current.open) onClose(); }}
    onPointerDown={event => {
      const bounds = event.currentTarget.getBoundingClientRect();
      backdropPointerRef.current = event.target === event.currentTarget
        && (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom);
    }}
    onClick={event => {
      if (backdropPointerRef.current && event.target === event.currentTarget) onClose();
      backdropPointerRef.current = false;
    }}
  >
    <div className="debate-start-content">
      <header className="debate-start-heading">
        <div>
          <span className="debate-start-eyebrow">READY TO DISCUSS</span>
          <h2 id={titleId}>토론 시작 전 확인</h2>
        </div>
        <button type="button" className="debate-start-close" onClick={onClose} aria-label="토론 시작 확인 닫기"><X size={20} aria-hidden="true"/></button>
      </header>
      <p id={descriptionId} className="debate-start-description">각 AI의 연결 방식과 사용할 모델을 확인해주세요.</p>
      <div className="debate-start-topic">
        <span>{mode === "demo" ? "데모 토론" : "실시간 토론"}</span><strong>{topic}</strong>
        {photo && <div className="debate-photo-confirm">
          <PhotoPreview photo={photo}/>
          <p>세 AI에 매 라운드 사진을 보내므로 사용량이 늘어날 수 있습니다.
            {research && " 웹 검색에는 입력한 글만 사용합니다."} 토론 기록에는 사진이 저장되지 않습니다.</p>
        </div>}
      </div>

      {research && <div className="debate-start-targets">
        <div>
          <label htmlFor={targetsId}><Search size={15} aria-hidden="true"/>검색 항목 (선택)</label>
          <span role="status">{targets.length ? `${targets.length}개 항목 × AI 3종` : "주제 전체"}</span>
        </div>
        <p id={`${targetsId}-hint`}>한 줄에 하나씩 최대 {MAX_RESEARCH_TARGETS}개까지 입력하세요. 비워 두면 각 AI가 주제 전체를 한 번씩 검색합니다.</p>
        <textarea id={targetsId} value={targetText} onChange={event => setTargetText(event.target.value)}
          rows={Math.max(2, Math.min(8, targets.length))} aria-invalid={!!targetError}
          aria-describedby={`${targetsId}-hint ${targetsId}-status`} />
        <p id={`${targetsId}-status`} role="status" className={targetError ? "is-invalid" : ""}>
          {targetError || (targets.length > 0 && "각 AI가 항목별로 검색하고, 출처가 없는 항목만 한 번 더 검색합니다. 항목 수와 재검색 횟수에 따라 시간과 사용량이 늘어납니다.")}
        </p>
      </div>}

      <div className="debate-start-participants" aria-busy={loading}>
        {participants.map(participant => <section key={participant.id} className="debate-start-participant" aria-label={`${participant.name} 설정`}>
          <div className="debate-start-provider">
            <ProviderMark id={participant.id}/>
            <div className="debate-start-provider-name"><h3>{participant.name}</h3><span className="debate-start-connection">{participant.connection}</span></div>
            <span className={`debate-start-readiness ${!loading && participant.ready ? "is-ready" : ""}`}>
              {loading ? <LoaderCircle className="debate-start-spinner" size={13} aria-hidden="true"/> : participant.ready ? <Check size={13} aria-hidden="true"/> : <AlertCircle size={13} aria-hidden="true"/>}
              {loading ? "확인 중" : participant.ready ? "준비됨" : "설정 필요"}
            </span>
          </div>
          <dl className="debate-start-model">
            <dt>사용 모델</dt><dd>{participant.model || (loading ? "모델 확인 중" : "모델 미설정")}</dd>
            {mode === "live" && participant.id === "claude" && claudeEffortsFor(participant.model).length > 0 && <>
              <dt>추론 수준</dt><dd>{describeClaudeEffort(participant.model, participant.claudeEffort, research)}</dd>
            </>}
          </dl>
        </section>)}
      </div>

      {loading && <p className="debate-start-status" role="status">최신 연결 설정을 확인하고 있습니다.</p>}
      {error && <div className="debate-start-error" role="alert"><p><AlertCircle size={16} aria-hidden="true"/>{error}</p><button type="button" onClick={onRetry} disabled={loading}>다시 확인</button></div>}
      {!loading && !error && !settingsReady && <p className="debate-start-status">설정이 필요한 AI를 연결한 뒤 다시 확인해주세요.</p>}
      {research && !loading && !error && <p className="debate-start-research">웹 검색과 토론에 각 플랜의 사용량이나 API 요금이 적용됩니다.{!geminiPlan && " Gemini API 검색은 결제가 설정된 프로젝트에서 사용할 수 있습니다."}</p>}
      {!research && <p className="debate-start-note">{mode === "demo" ? "데모 모드에서는 예시 응답을 사용하며 API나 플랜 사용량이 차감되지 않습니다." : "API 연결은 각 제공자의 API 사용량으로 처리됩니다. 플랜 연결 여부와 사용할 모델을 확인해주세요."}</p>}
      {mode === "live" && <p className="debate-start-note">
        Claude가 발언 중 출력 한도에 도달하면 한 번 더 요청하며 추가 요금이 발생할 수 있습니다.
        {participants.some(p => p.id === "claude" && claudeEffortsFor(p.model).includes("low")) && " 첫 답변이 비어 있으면 추론 수준을 Low로 설정해 재시도합니다."}
      </p>}
      <Link href="/settings" onClick={onClose} className="debate-start-settings"><Settings2 size={15} aria-hidden="true"/>연결 및 모델 설정 변경<ArrowRight size={14} aria-hidden="true"/></Link>
    </div>
    <footer className="debate-start-footer">
      <button ref={cancelRef} type="button" className="debate-start-cancel" onClick={onClose} autoFocus>취소</button>
      <button type="button" className="debate-start-confirm" onClick={() => { if (canConfirm) onConfirm(targets); }} disabled={!canConfirm}>{research ? "검색하고 토론 시작" : "확인하고 토론 시작"}<ArrowRight size={17} aria-hidden="true"/></button>
    </footer>
  </dialog>;
}
