import { AppNav, reportLocation, useHostNavigate } from "@clawnify/app/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DesignsHome, deckHref, type Design } from "./designs-home";
import {
  Plus,
  Play,
  FileDown,
  Trash2,
  Copy,
  Loader2,
  ChevronUp,
  ChevronDown,
  ChevronRight,
  Sparkles,
  Code2,
  Wand2,
  Palette,
  Check,
  ImagePlus,
  Undo2,
  Redo2,
  FileText,
  Paperclip,
  ExternalLink,
  Eye,
  Braces,
  Lock,
  X,
} from "lucide-react";
import { collectFields, isValidName, type Field } from "../server/variables";
import { contentMark, pageSettings, pageTitle, pageWhen, setPageSettings, type PageSettings } from "../server/pages";
import {
  Badge, Button, Callout, ConfirmButton, EditorSkeleton, Empty, Input, Segmented, Select, Textarea, Toolbar,
  CardGridSkeleton, Tooltip, buttonClass, cellFieldClass, fieldClass,
} from "./ui";

// Open a file picker and upload the chosen file as an asset. Resolves to the
// stored asset (or null if cancelled). `extra` adds form fields (e.g.
// role=reference + brand_id for a brand's original source files).
function pickAndUpload(accept: string, extra?: Record<string, string>): Promise<Asset | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      const fd = new FormData();
      fd.append("file", f);
      for (const [k, v] of Object.entries(extra ?? {})) fd.append(k, v);
      resolve(await fetch("/api/assets", { method: "POST", body: fd }).then((r) => r.json()));
    };
    input.click();
  });
}

// ── page formats (mirrors the server's formats.ts) ───────────────────
// The format drives the canvas aspect ratio in the editor and the wording
// (slides vs pages). Sizes live server-side; the client only needs the ratio.
const CLIENT_FORMATS: Record<string, { w: number; h: number; kind: "deck" | "document" }> = {
  "16:9": { w: 1280, h: 720, kind: "deck" },
  "a4-portrait": { w: 1240, h: 1754, kind: "document" },
};
const formatOf = (id: string | null | undefined) => CLIENT_FORMATS[id ?? ""] ?? CLIENT_FORMATS["16:9"];

// ── deck content <-> slides ──────────────────────────────────────────
function splitSlides(content: string): string[] {
  return ("\n" + content + "\n")
    .replace(/\r\n/g, "\n")
    .split(/\n[ \t]*---[ \t]*\n/)
    .map((c) => c.replace(/^\n+|\n+$/g, ""))
    .filter((c) => c.trim());
}
const joinSlides = (s: string[]) => s.join("\n\n---\n\n");

// Must mirror the renderer's data-sid selector exactly (same order) so a clicked
// element maps back to the right source node.
const SEL_LIST = "div,h1,h2,h3,h4,h5,h6,p,li,blockquote,span,strong,em,code,td,th,figcaption,img";

// ── per-element / per-slide source edits (pure) ──────────────────────
function parseHtmlSlide(chunk: string): { attrs: string; body: string } {
  let rest = chunk.replace(/^\s*<!--\s*html\s*-->\s*\n?/i, "");
  let attrs = "";
  const m = rest.match(/^<!--\s*\.slide:\s*([\s\S]*?)-->\s*\n?/i);
  if (m) {
    attrs = m[1].trim();
    rest = rest.slice(m[0].length);
  }
  return { attrs, body: rest.replace(/^\n+|\n+$/g, "") };
}
const buildHtmlSlide = (attrs: string, body: string) =>
  `<!-- html -->\n${attrs ? `<!-- .slide: ${attrs} -->\n` : ""}${body}`;

function withBody(body: string, fn: (root: HTMLElement) => void): string {
  const doc = new DOMParser().parseFromString(`<body><div id="__r">${body}</div></body>`, "text/html");
  const root = doc.getElementById("__r")!;
  fn(root);
  return root.innerHTML;
}
const elBySid = (root: HTMLElement, sid: number) =>
  (root.querySelectorAll(SEL_LIST)[sid] as HTMLElement | undefined) ?? null;

const FRAG = ["fragment", "fade-up", "fade-down", "fade-left", "fade-right", "zoom-in", "grow", "shrink"];

function applyTextHtml(chunk: string, sid: number, text: string): string {
  const { attrs, body } = parseHtmlSlide(chunk);
  return buildHtmlSlide(attrs, withBody(body, (r) => {
    const el = elBySid(r, sid);
    if (el) el.textContent = text;
  }));
}
function applyAnimHtml(chunk: string, sid: number, effect: string): string {
  const { attrs, body } = parseHtmlSlide(chunk);
  return buildHtmlSlide(attrs, withBody(body, (r) => {
    const el = elBySid(r, sid);
    if (!el) return;
    el.classList.remove(...FRAG);
    if (effect === "fade") el.classList.add("fragment");
    else if (effect) el.classList.add("fragment", effect);
  }));
}
// The clicked image's src as the canvas served it (/api/uploads/<key> or a
// bare assets/<key>) → the source reference (assets/<key>), for src-matching.
function assetRefFromViewSrc(src: string): string | null {
  try {
    const u = new URL(src, location.origin);
    if (u.pathname.startsWith("/api/uploads/")) return "assets/" + u.pathname.slice("/api/uploads/".length);
  } catch { /* not a URL */ }
  return src.startsWith("assets/") ? src : null;
}

// Swap the clicked image's src. sid-first; if the sid doesn't land on an IMG
// (older markup where live/source element indices diverge), fall back to
// matching the clicked src; as a last resort fill the first empty placeholder
// slot (that's always what a placeholder click means). Logs each step so a
// failing swap is diagnosable from the console, and reports how it matched.
function applyImgHtml(chunk: string, sid: number, ref: string, clickedSrc?: string): { chunk: string; swapped: string | null } {
  const { attrs, body } = parseHtmlSlide(chunk);
  let swapped: string | null = null;
  const next = buildHtmlSlide(attrs, withBody(body, (r) => {
    const imgs = [...r.querySelectorAll("img")];
    const el = elBySid(r, sid);
    console.info("[img-swap] sid=%d clickedSrc=%s → el=%s | imgs=%o", sid, clickedSrc, el?.tagName, imgs.map((i) => i.getAttribute("src")));
    if (el && el.tagName === "IMG") {
      el.setAttribute("src", ref);
      swapped = "sid";
      return;
    }
    const want = clickedSrc ? assetRefFromViewSrc(clickedSrc) : null;
    const bySrc = want ? imgs.find((im) => im.getAttribute("src") === want) : undefined;
    if (bySrc) {
      bySrc.setAttribute("src", ref);
      swapped = "src";
      return;
    }
    const slot = imgs.find((im) => im.getAttribute("src") === "assets/placeholder.svg");
    if (slot) {
      slot.setAttribute("src", ref);
      swapped = "placeholder-slot";
    }
  }));
  console.info("[img-swap] result=%s", swapped ?? "FAILED");
  return { chunk: next, swapped };
}

// alert() is silently suppressed inside sandboxed iframes (the dashboard embeds
// the app) — surface user-facing messages as an in-page toast instead.
function showToast(msg: string) {
  const el = document.createElement("div");
  el.textContent = msg;
  el.setAttribute("role", "status");
  el.className =
    "fixed bottom-4 left-1/2 z-[70] w-max max-w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 rounded-md bg-surface px-3 py-2 text-sm text-foreground shadow-float";
  el.style.marginBottom = "env(safe-area-inset-bottom)";
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 6000);
}
function removeElHtml(chunk: string, sid: number): string {
  const { attrs, body } = parseHtmlSlide(chunk);
  return buildHtmlSlide(attrs, withBody(body, (r) => elBySid(r, sid)?.remove()));
}
function getSlideBg(chunk: string): string | null {
  const m = chunk.match(/data-background-color="([^"]*)"/i);
  return m ? m[1] : null;
}
function setSlideBg(chunk: string, color: string | null): string {
  const commentRe = /<!--\s*\.slide:\s*([\s\S]*?)-->/i;
  const ex = chunk.match(commentRe);
  if (ex) {
    let attrs = ex[1].replace(/\s*data-background-color="[^"]*"/i, "").trim();
    if (color) attrs = `${attrs} data-background-color="${color}"`.trim();
    return attrs ? chunk.replace(commentRe, `<!-- .slide: ${attrs} -->`) : chunk.replace(commentRe, "").replace(/^\n+/, "");
  }
  if (!color) return chunk;
  const comment = `<!-- .slide: data-background-color="${color}" -->`;
  // Insert after an optional leading `<!-- html -->` marker, else prepend.
  if (/^\s*<!--\s*html\s*-->/i.test(chunk)) return chunk.replace(/(^\s*<!--\s*html\s*-->\s*\n?)/i, `$1${comment}\n`);
  return `${comment}\n${chunk}`;
}

// Speaker notes live inside the slide as <aside class="notes">…</aside> — hidden
// on the slide and in the PDF, shown in the presenter view, and read/written by
// the AI. They're the per-slide store of intent.
function getNotes(chunk: string): string {
  const { body } = parseHtmlSlide(chunk);
  const doc = new DOMParser().parseFromString(`<body>${body}</body>`, "text/html");
  const a = doc.querySelector("aside.notes");
  return a ? (a.textContent || "").trim() : "";
}
function setNotes(chunk: string, notes: string): string {
  const { attrs, body } = parseHtmlSlide(chunk);
  return buildHtmlSlide(attrs, withBody(body, (r) => {
    let a = r.querySelector("aside.notes");
    if (!notes.trim()) { a?.remove(); return; }
    if (!a) { a = r.ownerDocument.createElement("aside"); a.className = "notes"; r.appendChild(a); }
    a.textContent = notes;
  }));
}

