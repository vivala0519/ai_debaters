import type { ResearchItem } from "../debate";
import { MAX_ITEM_CONTENT_LENGTH, safeResearchSource, summarizeResearchItems } from "../research";
import { researchProduct, type ResearchOptions, type ResearchResult } from "./product-research";
import { ProviderError } from "./providers";

// Keep the number of simultaneous calls (and local CLI processes) bounded.
const CONCURRENCY = 2;
const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[\s*_]/gu, "");

function namesTarget(passage: string, target: string, targets: string[]) {
  const name = normalize(target.replace(/\[(\d+)\]/g, "（$1）"));
  let text = normalize(passage);
  // A citation for "S25 Ultra" alone cannot substantiate the separate "S25" row.
  for (const sibling of targets.map(normalize)) {
    if (sibling.length > name.length && sibling.includes(name)) text = text.replaceAll(sibling, " ");
  }
  if (!name || !text.includes(name)) return false;
  const detail = text.replaceAll(name, "").replace(/[\p{P}\p{S}\s]+/gu, "");
  return !!detail && !/(?:확인불가|자료없음|정보없음|미확인|확인할수없(?:음|습니다)|찾지못했(?:음|습니다))$/.test(detail);
}

function verifiedItem(target: string, targets: string[], result: ResearchResult): ResearchItem {
  // researchProduct inserts numeric markers only from provider citation metadata.
  if (result.content.length > MAX_ITEM_CONTENT_LENGTH) throw new ProviderError("항목별 검색 결과가 너무 깁니다.");
  const citations = [...result.content.matchAll(/\[(\d+)\]/g)];
  const hasEvidence = citations.some(citation => {
    const source = result.sources[Number(citation[1]) - 1];
    if (!source || !safeResearchSource(source.title, source.url)) return false;
    const passage = result.content.slice(0, citation.index).split(/\r?\n/).at(-1) ?? "";
    return namesTarget(passage.replace(/\[\d+\]/g, ""), target, targets);
  });
  if (!hasEvidence) throw new ProviderError("이 항목에 대한 설명과 출처를 함께 확인하지 못했습니다.");
  return { target, status: "verified", ...result };
}

export async function searchResearchItems(
  options: ResearchOptions,
  targets: string[],
  report: (item: ResearchItem) => void,
) {
  const { signal, providerId } = options;
  const items: ResearchItem[] = targets.map(target => ({ target, status: "pending" }));
  function update(index: number, item: ResearchItem) {
    signal.throwIfAborted();
    items[index] = item;
    report(item);
  }

  let blocked: string | undefined;
  async function pass(indices: number[], retry: boolean) {
    if (retry) {
      for (const index of indices) update(index, { target: targets[index], status: "retrying" });
    }
    let cursor = 0;
    async function worker() {
      while (!blocked && cursor < indices.length) {
        signal.throwIfAborted();
        const index = indices[cursor++];
        const target = targets[index];
        if (!retry) update(index, { target, status: "searching" });
        let item: ResearchItem;
        try {
          const result = await researchProduct({ ...options, target, retry });
          item = verifiedItem(target, targets, result);
        } catch (error) {
          signal.throwIfAborted();
          const message = error instanceof ProviderError ? error.message : "웹 검색 결과를 가져오지 못했습니다.";
          // Invalid settings, authentication and quota failures affect this entire provider.
          if (error instanceof ProviderError && [400, 401, 403, 404, 409, 422, 429].includes(error.status)) blocked = message;
          item = retry || blocked ? { target, status: "unavailable", error: message } : { target, status: "pending" };
        }
        update(index, item);
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, indices.length) }, worker));
  }

  await pass(targets.map((_, index) => index), false);
  const missing = items.flatMap((item, index) => item.status === "pending" ? [index] : []);
  if (!blocked && missing.length) await pass(missing, true);
  if (blocked) {
    items.forEach((item, index) => {
      if (item.status === "pending" || item.status === "retrying") {
        update(index, { target: item.target, status: "unavailable", error: blocked });
      }
    });
  }
  return summarizeResearchItems(providerId, items);
}
