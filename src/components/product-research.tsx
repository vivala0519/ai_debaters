import { ArrowUpRight, ChevronDown, LoaderCircle, Search } from "lucide-react";
import { useState } from "react";
import { ProviderMark } from "@/components/brand";
import { PROVIDERS, type ProductResearch, type ProviderId, type ResearchItem } from "@/lib/debate";
import { safeResearchSource } from "@/lib/research";
import { GoogleSearchSuggestions } from "./google-search-suggestions";
import "./product-research.css";

type Evidence = Pick<ProductResearch, "content" | "sources" | "searchEntryPoint">;

function ResearchContent({ finding }: { finding: Evidence }) {
  const sources = finding.sources.map(value => safeResearchSource(value.title, value.url));
  return <>
    <div className="product-research-content">
      {finding.content.split(/(\[\d{1,3}\])/).map((part, index) => {
        const match = /^\[(\d{1,3})\]$/.exec(part);
        const source = match && sources[Number(match[1]) - 1];
        return source ? <a key={index} href={source.url} target="_blank" rel="noopener noreferrer" aria-label={`${part} ${source.title}`}>{part}</a> : part;
      })}
    </div>
    <h5>확인한 출처</h5>
    <ol className="product-research-sources">
      {sources.map((source, index) => source && <li key={index} value={index + 1}>
        <a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}<ArrowUpRight size={13} aria-hidden="true"/></a>
      </li>)}
    </ol>
  </>;
}

function GoogleResearchContent({ finding, showNotice = true }: { finding: Evidence; showNotice?: boolean }) {
  const [suggestionsReady, setSuggestionsReady] = useState<boolean | null>(null);
  return <>
    {suggestionsReady === true && <ResearchContent finding={finding}/>}
    <GoogleSearchSuggestions markup={finding.searchEntryPoint ?? ""} ready={suggestionsReady === true} onReady={setSuggestionsReady}/>
    {suggestionsReady === false && <p className="product-research-error">Google 추천 검색어를 표시할 수 없어 검색 결과를 열지 못했습니다.</p>}
    {showNotice && suggestionsReady === true && <p className="product-research-placeholder">Gemini 검색 결과는 현재 화면에서만 볼 수 있습니다.</p>}
  </>;
}

const itemLabels = {
  pending: "대기 중",
  searching: "검색 중",
  retrying: "재검색 중",
  verified: "출처 확인",
  unavailable: "확인 불가",
  stopped: "중지됨",
};

function ResearchItemRow({ item, researching }: { item: ResearchItem; researching: boolean }) {
  const status = researching || item.status === "verified" || item.status === "unavailable" ? item.status : "stopped";
  const label = <>
    <span className="research-item-target">{item.target}</span>
    <span className={`research-item-state is-${status}`}>{itemLabels[status]}</span>
  </>;
  let body;
  if (status === "verified" && item.content && item.sources?.length) {
    const finding = { content: item.content, sources: item.sources, searchEntryPoint: item.searchEntryPoint };
    body = item.searchEntryPoint ? <GoogleResearchContent finding={finding} showNotice={false}/> : <ResearchContent finding={finding}/>;
  } else if (status === "unavailable" && item.error) {
    body = <p className="product-research-placeholder">{item.error}</p>;
  }
  if (!body) return <div className="research-item-row">{label}</div>;
  return <details className="research-item-details">
    <summary className="research-item-row">{label}<ChevronDown size={15} aria-hidden="true"/></summary>
    {body}
  </details>;
}

function ResearchItems({ items, provider, researching }: { items: ResearchItem[]; provider: string; researching: boolean }) {
  const verified = items.filter(item => item.status === "verified").length;
  const unavailable = items.filter(item => item.status === "unavailable").length;
  const retrying = items.filter(item => item.status === "retrying").length;
  const finished = verified + unavailable === items.length;
  const state = finished ? (unavailable ? `${unavailable}개 확인 불가` : "검색 완료")
    : !researching ? "검색 중지" : retrying ? `${retrying}개 재검색 중` : "검색 중";
  return <>
    <div className="research-item-progress" role="status" aria-label={`${provider} 웹 검색`} aria-atomic="true">
      <strong>{verified}/{items.length} 확인</strong>
      <span>{state}</span>
    </div>
    <div className="research-item-meter" aria-hidden="true">
      <span style={{ width: `${verified / items.length * 100}%` }}/>
      <span style={{ width: `${unavailable / items.length * 100}%` }}/>
    </div>
    <ul className="research-item-list">
      {items.map(item => <li key={item.target}><ResearchItemRow item={item} researching={researching}/></li>)}
    </ul>
    {items.some(item => item.searchEntryPoint) && <p className="product-research-placeholder">Gemini 검색 결과는 현재 화면에서만 볼 수 있습니다.</p>}
  </>;
}

interface ProductResearchResultsProps {
  findings: ProductResearch[];
  researching: boolean;
  progress?: Partial<Record<ProviderId, ResearchItem[]>>;
}

export function ProductResearchResults({ findings, researching, progress }: ProductResearchResultsProps) {
  return <section className="product-research" aria-labelledby="product-research-heading">
    <header className="product-research-heading">
      <Search size={18} aria-hidden="true"/>
      <h3 id="product-research-heading">토론 전 웹 검색</h3>
      {researching && <span role="status" className="product-research-progress"><LoaderCircle size={15} className="spin" aria-hidden="true"/>웹 검색 중</span>}
    </header>
    <div className="product-research-grid">
      {PROVIDERS.map(provider => {
        const finding = findings.find(item => item.providerId === provider.id);
        const items = progress?.[provider.id];
        return <article className="product-research-card" key={provider.id}>
          <header className="product-research-provider"><ProviderMark id={provider.id} small/><h4>{provider.name}</h4></header>
          {items?.length ? <ResearchItems items={items} provider={provider.name} researching={researching}/> : finding?.status === "complete"
            ? finding.searchEntryPoint ? <GoogleResearchContent finding={finding}/> : <ResearchContent finding={finding}/>
            : <p className={finding?.status === "error" ? "product-research-error" : "product-research-placeholder"}>
            {finding?.error || (researching ? "토론 주제와 관련된 자료를 찾고 있습니다." : provider.id === "gemini" ? "Gemini 검색 결과는 토론 실행 화면에서만 볼 수 있습니다." : "검색 결과를 받지 못했습니다.")}
          </p>}
        </article>;
      })}
    </div>
  </section>;
}
