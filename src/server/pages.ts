// Page settings: what a page's `<!-- .slide: ATTRS -->` line says about the page
// itself, next to the attributes reveal.js reads from it.
//
//   data-if="pages.discount"    an optional page: in the document only when that value is set
//   data-name="Discount"        what people call it, in the editor and in lists of pages
//   data-locked                 approved: it stays as it is until a person unlocks it
//
// They sit on that line, not on the page's own markup, so the whole page goes when
// it is switched off (a continuing page would otherwise leave an empty sheet) and
// so they survive the page being written again.
//
// Plain string work, no dependencies: the Worker and the editor bundle both use it.

export interface PageSettings {
  /** The value that switches the page on, or null for a page that is always there. */
  when: string | null;
  name: string;
  locked: boolean;
}

const HTML_MARK = /^\s*<!--\s*html\s*-->\s*\n?/i;
const SLIDE_LINE = /^\s*<!--\s*\.slide:\s*([\s\S]*?)-->\s*\n?/i;

const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const unescapeAttr = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function split(chunk: string): { mark: string; attrs: string; body: string } {
  const mark = chunk.match(HTML_MARK)?.[0] ?? "";
  let body = chunk.slice(mark.length);
  const line = body.match(SLIDE_LINE);
  if (line) body = body.slice(line[0].length);
  return { mark, attrs: line ? line[1].trim() : "", body };
}

const attrRe = (name: string) => new RegExp(`(?:^|\\s)${name}(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'))?(?=\\s|$)`, "i");
function attr(attrs: string, name: string): string | null {
  const m = attrs.match(attrRe(name));
  return m ? unescapeAttr((m[1] ?? m[2] ?? "").trim()) : null;
}

export function pageSettings(chunk: string): PageSettings {
  const { attrs } = split(chunk);
  return { when: attr(attrs, "data-if") || null, name: attr(attrs, "data-name") ?? "", locked: attr(attrs, "data-locked") !== null };
}

/** The page with some of its settings changed; everything else on the line and in the page stays. */
export function setPageSettings(chunk: string, patch: Partial<PageSettings>): string {
  const { mark, attrs, body } = split(chunk);
  const next = { ...pageSettings(chunk), ...patch };
  let rest = attrs;
  for (const name of ["data-if", "data-name", "data-locked"]) rest = rest.replace(attrRe(name), " ");
  const line = [
    rest.replace(/\s+/g, " ").trim(),
    next.when ? `data-if="${escapeAttr(next.when)}"` : "",
    next.name.trim() ? `data-name="${escapeAttr(next.name.trim())}"` : "",
    next.locked ? "data-locked" : "",
  ].filter(Boolean).join(" ");
  return `${mark}${line ? `<!-- .slide: ${line} -->\n` : ""}${body}`;
}

/** Nothing a reader would see: comments and speaker notes aside. */
export const isBlank = (html: string) => !html.replace(/<!--[\s\S]*?-->/g, "").replace(/<aside\b[^>]*\bnotes\b[^>]*>[\s\S]*?<\/aside>/gi, "").trim();

/** What to call a page: its name, else the fixed words of its first heading, else its number. */
export function pageTitle(chunk: string, index: number): string {
  const own = pageSettings(chunk).name;
  if (own) return own;
  const heading = chunk.match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i)?.[1].replace(/<[^>]*>/g, " ").replace(/\{\{[^{}]*\}\}/g, " ").replace(/\s+/g, " ").trim();
  return heading ? unescapeAttr(heading) : `Page ${index + 1}`;
}

/** A value name for an optional page, from what it is called: "Sale prices" → pages.sale_prices. */
export function pageWhen(name: string, taken: string[] = []): string {
  const slug = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "page";
  const base = `pages.${/^[a-z_]/.test(slug) ? slug : `p_${slug}`}`;
  for (let n = 1; ; n++) {
    const when = n === 1 ? base : `${base}_${n}`;
    if (!taken.includes(when)) return when;
  }
}

/** Why `after` breaks the rule that a locked page stays as it is, or null. For callers that may not lock or unlock. */
export function lockBroken(before: string[], after: string[]): string | null {
  const locked = (pages: string[]) => pages.filter((p) => pageSettings(p).locked);
  const left = locked(after).map((p) => p.trim());
  for (const page of locked(before)) {
    const at = left.indexOf(page.trim());
    if (at < 0) return `"${pageTitle(page, before.indexOf(page))}" is locked: a person has to unlock it first.`;
    left.splice(at, 1);
  }
  return left.length ? `Only a person can lock a page ("${pageTitle(left[0], 0)}").` : null;
}

/**
 * Figures typed into a page that should come from a variable: amounts, percentages,
 * numbers with separators, and chart data. For a page made to be filled each time,
 * a typed figure is wrong from the second document on.
 */
export function typedFigures(chunk: string): string[] {
  const html = chunk.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, " ").replace(/<aside\b[^>]*\bnotes\b[^>]*>[\s\S]*?<\/aside>/gi, " ");
  const found: string[] = [];
  for (const m of html.matchAll(/\bdata-chart\s*=\s*(?:'([^']*)'|"([^"]*)")/gi)) {
    if (/\d/.test((m[1] ?? m[2] ?? "").replace(/\{\{[^{}]*\}\}/g, ""))) found.push("chart data");
  }
  const text = html.replace(/<[^>]*>/g, " ").replace(/\{\{[^{}]*\}\}/g, " ").replace(/&nbsp;/g, " ").replace(/&euro;/g, "€");
  for (const m of text.matchAll(/[€$£]\s?\d[\d.,]*|\d[\d.,]*\s?(?:%|€|procent\b|percent\b)|\d+(?:[.,]\d+)+/gi)) found.push(m[0].trim());
  return [...new Set(found)];
}

/** Whether a page types a dash or "n/a" where a figure belongs: it then shows something no value holds, in every document. */
export function typedGaps(chunk: string): boolean {
  return /<(\w+)\b[^>]*>\s*(?:[—–-]|&[mn]dash;|n\/?a|n\.v\.t\.)\s*<\/\1>/i.test(chunk.replace(/<!--[\s\S]*?-->/g, " "));
}

/** A short fingerprint of a deck's content, to notice that it changed since it was read. Not a security hash. */
export function contentMark(content: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < content.length; i++) h = Math.imul(h ^ content.charCodeAt(i), 0x01000193);
  return `${content.length}-${(h >>> 0).toString(36)}`;
}