// ── continuing pages ─────────────────────────────────────────────────
// A page marked `<!-- .slide: data-flow -->` continues onto as many pages as its
// content needs in the PDF. It must be normal-flow HTML: a designed page's
// full-canvas wrapper (position:absolute;inset:0) is converted on the way in
// and back on the way out. The PDF supplies the top/bottom whitespace.
const isFlowAttrs = (attrs: string) => /(^|\s)data-flow(?=[\s=]|$)/i.test(attrs);
const isFlowSlide = (chunk: string) => isFlowAttrs(parseHtmlSlide(chunk).attrs);
const WRAPPER_STYLE_RE = /^(\s*<div\b[^>]*?\bstyle=")([^"]*)(")/i;
function setSlideFlow(chunk: string, on: boolean): string {
  const { attrs, body } = parseHtmlSlide(chunk);
  const rest = attrs.replace(/(^|\s)data-flow(="[^"]*")?(?=\s|$)/gi, " ").replace(/\s+/g, " ").trim();
  const nextBody = body.replace(WRAPPER_STYLE_RE, (_m, open: string, style: string, close: string) => {
    if (on && /position\s*:\s*absolute/i.test(style)) {
      style = style
        .replace(/position\s*:\s*absolute\s*;?/i, "")
        .replace(/inset\s*:\s*0\s*;?/i, "")
        .replace(/display\s*:\s*flex\s*;?/i, "")
        .replace(/flex-direction\s*:\s*column\s*;?/i, "")
        .replace(/padding\s*:\s*7%\s+9%/i, "padding:0 9%");
    } else if (!on && !/position\s*:\s*absolute/i.test(style)) {
      style = `position:absolute;inset:0;display:flex;flex-direction:column;${style.replace(/padding\s*:\s*0\s+9%/i, "padding:7% 9%")}`;
    }
    return open + style + close;
  });
  return buildHtmlSlide(on ? `${rest} data-flow`.trim() : rest, nextBody);
}

// ── sample values (nested objects addressed by dotted paths) ─────────
type Values = Record<string, unknown>;
const isObj = (v: unknown): v is Values => typeof v === "object" && v !== null && !Array.isArray(v);
function getAt(obj: unknown, path: string): unknown {
  let v = obj;
  for (const k of path.split(".")) {
    if (!isObj(v)) return undefined;
    v = v[k];
  }
  return v;
}
function setAt(obj: Values, path: string, value: unknown): Values {
  const next = structuredClone(obj);
  const keys = path.split(".");
  let o = next;
  for (const k of keys.slice(0, -1)) {
    if (!isObj(o[k])) o[k] = {};
    o = o[k] as Values;
  }
  o[keys[keys.length - 1]] = value;
  return next;
}
function parseValues(s: string | undefined): Values {
  try {
    const v = JSON.parse(s || "{}");
    return isObj(v) ? v : {};
  } catch {
    return {};
  }
}
// "Client name" → "client_name"; dots group related values (client.name).
const toVarName = (s: string) => s.trim().replace(/\s+/g, "_").replace(/[^\w.-]/g, "").replace(/^[^A-Za-z_]+/, "");

// ── brand tokens ─────────────────────────────────────────────────────
interface BrandTokens {
  colors: { bg: string; text: string; heading: string; accent: string; muted: string };
  fonts: { heading: string; body: string; mono: string; google: string[] };
  sizes: { heading: number; subheading: number; body: number };
  radius: string;
  logo: string;
  logoPosition: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  textAlign: "left" | "center";
}
const LOGO_POSITIONS = [
  { v: "top-left", l: "Top left" },
  { v: "top-right", l: "Top right" },
  { v: "bottom-left", l: "Bottom left" },
  { v: "bottom-right", l: "Bottom right" },
] as const;
const TEXT_ALIGNS = [
  { v: "left", l: "Left" },
  { v: "center", l: "Center" },
] as const;
const SYSTEM_SANS = "-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
const FONTS = [
  { name: "System sans", family: SYSTEM_SANS, google: "" },
  { name: "Inter", family: "Inter", google: "Inter:wght@400;500;600;700" },
  { name: "Space Grotesk", family: "Space Grotesk", google: "Space+Grotesk:wght@500;700" },
  { name: "Poppins", family: "Poppins", google: "Poppins:wght@400;600;700" },
  { name: "Montserrat", family: "Montserrat", google: "Montserrat:wght@500;700" },
  { name: "Roboto", family: "Roboto", google: "Roboto:wght@400;500;700" },
  { name: "Playfair Display", family: "Playfair Display", google: "Playfair+Display:wght@500;700" },
  { name: "Georgia", family: "Georgia, serif", google: "" },
];
const nameOfFamily = (f: string) => FONTS.find((x) => x.family === f)?.name ?? "System sans";
const fontByName = (n: string) => FONTS.find((x) => x.name === n) ?? FONTS[0];

const ANIMS = [
  { v: "none", l: "None" },
  { v: "fade", l: "Fade in" },
  { v: "fade-up", l: "Fade up" },
  { v: "fade-down", l: "Fade down" },
  { v: "fade-left", l: "Fade left" },
  { v: "fade-right", l: "Fade right" },
  { v: "zoom-in", l: "Zoom in" },
  { v: "grow", l: "Grow" },
];

interface Deck extends Design { content: string; nav: string; brand_id: string | null; instructions: string; sample_values: string }
interface Asset { id: string; key: string; name: string; content_type: string; role?: string; brand_id?: string | null }
interface SlideTemplate { id: string; name: string; body: string }
type NavMode = "dots" | "arrows" | "numbers" | "none";
interface Nav { mode: NavMode }
const DEFAULT_NAV: Nav = { mode: "dots" };
const NAV_MODES: { v: NavMode; l: string }[] = [
  { v: "dots", l: "Dots (centered)" },
  { v: "arrows", l: "Arrows + progress bar" },
  { v: "numbers", l: "Page numbers" },
  { v: "none", l: "None" },
];
// Read the stored nav, collapsing the legacy {arrows,progress,…} shape to a mode.
function parseNavMode(s: string | undefined): Nav {
  try {
    const o = s ? JSON.parse(s) : {};
    if (typeof o.mode === "string" && NAV_MODES.some((m) => m.v === o.mode)) return { mode: o.mode };
    if (o.dots) return { mode: "dots" };
    if (o.arrows || o.progress) return { mode: "arrows" };
    if (o.slideNumber) return { mode: "numbers" };
    if (Object.keys(o).length) return { mode: "none" };
  } catch { /* fall through */ }
  return { ...DEFAULT_NAV };
}
interface SelEl { sid: number; tag: string; anim: string; text: string }

// The canned instruction behind "New brand from PDF" — replicate the attached
// original as this brand. The server attaches the reference file(s) to the
// model; the system prompt's replication mode does the heavy lifting.
const REPLICATE_INSTRUCTION =
  "Replicate the attached original document as this brand. Extract its exact colors, fonts and type scale, name the brand after it, and recreate EACH of its distinctive page layouts as format-tagged example slides. Verify with view_examples and iterate until each rendered example matches the original page.";

// A designed (HTML) slide wrapper using the brand CSS variables. Slides are
// always HTML — markdown is not supported. No text-align / align-items: the
// slide inherits the brand's alignment by default (overridable per slide).
const designedSlide = (inner: string) =>
  `<!-- html -->\n<div style="position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;padding:0 9%;box-sizing:border-box">\n${inner}\n</div>`;
// A truly empty slide — just the brand canvas, no elements. Add content via the
// Media button, the prompt, or the Code tab. (The wrapper keeps it a real,
// persistable slide; a fully empty chunk would be dropped as whitespace.)
const BLANK_SLIDE = designedSlide("");
const FALLBACK_STARTER = designedSlide(
  `  <div class="kicker" style="font-size:24px">Your kicker</div>\n  <h1 style="font:700 var(--brand-heading-size)/1.02 var(--r-heading-font);margin:14px 0 0;color:var(--brand-heading)">Your presentation</h1>\n  <p style="font:400 var(--brand-body-size)/1.4 var(--r-main-font);color:var(--brand-muted);max-width:72%;margin-top:18px">A supporting subtitle that sets the scene in one clear line.</p>`,
);
// An infographic slide: the @antv/infographic DSL lives in a marked script and is
// rendered to a brand-themed SVG at serve time. Edit the DSL in the Code tab or
// ask the AI (e.g. "make this a funnel"). Use the card/badge/node variants for a
// visual look — the bare "…-simple" templates are text-only. Good picks:
// sequence-steps-badge-card, list-grid-badge-card, list-grid-compact-card,
// sequence-funnel-simple, sequence-pyramid-simple, compare-swot.
const INFOGRAPHIC_SLIDE = designedSlide(
  `  <h2 style="font:700 var(--brand-subheading-size)/1.05 var(--r-heading-font);margin:0;color:var(--brand-heading)">Our process</h2>
  <div class="infographic" style="flex:1;min-height:0;margin-top:18px"><script type="text/x-infographic">
infographic sequence-steps-badge-card
data
  lists
    - label Discover
      desc Research and scope
    - label Build
      desc Ship the core
    - label Launch
      desc Go to market
</script></div>`,
);

export function App() {
  const [url, setUrl] = useState(() => new URL(location.href));
  const beforeLeave = useRef<() => Promise<void>>(async () => {});
  const request = useRef(0);
  const navigate = useCallback(async (path: string, viaHistory = false) => {
    const version = ++request.current;
    const destination = new URL(path, location.origin);
    // The dashboard owns the other query parameters, including embed mode.
    const next = new URL(location.href);
    for (const name of ["page", "deck", "brand"]) {
      next.searchParams.delete(name);
      const value = destination.searchParams.get(name);
      if (value) next.searchParams.set(name, value);
    }
    try {
      await beforeLeave.current();
    } catch {
      if (viaHistory && version === request.current) history.pushState(null, "", url);
      return;
    }
    if (version !== request.current) return;
    if (!viaHistory && next.href !== location.href) history.pushState(null, "", next);
    setUrl(next);
  }, [url]);
  useEffect(() => {
    const restore = () => { void navigate(location.href, true); };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [navigate]);
  useHostNavigate((path) => { void navigate(path); });
  useEffect(() => { reportLocation(url.pathname + url.search); }, [url]);
  const selectedId = url.searchParams.get("deck");
  const page = url.searchParams.get("page") === "brands" ? "brands" : selectedId ? "deck" : "home";
  return <Workspace key={selectedId ?? ""} selectedId={selectedId} page={page}
    editorBrandId={url.searchParams.get("brand")} beforeLeave={beforeLeave} navigate={navigate} />;
}

function Workspace({ selectedId, page, editorBrandId, beforeLeave, navigate }: {
  selectedId: string | null;
  page: "deck" | "brands" | "home";
  editorBrandId: string | null;
  beforeLeave: React.RefObject<() => Promise<void>>;
  navigate: (path: string) => Promise<void>;
}) {
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [decks, setDecks] = useState<Design[]>([]);
  const [templates, setTemplates] = useState<SlideTemplate[]>([]);
  const [selected, setSelected] = useState<Deck | null>(null);

  const [title, setTitle] = useState("");
  const [slides, setSlides] = useState<string[]>([]);
  const [sel, setSel] = useState(0);
  const [nav, setNav] = useState<Nav>({ ...DEFAULT_NAV });
  const [instructions, setInstructions] = useState(""); // deck-level agent.md
  // Example values for the deck's {{variables}}: they fill the preview and the
  // PDF button. Real documents get their values from the render API.
  const [sampleValues, setSampleValues] = useState<Values>({});
  const [previewSamples, setPreviewSamples] = useState(false);
  const previewRef = useRef(false);

  // brand library
  const [brands, setBrands] = useState<{ id: string; name: string; tokens: BrandTokens }[]>([]);
  const [brandId, setBrandId] = useState<string | null>(null);
  const [tokens, setTokens] = useState<BrandTokens | null>(null);
  function showBrands(brand?: string | null) {
    const params = new URLSearchParams({ page: "brands" });
    if (selectedId) params.set("deck", selectedId);
    if (brand) params.set("brand", brand);
    void navigate("/?" + params);
  }
  // A one-shot instruction the brand editor runs on open (PDF → brand import).
  const [pendingAuto, setPendingAuto] = useState<{ brandId: string; instruction: string } | null>(null);

  const [selEl, setSelEl] = useState<SelEl | null>(null);
  const [bottomTab, setBottomTab] = useState<"prompt" | "code">("prompt");
  const [prompt, setPrompt] = useState("");
  const [genLoading, setGenLoading] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");

  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [viewKey, setViewKey] = useState(0);
  const [addOpen, setAddOpen] = useState(false);
  // On a phone the editor shows one pane at a time.
  const [pane, setPane] = useState<"pages" | "slide" | "design">("slide");

  const canvasRef = useRef<HTMLIFrameElement>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const brandTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rendered = useRef("");
  // The content the server last gave us: a save says what it was based on, so it
  // never overwrites a page an app or an agent added in the meantime.
  const stored = useRef("");
  const instructionsRef = useRef(""); // fresh value for the debounced save closure

  // Undo/redo history of the slides array. Speaker notes live inside each slide's
  // HTML (the <aside class="notes">), so snapshotting `slides` covers both.
  const undoStack = useRef<string[][]>([]);
  const redoStack = useRef<string[][]>([]);
  const coalesceKey = useRef<string | null>(null); // group rapid same-key edits (notes typing) into one step
  const coalesceAt = useRef(0);
  const undoRef = useRef<() => void>(() => {});
  const redoRef = useRef<() => void>(() => {});
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const content = joinSlides(slides);
  const deckFormatId = selected?.format ?? "16:9";
  const deckFormat = formatOf(deckFormatId);
  const pageWord = deckFormat.kind === "document" ? "page" : "slide";
  const isDoc = deckFormat.kind === "document";
  const pageWordRef = useRef(pageWord);
  useEffect(() => { pageWordRef.current = pageWord; }, [pageWord]);
  // The deck's variables, read from the pages themselves (the template is the source of truth).
  const { fields, problems } = useMemo(() => collectFields(slides), [slides]);
  const showingSamples = previewSamples && fields.length > 0;
  useEffect(() => { previewRef.current = showingSamples; }, [showingSamples]);

  // ── loading ──
  const loadDecks = useCallback(async () => {
    const response = await fetch("/api/decks?summary=1");
    if (!response.ok) throw new Error("Couldn’t load your designs.");
    const rows: Design[] = await response.json();
    setDecks(rows);
    return rows;
  }, []);

  const loadBrands = useCallback(async () => {
    const rows: { id: string; name: string; tokens: BrandTokens }[] = await fetch("/api/brands").then((r) => r.json());
    setBrands(rows);
    return rows;
  }, []);

  async function loadWorkspace() {
    setLoadError("");
    try {
      await Promise.all([loadDecks(), selectedId && fetch(`/api/decks/${encodeURIComponent(selectedId)}`).then(async (r) => {
        if (!r.ok) throw new Error(r.status === 404 ? "This design could not be found." : "Couldn’t open this design.");
        loadEditor(await r.json());
      })]);
      setReady(true);
    } catch (e) { setLoadError(e instanceof Error ? e.message : "Couldn’t load your designs."); }
  }
  useEffect(() => { void loadWorkspace(); }, [selectedId]);
  useEffect(() => { if (page !== "home") void loadBrands(); }, [page, loadBrands]);

  // The "Add slide" template set follows the deck's format (16:9 slides vs A4
  // document pages).
  useEffect(() => {
    if (page !== "deck") return;
    fetch(`/api/templates?format=${encodeURIComponent(deckFormatId)}`)
      .then((r) => r.json() as Promise<SlideTemplate[]>)
      .then(setTemplates)
      .catch(() => {});
  }, [deckFormatId, page]);

  // The Design inspector edits the deck's active brand.
  const activeBrandId = brandId ?? brands[0]?.id ?? null;
  useEffect(() => {
    setTokens(brands.find((b) => b.id === activeBrandId)?.tokens ?? null);
  }, [brands, activeBrandId]);
  const activeBrandName = brands.find((b) => b.id === activeBrandId)?.name ?? "Brand";

  // canvas → editor messages
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const m = e.data || {};
      if (e.source !== canvasRef.current?.contentWindow || m.source !== "slides-preview") return;
      if (m.type === "slidechanged") { setSel(m.h ?? 0); setSelEl(null); }
      else if (m.type === "bg-click") setSelEl(null);
      else if (m.type === "el-select") setSelEl({ sid: m.sid, tag: m.tag, anim: m.anim, text: m.text });
      else if (m.type === "el-edit") onElEdit(m.sid, m.oldText, m.newText);
      else if (m.type === "img-click") onImgClick(m.sid, m.src);
      else if (m.type === "preview-click") showToast("Showing sample values. Turn off Preview to edit the template.");
    };
    const onTextEdit = (e: Event) => {
      if (e.target !== canvasRef.current) return;
      e.preventDefault();
      const edit = (e as CustomEvent<{ sid: number; oldText: string; newText: string }>).detail;
      onElEdit(edit.sid, edit.oldText, edit.newText);
    };
    window.addEventListener("message", onMsg);
    window.addEventListener("slides-text-edit", onTextEdit);
    return () => {
      window.removeEventListener("message", onMsg);
      window.removeEventListener("slides-text-edit", onTextEdit);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // refs so the (once-bound) message handler + debounced saves read fresh state
  const slidesRef = useRef<string[]>([]);
  const selRef = useRef(0);
  const titleRef = useRef("");
  const navRef = useRef<Nav>({ ...DEFAULT_NAV });
  useEffect(() => { slidesRef.current = slides; }, [slides]);
  useEffect(() => { selRef.current = sel; }, [sel]);
  useEffect(() => { titleRef.current = title; }, [title]);
  useEffect(() => { navRef.current = nav; }, [nav]);

  // The canvas src must NOT depend on `sel`: slide navigation goes through
  // postMessage (gotoSlide), so reacting to `sel` here would reload the iframe on
  // every move and flash slide 1. It reloads only when the deck/brand changes
  // (viewKey), restoring the current slide via the h= param captured at that moment.
  const canvasSrc = useMemo(
    () => (selectedId ? `/api/decks/${selectedId}/view?h=${selRef.current}&t=${viewKey}${showingSamples ? "&sample=1" : ""}` : ""),
    [selectedId, viewKey, showingSamples],
  );

  function loadEditor(d: Deck) {
    setSelected(d);
    setTitle(d.title);
    const s = splitSlides(d.content);
    const initial = s.length ? s : [""];
    setSlides(initial); slidesRef.current = initial; // keep the once-bound handler in sync
    setSel(0);
    selRef.current = 0; // keep the canvasSrc memo from restoring the prior deck's slide
    setSelEl(null);
    setBrandId(d.brand_id ?? null); // reflect the deck's actual brand in the inspector
    setInstructions(d.instructions ?? ""); instructionsRef.current = d.instructions ?? "";
    setSampleValues(parseValues(d.sample_values));
    setPreviewSamples(false);
    resetHistory(); // history is per-deck
    titleRef.current = d.title;
    const nv = parseNavMode(d.nav); navRef.current = nv; setNav(nv);
    rendered.current = stored.current = d.content;
    setViewKey((k) => k + 1);
  }

  // ── save ──
  // Debounced editor changes travel together. Navigation waits for the last
  // write, including one already in flight, before it loads another screen.
  type Changes = Partial<Pick<Deck, "title" | "content" | "nav" | "instructions" | "sample_values">>;
  const pending = useRef<Changes>({});
  const refreshCanvas = useRef(false);
  const writing = useRef<Promise<void> | null>(null);
  async function flush() {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    while (selectedId) {
      if (writing.current) { await writing.current; continue; }
      const changes = pending.current;
      if (!Object.keys(changes).length) return;
      const refresh = refreshCanvas.current;
      pending.current = {};
      refreshCanvas.current = false;
      setSaving(true);
      writing.current = (async () => {
        const res = await fetch(`/api/decks/${encodeURIComponent(selectedId)}`, {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(changes.content === undefined ? changes : { ...changes, base: contentMark(stored.current) }),
        });
        if (res.status === 409) throw new Error("This design was changed somewhere else, so your last change isn’t saved. Copy it if you need it, then reload the page.");
        if (!res.ok) throw new Error("Couldn’t save this design. Try again.");
        const saved: Deck = await res.json();
        stored.current = saved.content;
        setDecks((ds) => ds.map((d) => d.id === saved.id ? saved : d));
        if ((refresh && changes.content !== rendered.current) || (changes.sample_values && previewRef.current)) {
          setViewKey((k) => k + 1);
        }
        if (changes.content !== undefined) rendered.current = changes.content;
      })().catch((error) => {
        pending.current = { ...changes, ...pending.current };
        refreshCanvas.current ||= refresh;
        showToast(error instanceof Error ? error.message : "Couldn’t save this design. Try again.");
        throw error;
      }).finally(() => { writing.current = null; setSaving(false); });
      await writing.current;
    }
  }
  beforeLeave.current = () => {
    canvasRef.current?.contentDocument?.querySelector<HTMLElement>('[contenteditable="true"]')?.blur();
    return flush();
  };

  function queueChanges(changes: Changes, refresh: boolean) {
    Object.assign(pending.current, changes);
    refreshCanvas.current ||= refresh;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { void flush().catch(() => {}); }, 500);
  }
  function scheduleSave(next: string[], t = title, n = nav, quiet = false) {
    queueChanges({ title: t, content: joinSlides(next), nav: JSON.stringify(n), instructions: instructionsRef.current }, !quiet);
  }
  async function save(next = slides, t = title, n = nav, quiet = false) {
    scheduleSave(next, t, n, quiet);
    await flush();
  }
  function updateSamples(next: Values) {
    setSampleValues(next);
    queueChanges({ sample_values: JSON.stringify(next) }, false);
  }
  // Deck-level agent.md. Saves quietly (doesn't change the rendered slide).
  function setDeckInstructions(v: string) {
    setInstructions(v); instructionsRef.current = v;
    scheduleSave(slides, title, nav, true);
  }
  // ── undo / redo ──
  function syncHist() { setCanUndo(undoStack.current.length > 0); setCanRedo(redoStack.current.length > 0); }
  // The single entry point for every slide change. Records the pre-change state
  // for undo (coalescing rapid same-key edits), then applies + saves.
  function commitSlides(next: string[], opts: { key?: string; quiet?: boolean } = {}) {
    const now = Date.now();
    const coalesce = !!opts.key && opts.key === coalesceKey.current && now - coalesceAt.current < 700;
    if (!coalesce) {
      undoStack.current.push(slidesRef.current);
      if (undoStack.current.length > 100) undoStack.current.shift();
      redoStack.current = [];
    }
    coalesceKey.current = opts.key ?? null;
    coalesceAt.current = now;
    slidesRef.current = next; // keep fresh for the next commit in the same tick
    setSlides(next);
    scheduleSave(next, titleRef.current, navRef.current, !!opts.quiet);
    syncHist();
  }
  function restoreSlides(target: string[]) {
    coalesceKey.current = null;
    slidesRef.current = target;
    setSlides(target);
    setSel((s) => Math.max(0, Math.min(s, target.length - 1)));
    setSelEl(null);
    rendered.current = joinSlides(target);
    setViewKey((k) => k + 1); // reflect the restore on the canvas immediately
    scheduleSave(target, titleRef.current, navRef.current, true); // persist (quiet — we already bumped)
  }
  function undo() {
    if (!undoStack.current.length) return;
    redoStack.current.push(slidesRef.current);
    restoreSlides(undoStack.current.pop()!);
    syncHist();
  }
  function redo() {
    if (!redoStack.current.length) return;
    undoStack.current.push(slidesRef.current);
    restoreSlides(redoStack.current.pop()!);
    syncHist();
  }
  function resetHistory() { undoStack.current = []; redoStack.current = []; coalesceKey.current = null; syncHist(); }
  undoRef.current = undo;
  redoRef.current = redo;

  /** A locked page stays as it is, whatever the edit comes from. */
  function lockedPage(i: number): boolean {
    if (!pageSettings(slidesRef.current[i] ?? "").locked) return false;
    showToast(`This ${pageWordRef.current} is locked. Unlock it under Design to change it.`);
    setViewKey((k) => k + 1); // put back what was typed on the canvas
    return true;
  }
  function applyToSlide(i: number, fn: (c: string) => string) {
    if (lockedPage(i)) return;
    const next = slidesRef.current.slice(); // fresh — this runs from the once-bound canvas message handler too
    next[i] = fn(next[i] ?? "");
    commitSlides(next);
  }
  function setSlidesAndSave(next: string[]) { commitSlides(next); }

  // ── click-to-edit write-backs ──
  function onElEdit(sid: number, _oldText: string, newText: string) {
    const i = selRef.current;
    const chunk = slidesRef.current[i] ?? "";
    applyToSlide(i, () => applyTextHtml(chunk, sid, newText));
  }
  async function onImgClick(sid: number, src: string) {
    console.info("[img-swap] img-click received sid=%d src=%s slide=%d", sid, src, selRef.current);
    const a = await pickAndUpload("image/*");
    if (!a) return;
    const i = selRef.current; const chunk = slidesRef.current[i] ?? "";
    const { chunk: next, swapped } = applyImgHtml(chunk, sid, `assets/${a.key}`, src);
    if (!swapped) {
      showToast("Couldn't locate the clicked image in this slide — the upload is saved; add it via the Code tab or the Media button.");
      return;
    }
    applyToSlide(i, () => next);
    showToast("Image added to the slide.");
  }
  // Upload a new image/video and add it to the current slide.
  async function addMedia() {
    const a = await pickAndUpload("image/*,video/*");
    if (!a) return;
    const ref = `assets/${a.key}`;
    const isVideo = (a.content_type || "").startsWith("video/");
    const i = sel; const chunk = slides[i] ?? "";
    // If the slide has an empty placeholder slot, fill it — an APPENDED image
    // sits after (and underneath) a full-page absolute wrapper, i.e. invisible.
    if (!isVideo && chunk.includes('src="assets/placeholder.svg"')) {
      applyToSlide(i, (c) => c.replace('src="assets/placeholder.svg"', `src="${ref}"`)); // first slot only
      return;
    }
    const { attrs, body } = parseHtmlSlide(chunk);
    const tag = isVideo
      ? `<video controls src="${ref}" style="max-width:100%;border-radius:var(--brand-radius)"></video>`
      : `<img src="${ref}" alt="" style="max-width:100%;border-radius:var(--brand-radius)" />`;
    applyToSlide(i, () => buildHtmlSlide(attrs, `${body}\n${tag}`));
  }
  function setAnim(effect: string) {
    if (!selEl) return;
    setSelEl({ ...selEl, anim: effect });
    const i = sel; const chunk = slides[i] ?? "";
    applyToSlide(i, () => applyAnimHtml(chunk, selEl.sid, effect === "none" ? "" : effect));
  }
  function deleteSelEl() {
    if (!selEl) return;
    applyToSlide(sel, (c) => removeElHtml(c, selEl.sid));
    setSelEl(null);
  }
  // Turn the selected element's text into {{name}}, keeping that text as the sample value.
  function makeVariable(raw: string) {
    if (!selEl) return;
    const name = toVarName(raw);
    if (!isValidName(name)) {
      showToast("Name it with letters, digits and _ (dots group values, e.g. client.name).");
      return;
    }
    const chunk = slides[sel] ?? "";
    applyToSlide(sel, () => applyTextHtml(chunk, selEl.sid, `{{${name}}}`));
    updateSamples(setAt(sampleValues, name, selEl.text.trim()));
    setSelEl({ ...selEl, text: `{{${name}}}` });
  }
  function setPageFlow(on: boolean) {
    applyToSlide(sel, (c) => setSlideFlow(c, on));
  }
  function changePage(patch: Partial<PageSettings>, key?: string) {
    const next = slidesRef.current.slice();
    next[sel] = setPageSettings(next[sel] ?? "", patch);
    commitSlides(next, { quiet: true, key });
  }
  /** Optional: in a document only when its value is sent. The sample values have it on, so Preview shows the page. */
  function setPageOptional(on: boolean) {
    if (lockedPage(sel)) return;
    if (!on) return changePage({ when: null });
    const chunk = slidesRef.current[sel] ?? "";
    const name = pageTitle(chunk, sel);
    const when = pageWhen(name, slidesRef.current.map((p) => pageSettings(p).when ?? ""));
    changePage({ when, name });
    updateSamples(setAt(sampleValues, when, true));
  }

  // ── background popover ──
  const currentBg = getSlideBg(slides[sel] ?? "") ?? tokens?.colors.bg ?? "#000000";
  function changeBg(color: string | null) {
    applyToSlide(sel, (c) => setSlideBg(c, color));
  }

  // ── slide ops ──
  function gotoSlide(i: number) {
    setSel(i); setSelEl(null);
    canvasRef.current?.contentWindow?.postMessage({ target: "slides-view", type: "goto", h: i }, "*");
  }
  function addSlide(body: string) {
    setAddOpen(false);
    const next = slides.slice(); next.splice(sel + 1, 0, body);
    setSel(sel + 1); setSlidesAndSave(next);
  }
  function duplicateSlide(i: number) {
    // The copy of a locked page is there to be changed, and an optional one needs a switch of its own.
    const { when } = pageSettings(slides[i]);
    const copy = setPageSettings(slides[i], { locked: false, ...(when ? { when: pageWhen(pageTitle(slides[i], i), slides.map((p) => pageSettings(p).when ?? "")) } : {}) });
    const next = slides.slice(); next.splice(i + 1, 0, copy);
    setSel(i + 1); setSlidesAndSave(next);
  }
  function moveSlide(i: number, dir: -1 | 1) {
    const j = i + dir; if (j < 0 || j >= slides.length) return;
    const next = slides.slice(); [next[i], next[j]] = [next[j], next[i]];
    setSel(j); setSlidesAndSave(next);
  }
  function deleteSlide(i: number) {
    if (slides.length <= 1 || lockedPage(i)) return;
    const next = slides.slice(); next.splice(i, 1);
    setSel(Math.max(0, Math.min(i, next.length - 1))); setSlidesAndSave(next);
  }

  // New decks start from designed starters for their format (Title + bullets for
  // 16:9, Cover + Card sections for A4 documents), or a single fallback slide.
  // Fetched per format — the loaded `templates` state tracks the CURRENT deck's
  // format, which may differ from the one being created.
  async function starterContent(format: string) {
    const tpls = await fetch(`/api/templates?format=${encodeURIComponent(format)}`)
      .then((r) => r.json() as Promise<SlideTemplate[]>)
      .catch(() => [] as SlideTemplate[]);
    const pick = (id: string) => tpls.find((t) => t.id === id)?.body;
    const ids = formatOf(format).kind === "document" ? ["doc-cover", "doc-sections"] : ["title", "bullets"];
    const bodies = ids.map(pick).filter(Boolean) as string[];
    return bodies.length ? bodies.join("\n\n---\n\n") : FALLBACK_STARTER;
  }

  // ── decks ──
  async function newDeck(format = "16:9", brand?: string) {
    const isDoc = formatOf(format).kind === "document";
    try {
      await flush();
      const res = await fetch("/api/decks", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: isDoc ? "Untitled document" : "Untitled deck",
          content: await starterContent(format), format,
          ...(brand ? { brand_id: brand, seed_from_brand: true } : {}),
        }),
      });
      if (!res.ok) throw new Error();
      const created: Deck = await res.json();
      await navigate(deckHref(created.id));
    } catch { showToast("Couldn’t create this design. Try again."); }
  }
  async function deleteDeck(id: string) {
    try {
      await flush();
      const res = await fetch(`/api/decks/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error();
      if (id === selectedId) await navigate("/");
      else await loadDecks();
    } catch { showToast("Couldn’t delete this design. Try again."); }
  }

  // ── present + export ──
  // Presenting fullscreens the canvas IFRAME ELEMENT, so the document inside it
  // can't see its own fullscreen state — tell it explicitly when present mode
  // turns on/off so it gates editing and plays animations + nav chrome.
  const present = () => canvasRef.current?.requestFullscreen?.();
  useEffect(() => {
    const onFs = () =>
      canvasRef.current?.contentWindow?.postMessage(
        { target: "slides-view", type: "present", on: document.fullscreenElement === canvasRef.current },
        "*",
      );
    document.addEventListener("fullscreenchange", onFs);
    document.addEventListener("webkitfullscreenchange", onFs as EventListener);
    return () => {
      document.removeEventListener("fullscreenchange", onFs);
      document.removeEventListener("webkitfullscreenchange", onFs as EventListener);
    };
  }, []);

  // Undo/redo keyboard shortcuts (Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z or Ctrl+Y). Skip
  // when a text field is focused so native text undo still works there.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!canvasRef.current) return;
      if (!(e.metaKey || e.ctrlKey)) return;
      const k = e.key.toLowerCase();
      const isRedo = (k === "z" && e.shiftKey) || k === "y";
      const isUndo = k === "z" && !e.shiftKey;
      if (!isUndo && !isRedo) return;
      const t = e.target as HTMLElement | null;
      const tag = (t?.tagName || "").toLowerCase();
      if (tag === "textarea" || tag === "input" || t?.isContentEditable) return;
      e.preventDefault();
      (isRedo ? redoRef.current : undoRef.current)();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  async function exportPdf() {
    if (!selectedId) return;
    setExporting(true);
    try {
      const res = await fetch(`/api/decks/${selectedId}/pdf`);
      if (!res.ok) { const m: any = await res.json().catch(() => ({})); showToast(`Export failed: ${m.detail || m.error || res.status}`); return; }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a"); a.href = url;
      a.download = `${(title || "deck").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.pdf`; a.click();
      URL.revokeObjectURL(url);
    } finally { setExporting(false); }
  }

  // ── speaker notes (per-slide; the AI reads & writes these too) ──
  // Refresh the draft when the slide changes or the deck reloads (viewKey bumps
  // on slide-switch and on each streamed AI edit). Notes edits save "quiet" (no
  // viewKey bump), so typing here never resets the draft mid-keystroke.
  useEffect(() => { setNoteDraft(getNotes(slides[sel] ?? "")); }, [sel, selectedId, viewKey]); // eslint-disable-line react-hooks/exhaustive-deps
  function setSlideNotes(text: string) {
    setNoteDraft(text);
    const next = slides.slice();
    next[sel] = setNotes(next[sel] ?? "", text);
    // quiet (notes don't change the rendered slide) + coalesce a typing burst into one undo step
    commitSlides(next, { key: `notes:${sel}`, quiet: true });
  }

  // ── AI generate (multi-step agent loop, streamed) ──
  // The server drives the deck through add/edit/delete-slide verbs and streams
  // each change over SSE; we mirror the deck as slides land, one at a time. The
  // server already persists every change, so we never save back here.
  async function runGenerate() {
    if (!prompt.trim() || genLoading || !selectedId) return;
    const id = selectedId;
    setGenLoading(true);
    try {
      // Flush pending edits FIRST so the agent reads the latest deck (it reads
      // from the server). Inline canvas edits save on a 500ms debounce, and
      // clicking Generate blurs the editor which commits that last edit via an
      // async postMessage — so yield briefly to let it land, then save now.
      await new Promise((r) => setTimeout(r, 60));
      await save(slidesRef.current, titleRef.current, navRef.current, true);
      const res = await fetch(`/api/decks/${id}/generate`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, current_index: selRef.current }),
      });
      if (!res.ok || !res.body) {
        const m: any = await res.json().catch(() => ({}));
        showToast(m.error || "Generation failed");
        return;
      }
      setPrompt("");
      // One undo entry for the whole generation: snapshot the pre-gen deck now;
      // the streamed slides below don't each record (the server owns persistence).
      undoStack.current.push(slidesRef.current);
      if (undoStack.current.length > 100) undoStack.current.shift();
      redoStack.current = []; coalesceKey.current = null; syncHist();
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n\n")) >= 0) {
          const line = buf.slice(0, nl).split("\n").find((l) => l.startsWith("data:"));
          buf = buf.slice(nl + 2);
          if (!line) continue;
          let ev: any;
          try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
          if (ev.type === "slide") {
            const s = splitSlides(ev.content);
            rendered.current = stored.current = ev.content; // server already persisted; keep save() in sync
            const applied = s.length ? s : [ev.content];
            slidesRef.current = applied; // keep undo's "current" in sync during streaming
            setSlides(applied);
            const idx = Math.min(ev.sel ?? 0, Math.max(0, (s.length || 1) - 1));
            setSel(idx); selRef.current = idx;
            setViewKey((k) => k + 1); // show the slide that just changed
          } else if (ev.type === "error") {
            showToast(ev.error || "Generation failed");
          }
        }
      }
    } catch (e) {
      showToast(String(e instanceof Error ? e.message : e));
    } finally {
      setGenLoading(false);
    }
  }

  // ── brand inspector ──
  function patchBrand(mut: (t: BrandTokens) => BrandTokens) {
    if (!tokens || !activeBrandId) return;
    const next = mut(structuredClone(tokens));
    setTokens(next);
    setBrands((bs) => bs.map((b) => (b.id === activeBrandId ? { ...b, tokens: next } : b)));
    if (brandTimer.current) clearTimeout(brandTimer.current);
    brandTimer.current = setTimeout(async () => {
      await fetch(`/api/brands/${activeBrandId}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tokens: next }) });
      setViewKey((k) => k + 1);
    }, 300);
  }

  // pick which brand the current deck uses
  async function useBrandForDeck(id: string) {
    if (!selectedId) return;
    setBrandId(id);

    await fetch(`/api/decks/${selectedId}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ brand_id: id }) });
    setViewKey((k) => k + 1);
  }
  async function createBrand() {
    const b: { id: string } = await fetch("/api/brands", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "New brand" }) }).then((r) => r.json());
    await loadBrands();
    showBrands(b.id);
  }
  // One-click PDF → brand conversion: create a brand, attach the picked file as
  // its reference original, open the editor and auto-run the replication
  // instruction (the AI reads the file, extracts the design and recreates its
  // page layouts as format-tagged example slides, verifying renders as it goes).
  async function createBrandFromPdf() {
    const b: { id: string } = await fetch("/api/brands", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Imported template" }) }).then((r) => r.json());
    const a = await pickAndUpload("application/pdf,image/*", { role: "reference", brand_id: b.id });
    if (!a) {
      await fetch(`/api/brands/${b.id}`, { method: "DELETE" }); // picker cancelled — don't leave an empty brand
      await loadBrands();
      return;
    }
    await loadBrands();
    setPendingAuto({ brandId: b.id, instruction: REPLICATE_INSTRUCTION });
    showBrands(b.id);
  }
  function setFont(role: "heading" | "body", name: string) {
    const f = fontByName(name);
    patchBrand((t) => {
      t.fonts[role] = f.family;
      t.fonts.google = [...new Set([fontByName(nameOfFamily(t.fonts.heading)).google, fontByName(nameOfFamily(t.fonts.body)).google].filter(Boolean))];
      return t;
    });
  }
  function setNavMode(mode: NavMode) {
    const n: Nav = { mode }; setNav(n); void save(slides, title, n).catch(() => {});
  }

  const radiusPx = tokens ? parseInt(tokens.radius) || 0 : 12;

  return (
    <div className="flex h-dvh flex-col md:flex-row">
      {/* One <AppNav>: inside Clawnify the dashboard draws this navigation;
          anywhere else it is the app's own sidebar. */}
      <AppNav title="Slides" active={page === "deck" ? selectedId! : page}
        groups={[
          { items: [{ id: "home", label: "All designs", icon: "layout-grid", href: "/", home: true }] },
          { label: "Designs", items: decks.map((d) => ({ id: d.id, label: d.title || "Untitled", icon: "file-text", href: deckHref(d.id) })) },
          { items: [
            { id: "brands", label: "Brands", icon: "layers", href: "/?page=brands" },
            { id: "new-deck", label: "New deck", icon: "file" },
            { id: "new-document", label: "New document", icon: "file-text" },
          ] },
        ]} onNavigate={(item) => {
          if (item.id === "home") void navigate("/");
          else if (item.id === "brands") showBrands();
          else if (item.id === "new-deck") void newDeck();
          else if (item.id === "new-document") void newDeck("a4-portrait");
          else if (item.href) void navigate(item.href);
        }} />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {loadError ? (
        <>
          <Toolbar title={page === "brands" ? "Brands" : "All designs"} />
          <main className="min-h-0 flex-1 overflow-y-auto">
            <div role="alert"><Empty title={loadError} action={<Button onClick={loadWorkspace}>Retry</Button>} /></div>
          </main>
        </>
      ) : !ready ? (
        <>
          <Toolbar title={page === "brands" ? "Brands" : "All designs"} />
          {page === "deck" ? <EditorSkeleton /> : (
            <main className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6"><CardGridSkeleton /></main>
          )}
        </>
      ) : page === "home" ? (
        <DesignsHome designs={decks} open={(id) => { void navigate(deckHref(id)); }} create={newDeck} refresh={loadWorkspace} />
      ) : page === "brands" ? (
        editorBrandId ? (
          <BrandEditor
            brandId={editorBrandId}
            active={editorBrandId === activeBrandId}
            autoInstruction={pendingAuto?.brandId === editorBrandId ? pendingAuto.instruction : undefined}
            onAutoConsumed={() => setPendingAuto(null)}
            onBack={() => showBrands(null)}
            onChanged={loadBrands}
            onUse={(f) => newDeck(f, editorBrandId)}
            onDeleted={async () => { showBrands(null); const rows = await loadBrands(); if (!rows.find((b) => b.id === brandId)) setBrandId(rows[0]?.id ?? null); setViewKey((k) => k + 1); }}
          />
        ) : (
          <>
            <Toolbar title="Brands" subtitle={<span className="data">{brands.length} {brands.length === 1 ? "brand" : "brands"}</span>}>
              <Button onClick={createBrandFromPdf}><FileText size={16} /> New brand from PDF</Button>
              <Button variant="primary" onClick={createBrand}><Plus size={16} /> New brand</Button>
            </Toolbar>
            <main className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {brands.map((b) => (
                    <BrandCard key={b.id} brand={b} active={b.id === activeBrandId} onUse={(f) => newDeck(f, b.id)} onEdit={() => showBrands(b.id)} />
                  ))}
                </div>
              </div>
            </main>
          </>
        )
      ) : selected ? (
        <>
          <Toolbar
            title={
              <div className="flex min-w-0 items-center gap-1">
                <a href="/" onClick={(e) => { if (e.button || e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); void navigate("/"); }}
                  className="shrink-0 rounded-sm px-1 text-sm text-muted hover:text-foreground">All designs</a>
                <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-faint" />
                <h1 className="min-w-0">
                  <input value={title} aria-label={isDoc ? "Document title" : "Deck title"} placeholder={isDoc ? "Document title" : "Deck title"}
                    onChange={(e) => { setTitle(e.target.value); scheduleSave(slides, e.target.value); }}
                    className={`field-sizing-content h-7 min-w-24 max-w-64 text-sm font-semibold ${cellFieldClass}`} />
                </h1>
              </div>
            }
            subtitle={<span className="data">{saving ? "Saving…" : `${slides.length} ${pageWord}${slides.length === 1 ? "" : "s"}`}</span>}
          >
            <Button variant="ghost" title="Undo (⌘Z)" onClick={() => undoRef.current()} disabled={!canUndo}><Undo2 size={16} /></Button>
            <Button variant="ghost" title="Redo (⌘⇧Z)" onClick={() => redoRef.current()} disabled={!canRedo}><Redo2 size={16} /></Button>
            <ConfirmButton title={isDoc ? "Delete document" : "Delete deck"}
              prompt={`Delete ${title || "this design"}?`}
              detail={`This deletes the ${isDoc ? "document" : "deck"} and its ${slides.length} ${pageWord}${slides.length === 1 ? "" : "s"}.`}
              onConfirm={() => { void deleteDeck(selected.id); }}>
              <Trash2 size={16} />
            </ConfirmButton>
            {fields.length > 0 && (
              <Tooltip label={`Show this ${isDoc ? "document" : "deck"} filled with its sample values`}>
                <Button pressed={showingSamples} onClick={() => setPreviewSamples((p) => !p)}><Eye size={16} /> Preview</Button>
              </Tooltip>
            )}
            <Button onClick={exportPdf} disabled={exporting}>
              {exporting ? <Loader2 size={16} className="animate-spin" /> : <FileDown size={16} />} PDF
            </Button>
            <Button variant="primary" onClick={present}><Play size={16} /> Present</Button>
          </Toolbar>

          {/* A phone shows one pane at a time. */}
          <div className="flex h-10 shrink-0 items-center border-b border-border px-4 md:hidden">
            <Segmented label="Editor pane" value={pane} onChange={setPane} options={[
              { value: "pages", label: isDoc ? "Pages" : "Slides" },
              { value: "slide", label: isDoc ? "Page" : "Slide" },
              { value: "design", label: "Design" },
            ]} />
          </div>

          <div className="flex min-h-0 flex-1">
          {/* Pages */}
          <aside aria-label={isDoc ? "Pages" : "Slides"} className={`${pane === "pages" ? "flex" : "hidden"} w-full shrink-0 flex-col border-r border-border bg-background md:flex md:w-48`}>
            <div className="flex-1 space-y-3 overflow-y-auto p-3">
              {slides.map((s, i) => (
                <div key={i} className="group relative">
                  <button onClick={() => { gotoSlide(i); setPane("slide"); }} style={{ aspectRatio: `${deckFormat.w} / ${deckFormat.h}` }}
                    aria-label={`${isDoc ? "Page" : "Slide"} ${i + 1}`} aria-current={i === sel ? "true" : undefined}
                    className={`block w-full overflow-hidden rounded-sm bg-canvas text-left ${i === sel ? "ring-2 ring-primary ring-offset-2 ring-offset-background" : "shadow-edge hover:ring-1 hover:ring-faint"}`}>
                    <iframe key={viewKey} src={`/api/decks/${selected.id}/view?only=${i}&thumb=1&t=${viewKey}${showingSamples ? "&sample=1" : ""}`} title={`Slide ${i + 1}`} tabIndex={-1} scrolling="no" className="pointer-events-none h-full w-full border-0" />
                  </button>
                  <span className="data pointer-events-none absolute left-1.5 top-1.5 rounded-xs bg-surface/90 px-1 text-xs font-medium text-foreground">{String(i + 1).padStart(2, "0")}</span>
                  <div className="pointer-events-none absolute bottom-1.5 left-1.5 flex gap-1">
                    {isFlowSlide(s) && <span title="Continues onto as many pages as it needs in the PDF" className="rounded-xs bg-surface/90 px-1 text-xs font-medium text-foreground">Continues</span>}
                    {pageSettings(s).when && <span title={`In a document only when ${pageSettings(s).when} is sent`} className="rounded-xs bg-surface/90 px-1 text-xs font-medium text-foreground">Optional</span>}
                    {pageSettings(s).locked && <span title="Locked" className="flex items-center rounded-xs bg-surface/90 px-1 text-foreground"><Lock size={12} aria-label="Locked" /></span>}
                  </div>
                  <div className="absolute right-1.5 top-1.5 hidden gap-0.5 group-focus-within:flex group-hover:flex">
                    <IconMini onClick={() => moveSlide(i, -1)} title="Move up"><ChevronUp size={14} /></IconMini>
                    <IconMini onClick={() => moveSlide(i, 1)} title="Move down"><ChevronDown size={14} /></IconMini>
                    <IconMini onClick={() => duplicateSlide(i)} title="Duplicate"><Copy size={14} /></IconMini>
                    <IconMini onClick={() => deleteSlide(i)} title={`Delete ${pageWord}`} danger><Trash2 size={14} /></IconMini>
                  </div>
                </div>
              ))}
            </div>
            <div className="relative border-t border-border p-3">
              <Button className="w-full" onClick={() => setAddOpen((o) => !o)}><Plus size={16} /> Add {pageWord}</Button>
              {addOpen && (
                <div role="menu" className="absolute bottom-full left-3 right-3 z-30 mb-1 max-h-72 overflow-y-auto rounded-md bg-surface py-1 shadow-float">
                  <div className="section-label px-3 pb-1 pt-1.5">Designed</div>
                  {templates.map((t) => (<button key={t.id} role="menuitem" onClick={() => addSlide(t.body)} className="block h-8 w-full truncate px-3 text-left text-sm hover:bg-sunken">{t.name}</button>))}
                  <div className="my-1 border-t border-rule" />
                  <button role="menuitem" onClick={() => addSlide(INFOGRAPHIC_SLIDE)} className="block h-8 w-full px-3 text-left text-sm hover:bg-sunken">Infographic</button>
                  <button role="menuitem" onClick={() => addSlide(BLANK_SLIDE)} className="block h-8 w-full px-3 text-left text-sm hover:bg-sunken">Blank slide</button>
                </div>
              )}
            </div>
          </aside>

          {/* canvas + prompt/code */}
          <main className={`${pane === "slide" ? "flex" : "hidden"} min-w-0 flex-1 flex-col bg-sunken md:flex`}>
            {/* Always present the canvas as the largest format-shaped box that
                fits the available space (container-query units), so it never
                stretches with the window — only the letterbox around it grows. */}
            <div className="relative flex min-h-0 flex-1 items-center justify-center p-4" style={{ containerType: "size" }}>
              {showingSamples && (
                <div className="absolute left-1/2 top-2 z-10 flex h-7 -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-sm bg-surface pl-2 text-[0.8125rem] shadow-float">
                  <Eye size={14} aria-hidden="true" /> Sample values. Editing is off while previewing.
                  <Button variant="ghost" size="sm" title="Back to the template" onClick={() => setPreviewSamples(false)}><X size={14} /></Button>
                </div>
              )}
              <div style={{ width: `min(100cqw, calc(100cqh * ${deckFormat.w} / ${deckFormat.h}))`, aspectRatio: `${deckFormat.w} / ${deckFormat.h}` }}>
                <iframe key={viewKey} ref={canvasRef} src={canvasSrc} title="Canvas" allowFullScreen className="h-full w-full rounded-sm bg-canvas shadow-raised" />
              </div>
            </div>
            <div className="flex h-44 shrink-0 flex-col border-t border-border bg-background">
              <div className="flex items-center gap-3 px-3 pt-2">
                <Segmented label="Edit with" value={bottomTab} onChange={setBottomTab} options={[
                  { value: "prompt", label: <><Sparkles size={14} aria-hidden="true" /> Prompt</> },
                  { value: "code", label: <><Code2 size={14} aria-hidden="true" /> Code</> },
                ]} />
                <span className="hidden truncate text-xs text-muted lg:inline">Click any text, image or background on the {pageWord} to edit it.</span>
              </div>
              {bottomTab === "prompt" ? (
                <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
                  <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)}
                    onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") runGenerate(); }}
                    aria-label="Describe what to make"
                    placeholder="Describe what to make — e.g. “a 3-slide intro for our Q3 launch, bold and confident”"
                    className="min-h-0 flex-1 resize-none" />
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 truncate text-xs text-muted">Edits this {pageWord}, adds {pageWord}s, or builds a deck, based on what you ask. ⌘↵</span>
                    <div className="flex-1" />
                    <Button onClick={runGenerate} disabled={genLoading || !prompt.trim()}>
                      {genLoading ? <Loader2 size={16} className="animate-spin" /> : <Wand2 size={16} />} Generate
                    </Button>
                  </div>
                </div>
              ) : (
                <textarea value={slides[sel] ?? ""} readOnly={pageSettings(slides[sel] ?? "").locked} onChange={(e) => applyToSlide(sel, () => e.target.value)} spellCheck={false}
                  aria-label={`This ${pageWord}'s HTML`} placeholder={`Edit this ${pageWord}'s HTML`}
                  className="min-h-0 flex-1 resize-none bg-transparent px-3 pb-3 pt-2 font-mono text-[0.8125rem] leading-relaxed text-foreground outline-none" />
              )}
            </div>
          </main>

          {/* Design inspector */}
          <aside aria-label="Design" className={`${pane === "design" ? "flex" : "hidden"} w-full shrink-0 flex-col overflow-y-auto border-l border-border bg-background md:flex md:w-72`}>
            <div className="space-y-6 p-4">
              <section>
                <h2 className="section-label mb-1.5">Brand</h2>
                <div className="flex items-center gap-2">
                  <Select aria-label="Brand" value={activeBrandId ?? ""} onChange={(e) => useBrandForDeck(e.target.value)} className="min-w-0 flex-1">
                    {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </Select>
                  <Button title="Open brands" onClick={() => showBrands()}><Palette size={16} /></Button>
                </div>
              </section>

              <section>
                <h2 className="section-label mb-1.5 flex items-center gap-1.5"><Braces size={14} aria-hidden="true" /> Variables</h2>
                <VariablesPanel deckId={selected.id} fields={fields} problems={problems} values={sampleValues} onChange={updateSamples} />
              </section>

              <section>
                <h2 className="section-label mb-1.5">Agent instructions</h2>
                <Textarea value={instructions} onChange={(e) => setDeckInstructions(e.target.value)} aria-label="Agent instructions"
                  placeholder="General guidance the AI always follows for this deck — audience, tone, must-say points, do/don'ts."
                  className="h-28 resize-none text-[0.8125rem] leading-relaxed" />
                <p className="mt-1.5 text-xs leading-snug text-muted">This deck's <code>agent.md</code> — read by the AI on every generate. Never shown on slides.</p>
              </section>

              <section>
                <h2 className="section-label mb-1.5">Pagination</h2>
                <SelectRow label="Style" value={nav.mode} options={NAV_MODES.map((m) => m.l)}
                  onChange={(l) => setNavMode(NAV_MODES.find((m) => m.l === l)!.v)}
                  valueToLabel={(v) => NAV_MODES.find((m) => m.v === v)?.l ?? "Dots (centered)"} />
                <p className="mt-1.5 text-xs leading-snug text-muted">Applies to the whole deck. Dots and arrows + progress bar show only while presenting; page numbers also print in the PDF.</p>
              </section>

              <section>
                <h2 className="section-label mb-1.5">Media</h2>
                <Button className="w-full" onClick={addMedia}><ImagePlus size={16} /> Add image or video</Button>
                <p className="mt-1.5 text-xs leading-snug text-muted">Added to this {pageWord}. Click an image on the {pageWord} to replace it; delete it from the {pageWord} to remove it for good.</p>
              </section>

              <section>
                <h2 className="section-label mb-1.5">Speaker notes</h2>
                <Textarea value={noteDraft} onChange={(e) => setSlideNotes(e.target.value)} aria-label="Speaker notes"
                  placeholder="What to say on this slide…"
                  className="h-24 resize-none text-[0.8125rem] leading-relaxed" />
                <p className="mt-1.5 text-xs leading-snug text-muted">Shown in the presenter view (press S while presenting), never on the slide or in the PDF. The AI reads &amp; writes these.</p>
              </section>

              <section>
                {selEl ? (
                  <div className="space-y-3 rounded-md bg-sunken p-3">
                    <div className="flex items-center justify-between">
                      <h2 className="section-label">Element · <code>{selEl.tag.toLowerCase()}</code></h2>
                      <Button variant="ghost" size="sm" title="Delete element" onClick={deleteSelEl}><Trash2 size={14} /></Button>
                    </div>
                    <SelectRow label="Animate in" value={selEl.anim} options={ANIMS.map((a) => a.l)}
                      onChange={(l) => setAnim(ANIMS.find((a) => a.l === l)!.v)} valueToLabel={(v) => ANIMS.find((a) => a.v === v)?.l ?? "None"} />
                    <MakeVariable key={selEl.sid} disabled={selEl.text.includes("{{")} onMake={makeVariable} />
                  </div>
                ) : (
                  <div className="space-y-3">
                    <PageSettingsPanel key={sel} word={pageWord} settings={pageSettings(slides[sel] ?? "")} title={pageTitle(slides[sel] ?? "", sel)}
                      onOptional={setPageOptional} onName={(name) => changePage({ name }, `name:${sel}`)} onLock={(locked) => changePage({ locked })} />
                    {isDoc && (
                      <label className="flex items-start gap-2 rounded-md bg-sunken p-3 text-sm">
                        <input type="checkbox" checked={isFlowSlide(slides[sel] ?? "")} onChange={(e) => setPageFlow(e.target.checked)} className="mt-0.5 size-4 accent-primary" />
                        <span>Continue onto new pages
                          <span className="mt-0.5 block text-xs leading-snug text-muted">For long text or tables. In the PDF this page runs onto as many pages as it needs; here it scrolls, and a faint line marks each page end.</span>
                        </span>
                      </label>
                    )}
                    <div className="space-y-3 rounded-md bg-sunken p-3">
                      <h2 className="section-label">Background</h2>
                      <ColorRow label={`${isDoc ? "Page" : "Slide"} color`} value={currentBg} onChange={(v) => changeBg(v)} />
                      <Button variant="ghost" size="sm" className="-ml-2" onClick={() => changeBg(null)}>Reset to brand</Button>
                    </div>
                  </div>
                )}
                <p className="mt-3 text-xs leading-snug text-muted">Click any text or image on the {pageWord} to edit it, or the background for {pageWord} settings.</p>
              </section>
            </div>
          </aside>
          </div>
        </>
      ) : null}
      </div>
    </div>
  );
}

// ── brand library card ──
const resolveLogo = (logo: string) => (logo.startsWith("assets/") ? `/api/uploads/${logo.slice("assets/".length)}` : logo);
function familyCss(f: string) { return /[, ]/.test(f) ? f : `'${f}'`; }
function BrandCard({ brand, active, onUse, onEdit }: { brand: { id: string; name: string; tokens: BrandTokens }; active: boolean; onUse: (format: string) => void; onEdit: () => void }) {
  const t = brand.tokens;
  return (
    <div className="overflow-hidden rounded-md bg-surface shadow-edge">
      {/* The preview renders the brand itself, in its own colours and fonts. */}
      <button onClick={onEdit} aria-label={`Edit ${brand.name}`} className="block w-full p-px text-left">
        <div style={{ background: t.colors.bg }} className="flex h-28 flex-col justify-center rounded-t-[11px] px-4">
          <div style={{ color: t.colors.accent }} className="text-xs font-semibold">Brand</div>
          <div style={{ color: t.colors.heading, fontFamily: familyCss(t.fonts.heading) }} className="truncate text-xl font-bold">{brand.name}</div>
          <div style={{ color: t.colors.muted, fontFamily: familyCss(t.fonts.body) }} className="truncate text-xs">The quick brown fox jumps</div>
        </div>
      </button>
      <div className="flex items-center justify-between gap-2 border-t border-rule px-3 py-2">
        <div className="flex gap-1" aria-hidden="true">
          {[t.colors.bg, t.colors.text, t.colors.accent].map((c, i) => (<span key={i} style={{ background: c }} className="size-3.5 rounded-full ring-1 ring-border" />))}
        </div>
        <div className="flex items-center gap-1">
          {active && <Badge tone="success"><Check size={12} aria-hidden="true" /> In use</Badge>}
          <Button size="sm" onClick={() => onUse("16:9")}>New deck</Button>
          <Tooltip label="New A4 document"><Button size="sm" onClick={() => onUse("a4-portrait")}>New doc</Button></Tooltip>
          <Button variant="ghost" size="sm" onClick={onEdit}>Edit</Button>
        </div>
      </div>
    </div>
  );
}

// ── brand editor (preview + name + prompt + DESIGN.md) ──
function BrandEditor({ brandId, active, autoInstruction, onAutoConsumed, onBack, onChanged, onUse, onDeleted }: {
  brandId: string; active: boolean; autoInstruction?: string; onAutoConsumed?: () => void; onBack: () => void; onChanged: () => void; onUse: (format: string) => void; onDeleted: () => void;
}) {
  const [name, setName] = useState("");
  const [md, setMd] = useState("");
  const [tokens, setTokens] = useState<BrandTokens | null>(null);
  const [references, setReferences] = useState<Asset[]>([]); // the brand's original source files
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  const [pk, setPk] = useState(0);
  const tmr = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    fetch(`/api/brands/${brandId}`).then((r) => r.json()).then((b: any) => { setName(b.name); setMd(b.design_md); setTokens(b.tokens); setReferences(b.references ?? []); });
  }, [brandId]);

  // ── original source files (role='reference' assets, kept with the brand) ──
  async function reloadReferences() {
    const b: any = await fetch(`/api/brands/${brandId}`).then((r) => r.json());
    setReferences(b.references ?? []);
  }
  async function addReference() {
    const a = await pickAndUpload("application/pdf,image/*", { role: "reference", brand_id: brandId });
    if (a) reloadReferences();
  }
  async function removeReference(id: string) {
    await fetch(`/api/assets/${id}`, { method: "DELETE" });
    reloadReferences();
  }

  async function put(body: any) {
    const b: any = await fetch(`/api/brands/${brandId}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
    if (b.design_md != null) setMd(b.design_md);
    if (b.tokens) setTokens(b.tokens);
    onChanged(); setPk((k) => k + 1);
  }
  function patchTokens(mut: (t: BrandTokens) => BrandTokens) {
    if (!tokens) return;
    const next = mut(structuredClone(tokens)); setTokens(next);
    if (tmr.current) clearTimeout(tmr.current);
    tmr.current = setTimeout(() => put({ tokens: next }), 300);
  }
  function setFont(role: "heading" | "body", n: string) {
    const f = fontByName(n);
    patchTokens((t) => { t.fonts[role] = f.family; t.fonts.google = [...new Set([fontByName(nameOfFamily(t.fonts.heading)).google, fontByName(nameOfFamily(t.fonts.body)).google].filter(Boolean))]; return t; });
  }
  // Multi-step agent loop, streamed: the agent adjusts tokens and edits the
  // guidelines through tool calls; each change streams back and updates the
  // preview live (same pattern as the slide editor).
  async function runInstruction(text: string) {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/brands/${brandId}/generate`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instruction: text }),
      });
      if (!res.ok || !res.body) {
        const b: any = await res.json().catch(() => ({}));
        showToast(b.error || "Failed");
        return;
      }
      setInstruction("");
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n\n")) >= 0) {
          const line = buf.slice(0, nl).split("\n").find((l) => l.startsWith("data:"));
          buf = buf.slice(nl + 2);
          if (!line) continue;
          let ev: any;
          try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
          if (ev.type === "brand") {
            setMd(ev.design_md); setTokens(ev.tokens); onChanged(); setPk((k) => k + 1);
          } else if (ev.type === "error") {
            showToast(ev.error || "Failed");
          }
        }
      }
    } catch (e) {
      showToast(String(e instanceof Error ? e.message : e));
    } finally { setBusy(false); }
  }
  const applyPrompt = () => runInstruction(instruction);
  // PDF → brand import: auto-run the replication instruction once, as soon as
  // the brand has loaded (the reference file was attached before we opened).
  const autoRan = useRef(false);
  useEffect(() => {
    if (autoInstruction && tokens && !autoRan.current) {
      autoRan.current = true;
      onAutoConsumed?.();
      runInstruction(autoInstruction);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoInstruction, tokens]);
  async function del() {
    await fetch(`/api/brands/${brandId}`, { method: "DELETE" });
    onDeleted();
  }
  const radiusPx = tokens ? parseInt(tokens.radius) || 0 : 12;

  return (
    <>
      <Toolbar
        title={
          <div className="flex min-w-0 items-center gap-1">
            <a href="/?page=brands" onClick={(e) => { if (e.button || e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); onBack(); }}
              className="shrink-0 rounded-sm px-1 text-sm text-muted hover:text-foreground">Brands</a>
            <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-faint" />
            <h1 className="min-w-0">
              <input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => put({ name })} aria-label="Brand name" placeholder="Brand name"
                className={`field-sizing-content h-7 min-w-24 max-w-64 text-sm font-semibold ${cellFieldClass}`} />
            </h1>
          </div>
        }
        subtitle={active ? <Badge tone="success"><Check size={12} aria-hidden="true" /> In use on current deck</Badge> : null}
      >
        <ConfirmButton title="Delete brand" prompt={`Delete ${name || "this brand"}?`}
          detail="This deletes the brand, its guidelines and its original files." onConfirm={() => { void del(); }}>
          <Trash2 size={16} />
        </ConfirmButton>
        <Button onClick={() => onUse("a4-portrait")}>New A4 document</Button>
        <Button variant="primary" onClick={() => onUse("16:9")}>Use for new slides</Button>
      </Toolbar>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
        {/* preview: the brand's own sample pages */}
        <div className="h-80 shrink-0 bg-sunken p-4 md:h-auto md:min-h-0 md:flex-1">
          <iframe key={pk} src={`/api/brands/${brandId}/preview?t=${pk}`} title="Brand preview" className="h-full w-full rounded-sm bg-canvas shadow-raised" />
        </div>
        {/* controls */}
        <div className="flex w-full shrink-0 flex-col border-border bg-background md:w-80 md:overflow-y-auto md:border-l">
          {tokens && (
            <div className="space-y-6 p-4">
              <Group label="Colors">
                <ColorRow label="Background" value={tokens.colors.bg} onChange={(v) => patchTokens((t) => ((t.colors.bg = v), t))} />
                <ColorRow label="Text" value={tokens.colors.text} onChange={(v) => patchTokens((t) => ((t.colors.text = v), (t.colors.heading = v), t))} />
                <ColorRow label="Accent" value={tokens.colors.accent} onChange={(v) => patchTokens((t) => ((t.colors.accent = v), t))} />
              </Group>
              <Group label="Typography">
                <SelectRow label="Display" value={nameOfFamily(tokens.fonts.heading)} options={FONTS.map((f) => f.name)} onChange={(v) => setFont("heading", v)} />
                <SelectRow label="Body" value={nameOfFamily(tokens.fonts.body)} options={FONTS.map((f) => f.name)} onChange={(v) => setFont("body", v)} />
                <SliderRow label="Heading" value={tokens.sizes.heading} min={12} max={100} unit="px" onChange={(v) => patchTokens((t) => ((t.sizes.heading = v), t))} />
                <SliderRow label="Subheading" value={tokens.sizes.subheading} min={12} max={100} unit="px" onChange={(v) => patchTokens((t) => ((t.sizes.subheading = v), t))} />
                <SliderRow label="Paragraph" value={tokens.sizes.body} min={12} max={100} unit="px" onChange={(v) => patchTokens((t) => ((t.sizes.body = v), t))} />
                <SelectRow label="Align" value={tokens.textAlign} options={TEXT_ALIGNS.map((a) => a.l)}
                  onChange={(l) => patchTokens((t) => ((t.textAlign = TEXT_ALIGNS.find((a) => a.l === l)!.v), t))}
                  valueToLabel={(v) => TEXT_ALIGNS.find((a) => a.v === v)?.l ?? "Left"} />
              </Group>
              <Group label="Shape">
                <SliderRow label="Radius" value={radiusPx} min={0} max={32} unit="px" onChange={(v) => patchTokens((t) => ((t.radius = `${v}px`), t))} />
              </Group>
              <Group label="Logo">
                <div className="flex items-center gap-3">
                  <div className="grid h-12 w-20 shrink-0 place-items-center overflow-hidden rounded-sm bg-sunken shadow-edge">
                    {tokens.logo
                      ? <img src={resolveLogo(tokens.logo)} alt="" className="max-h-10 max-w-[72px] object-contain" />
                      : <span className="text-xs text-muted">None</span>}
                  </div>
                  <div className="flex flex-col items-start gap-1">
                    <Button onClick={async () => { const a = await pickAndUpload("image/*"); if (a) patchTokens((t) => ((t.logo = `assets/${a.key}`), t)); }}>Upload logo</Button>
                    {tokens.logo && <Button variant="ghost" size="sm" onClick={() => patchTokens((t) => ((t.logo = ""), t))}>Remove</Button>}
                  </div>
                </div>
                {tokens.logo && (
                  <SelectRow label="Position" value={tokens.logoPosition}
                    options={LOGO_POSITIONS.map((p) => p.l)}
                    onChange={(l) => patchTokens((t) => ((t.logoPosition = LOGO_POSITIONS.find((p) => p.l === l)!.v), t))}
                    valueToLabel={(v) => LOGO_POSITIONS.find((p) => p.v === v)?.l ?? "Bottom right"} />
                )}
                <p className="text-xs leading-snug text-muted">Shown in the chosen corner of every slide and in the exported PDF.</p>
              </Group>
              <Group label="Original files">
                {references.map((r) => (
                  <div key={r.id} className="flex items-center gap-2 text-sm">
                    <FileText size={14} aria-hidden="true" className="shrink-0 text-muted" />
                    <span className="flex-1 truncate" title={r.name}>{r.name}</span>
                    <Tooltip label="Open">
                      <a href={`/api/uploads/${r.key}`} target="_blank" rel="noreferrer" aria-label="Open" className={`${buttonClass("ghost", "sm")} w-6 px-0`}><ExternalLink size={14} /></a>
                    </Tooltip>
                    <Button variant="ghost" size="sm" title="Remove" onClick={() => removeReference(r.id)}><Trash2 size={14} /></Button>
                  </div>
                ))}
                <Button className="w-full" onClick={addReference}><Paperclip size={16} /> Attach original</Button>
                <p className="text-xs leading-snug text-muted">The source files this brand replicates — e.g. the original PDF template. Kept with the brand (never garbage-collected) so the AI can compare pages against them when refining.</p>
              </Group>
              <Group label="Refine by prompt">
                <Textarea value={instruction} onChange={(e) => setInstruction(e.target.value)} onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") applyPrompt(); }}
                  aria-label="Refine by prompt" placeholder="e.g. “darker and more playful, serif display font”" className="h-16 resize-none" />
                <Button onClick={applyPrompt} disabled={busy || !instruction.trim()}>
                  {busy ? <Loader2 size={16} className="animate-spin" /> : <Wand2 size={16} />} Apply
                </Button>
              </Group>
              <Group label={<span className="flex items-center gap-1.5"><Code2 size={14} aria-hidden="true" /> DESIGN.md</span>}>
                <textarea value={md} onChange={(e) => setMd(e.target.value)} onBlur={() => put({ design_md: md })} spellCheck={false} aria-label="DESIGN.md"
                  className={`h-64 resize-none px-2.5 py-2 font-mono text-xs leading-relaxed ${fieldClass}`} />
              </Group>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// ── variables ──
// The deck's {{variables}}, read from its pages, each with an input for its
// sample value. Lists get one row per item; their item fields reuse FieldInput.
const textOf = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");

function VariablesPanel({ deckId, fields, problems, values, onChange }: { deckId: string; fields: Field[]; problems: string[]; values: Values; onChange: (v: Values) => void }) {
  return (
    <div className="space-y-3">
      {problems.map((p) => <Callout key={p}>{p}</Callout>)}
      {fields.map((f) => (
        <FieldInput key={f.name} field={f} value={getAt(values, f.name)} onChange={(v) => onChange(setAt(values, f.name, v))} />
      ))}
      <p className="text-xs leading-snug text-muted">
        {fields.length
          ? <>Sample values fill the Preview and the PDF button. An agent or the API fills real ones: <code>POST /api/decks/{deckId}/render</code>.</>
          : <>Type <code>{"{{client.name}}"}</code> into any text to make it a variable, or select an element and use Make variable. An agent or the API then fills them to generate documents.</>}
      </p>
    </div>
  );
}

function FieldInput({ field, value, onChange, compact }: { field: Field; value: unknown; onChange: (v: unknown) => void; compact?: boolean }) {
  const label = (
    <div className="mb-1 flex items-center gap-1.5 text-xs text-muted">
      <code className="text-foreground">{field.name}</code>
      {field.optional && <span>optional</span>}
    </div>
  );
  if (field.type === "flag") {
    return (
      <label className="flex items-center gap-2 text-xs text-muted">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-primary" />
        <code className="text-foreground">{field.name}</code> <span>switches an optional part</span>
      </label>
    );
  }
  if (field.type === "list") {
    const items = Array.isArray(value) ? value : [];
    const scalar = field.fields?.length === 1 && field.fields[0].name === ".";
    return (
      <div>
        {label}
        <div className="space-y-1.5">
          {items.map((it, idx) => (
            <div key={idx} className="flex items-start gap-1 rounded-sm bg-sunken p-1.5">
              <div className="min-w-0 flex-1 space-y-1">
                {scalar ? (
                  <Input aria-label={`${field.name} ${idx + 1}`} value={textOf(it)} onChange={(e) => onChange(items.map((x, j) => (j === idx ? e.target.value : x)))} />
                ) : (
                  (field.fields ?? []).map((sub) => (
                    <FieldInput key={sub.name} field={sub} compact value={getAt(it, sub.name)}
                      onChange={(v) => onChange(items.map((x, j) => (j === idx ? setAt(isObj(x) ? x : {}, sub.name, v) : x)))} />
                  ))
                )}
              </div>
              <Button variant="ghost" size="sm" title="Remove" onClick={() => onChange(items.filter((_, j) => j !== idx))}><X size={14} /></Button>
            </div>
          ))}
          <Button variant="ghost" size="sm" className="-ml-2" onClick={() => onChange([...items, scalar ? "" : {}])}><Plus size={14} /> Add {scalar ? "item" : "row"}</Button>
        </div>
      </div>
    );
  }
  if (compact) {
    return (
      <label className="flex items-center gap-1.5">
        <code title={field.name} className="w-[4.5rem] shrink-0 truncate text-xs text-muted">{field.name}</code>
        <Input placeholder={field.optional ? "optional" : ""} value={textOf(value)} onChange={(e) => onChange(e.target.value)} />
      </label>
    );
  }
  return <label className="block">{label}<Input value={textOf(value)} onChange={(e) => onChange(e.target.value)} /></label>;
}

/** Whether a page is optional, what it is called, and its lock. */
function PageSettingsPanel({ word, settings: { when, name, locked }, title, onOptional, onName, onLock }: {
  word: string; settings: PageSettings; title: string; onOptional: (on: boolean) => void; onName: (name: string) => void; onLock: (on: boolean) => void;
}) {
  return (
    <div className="space-y-3 rounded-md bg-sunken p-3 text-sm">
      <label className="flex items-start gap-2">
        <input type="checkbox" checked={when !== null} disabled={locked} onChange={(e) => onOptional(e.target.checked)} className="mt-0.5 size-4 accent-primary" />
        <span>Optional {word}
          <span className="mt-0.5 block text-xs leading-snug text-muted">{when ? <>In a document only when <code>{when}</code> is sent.</> : `Left out of a document unless it is switched on for it.`}</span>
        </span>
      </label>
      {when !== null && (
        <label className="block">
          <span className="mb-1 block text-xs text-muted">Name</span>
          <Input value={name} disabled={locked} placeholder={title} onChange={(e) => onName(e.target.value)} />
        </label>
      )}
      <label className="flex items-start gap-2">
        <input type="checkbox" checked={locked} onChange={(e) => onLock(e.target.checked)} className="mt-0.5 size-4 accent-primary" />
        <span>Locked
          <span className="mt-0.5 block text-xs leading-snug text-muted">The {word} stays as it is, for people and for AI. Its variables still fill.</span>
        </span>
      </label>
    </div>
  );
}

function MakeVariable({ disabled, onMake }: { disabled: boolean; onMake: (name: string) => void }) {
  const [name, setName] = useState("");
  if (disabled) return <p className="text-xs leading-snug text-muted">This element holds a variable. Edit its sample value under Variables.</p>;
  return (
    <div className="border-t border-border pt-3">
      <label htmlFor="make-variable" className="section-label mb-1.5 block">Make variable</label>
      <div className="flex gap-1.5">
        <Input id="make-variable" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) onMake(name); }}
          placeholder="e.g. client.name" />
        <Button onClick={() => onMake(name)} disabled={!name.trim()} className="h-8">Make</Button>
      </div>
      <p className="mt-1.5 text-xs leading-snug text-muted">Replaces this text with <code>{"{{name}}"}</code> and keeps it as the sample value.</p>
    </div>
  );
}

// ── helpers ──
function IconMini({ onClick, children, danger, title }: { onClick: () => void; children: React.ReactNode; danger?: boolean; title: string }) {
  return (
    <button onClick={(e) => { e.stopPropagation(); onClick(); }} title={title} aria-label={title}
      className={`grid size-6 place-items-center rounded-sm bg-surface text-muted shadow-raised ${danger ? "hover:text-danger" : "hover:text-foreground"}`}>
      {children}
    </button>
  );
}
function Group({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return <section><h2 className="section-label mb-2">{label}</h2><div className="space-y-2">{children}</div></section>;
}
function ColorRow({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex items-center gap-2">
      <span className="flex-1 text-sm">{label}</span>
      <input type="color" aria-label={`${label}, picker`} value={value} onChange={(e) => onChange(e.target.value)} className="size-8 shrink-0 cursor-pointer rounded-sm bg-surface p-1 shadow-edge" />
      <Input aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="data !w-24" />
    </div>
  );
}
function SelectRow({ label, value, options, onChange, valueToLabel }: { label: string; value: string; options: string[]; onChange: (v: string) => void; valueToLabel?: (v: string) => string }) {
  const shown = valueToLabel ? valueToLabel(value) : value;
  return (
    <label className="flex items-center gap-2">
      <span className="flex-1 text-sm">{label}</span>
      <Select value={shown} onChange={(e) => onChange(e.target.value)} className="!w-40">
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </Select>
    </label>
  );
}
function SliderRow({ label, value, min, max, unit, onChange }: { label: string; value: number; min: number; max: number; unit: string; onChange: (v: number) => void }) {
  // Drag the slider OR type an exact value. A local draft lets you type a
  // multi-digit number without it being clamped on each keystroke; we clamp +
  // commit on blur / Enter.
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const clamp = (n: number) => Math.max(min, Math.min(max, n));
  const commit = () => {
    const n = parseInt(draft, 10);
    const v = clamp(Number.isFinite(n) ? n : value);
    onChange(v); setDraft(String(v));
  };
  return (
    <div className="flex items-center gap-2">
      <span className="flex-1 text-sm">{label}</span>
      <input type="range" aria-label={label} min={min} max={max} value={value} onChange={(e) => onChange(parseInt(e.target.value, 10))} className="w-20 accent-primary" />
      <span className="flex items-center gap-1">
        <input type="number" aria-label={`${label}, ${unit}`} min={min} max={max} value={draft}
          onChange={(e) => setDraft(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          className={`data h-8 w-14 px-2 text-right ${fieldClass}`} />
        <span className="text-xs text-muted">{unit}</span>
      </span>
    </div>
  );
}
