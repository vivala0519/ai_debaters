import { ArrowUpRight, LoaderCircle, Search } from "lucide-react";
import { useState } from "react";
import { ProviderMark } from "@/components/brand";
import { PROVIDERS, type ProductResearch } from "@/lib/debate";
import { safeResearchSource } from "@/lib/research";
import { GoogleSearchSuggestions } from "./google-search-suggestions";
import "./product-research.css";

function ResearchContent({ finding }: { finding: ProductResearch }) {
  const sources = finding.sources.map(value => safeResearchSource(value.title, value.url));
  return <>
    <div className="product-research-content">
      {finding.content.split(/(\[\d{1,2}\])/).map((part, index) => {
        const match = /^\[(\d{1,2})\]$/.exec(part);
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

function GoogleResearchContent({ finding }: { finding: ProductResearch }) {
  const [suggestionsReady, setSuggestionsReady] = useState<boolean | null>(null);
  return <>
    {suggestionsReady === true && <ResearchContent finding={finding}/>}
    <GoogleSearchSuggestions markup={finding.searchEntryPoint ?? ""} ready={suggestionsReady === true} onReady={setSuggestionsReady}/>
    {suggestionsReady === false && <p className="product-research-error">Google 추천 검색어를 표시할 수 없어 조사 결과를 열지 못했습니다.</p>}
    {suggestionsReady === true && <p className="product-research-placeholder">Gemini의 조사 결과는 현재 화면에서 확인할 수 있습니다.</p>}
  </>;
}

export function ProductResearchResults({ findings, researching }: { findings: ProductResearch[]; researching: boolean }) {
  return <section className="product-research" aria-labelledby="product-research-heading">
    <header className="product-research-heading">
      <Search size={18} aria-hidden="true"/>
      <h3 id="product-research-heading">1라운드 전 제품 조사</h3>
      {researching && <span role="status" className="product-research-progress"><LoaderCircle size={15} className="spin" aria-hidden="true"/>웹 검색 중</span>}
    </header>
    <div className="product-research-grid">
      {PROVIDERS.map(provider => {
        const finding = findings.find(item => item.providerId === provider.id);
        return <article className="product-research-card" key={provider.id}>
          <header className="product-research-provider"><ProviderMark id={provider.id} small/><h4>{provider.name}</h4></header>
          {finding?.status === "complete"
            ? finding.searchEntryPoint ? <GoogleResearchContent finding={finding}/> : <ResearchContent finding={finding}/>
            : <p className={finding?.status === "error" ? "product-research-error" : "product-research-placeholder"}>
            {finding?.error || (researching ? "가격과 주요 사양을 확인하고 있습니다." : provider.id === "gemini" ? "Gemini 검색 결과는 실행 화면에서 확인할 수 있어요." : "검색 결과를 받지 못했습니다.")}
          </p>}
        </article>;
      })}
    </div>
  </section>;
}
