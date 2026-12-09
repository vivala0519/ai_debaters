import { useEffect, useRef } from "react";
import { safeSearchEntryPoint } from "@/lib/research";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const htmlTags = new Set(["div", "span", "a", "p", "ul", "ol", "li", "strong", "b"]);
const svgTags = new Set(["svg", "g", "path", "circle", "rect", "line", "polygon", "polyline", "title"]);
const svgAttribute = /^(?:width|height|viewBox|d|fill|fill-rule|clip-rule|stroke|stroke-width|stroke-linecap|stroke-linejoin|points|cx|cy|r|x|y|x1|x2|y1|y2|rx|ry|transform)$/;
const blockedCss = /\\|@import|(?:url|image|image-set|-webkit-image-set|src|paint|element)\s*\(|:host|::(?:slotted|part)|position\s*:\s*fixed/i;

function googleSearchUrl(value: string): URL {
  const url = new URL(value);
  const directSearch = ["google.com", "www.google.com"].includes(url.hostname) && url.pathname === "/search";
  const managedRedirect = url.hostname === "vertexaisearch.cloud.google.com" && url.pathname.startsWith("/grounding-api-redirect/");
  if (url.protocol !== "https:" || url.username || url.password || url.port
    || !(directSearch || managedRedirect)) {
    throw new Error("Unsupported Search Suggestions link");
  }
  return url;
}

// Copy presentation markup into an isolated tree. The provider's HTML is parsed
// in an inert template and is never added directly to the application document.
function buildSearchSuggestions(markup: string) {
  const template = document.createElement("template");
  template.innerHTML = markup;
  const output = document.createDocumentFragment();
  const sheets: CSSStyleSheet[] = [];
  let linkCount = 0;
  let nodeCount = 0;

  function copy(node: Node, parent: DocumentFragment | Element, depth: number) {
    if (++nodeCount > 300 || depth > 14) throw new Error("Search Suggestions markup is too complex");
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(document.createTextNode(node.textContent || ""));
      return;
    }
    if (node.nodeType === Node.COMMENT_NODE) return;
    if (!(node instanceof Element)) throw new Error("Invalid Search Suggestions node");

    const tag = node.localName;
    const isSvg = node.namespaceURI === SVG_NS;
    if (tag === "style" && node.namespaceURI === HTML_NS) {
      const css = node.textContent ?? "";
      if (blockedCss.test(css)) throw new Error("Unsupported Search Suggestions stylesheet");
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      sheets.push(sheet);
      return;
    }
    if (!(isSvg ? svgTags.has(tag) : node.namespaceURI === HTML_NS && htmlTags.has(tag))) {
      throw new Error("Unsupported Search Suggestions element");
    }

    const element = isSvg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
    for (const { name, value } of node.attributes) {
      if (name === "class" || name === "dir" || name === "lang" || name === "role" || name === "title" || /^aria-[a-z-]+$/.test(name)) {
        element.setAttribute(name, value);
      } else if (isSvg && svgAttribute.test(name) && !blockedCss.test(value)) {
        element.setAttribute(name, value);
      } else if (name === "style" && !blockedCss.test(value) && element instanceof HTMLElement) {
        element.style.cssText = value;
      } else if (!(["xmlns", "href", "target", "rel"].includes(name))) {
        throw new Error("Unsupported Search Suggestions attribute");
      }
    }
    if (element instanceof HTMLAnchorElement) {
      const href = node.getAttribute("href");
      if (!href) throw new Error("Missing Search Suggestions link");
      element.href = googleSearchUrl(href).href;
      element.target = "_blank";
      element.rel = "noopener noreferrer";
      linkCount++;
    }
    for (const child of node.childNodes) copy(child, element, depth + 1);
    parent.append(element);
  }

  for (const child of template.content.childNodes) copy(child, output, 0);
  if (linkCount === 0 || linkCount > 5) throw new Error("Invalid number of Search Suggestions");
  return { output, sheets };
}

export function GoogleSearchSuggestions({ markup, ready, onReady }: { markup: string; ready: boolean; onReady: (ready: boolean) => void }) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const safeMarkup = safeSearchEntryPoint(markup);
    const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    try {
      if (!safeMarkup) throw new Error("Missing Search Suggestions");
      const { output, sheets } = buildSearchSuggestions(safeMarkup);
      root.adoptedStyleSheets = sheets;
      root.replaceChildren(output);
      onReady(true);
    } catch {
      root.replaceChildren();
      onReady(false);
    }
    return () => {
      root.replaceChildren();
      root.adoptedStyleSheets = [];
    };
  }, [markup, onReady]);

  return <div className="product-research-google-suggestions" ref={hostRef} aria-label="Google 추천 검색어" hidden={!ready}/>;
}
