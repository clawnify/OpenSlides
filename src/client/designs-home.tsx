import { FileText, Plus, Presentation } from "lucide-react";
import { useState } from "react";
import { useHostChanges } from "@clawnify/app/client";

export interface Design {
  id: string;
  title: string;
  format: string;
  updated_at: string;
}

export const deckHref = (id: string) => `/?deck=${encodeURIComponent(id)}`;
const PAGE_SIZE = 12;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export function DesignsHome({ designs, open, create, refresh }: {
  designs: Design[];
  open: (id: string) => void;
  create: (format: string) => void;
  refresh: () => void;
}) {
  useHostChanges(refresh);
  const [page, setPage] = useState(0);
  const pages = Math.ceil(designs.length / PAGE_SIZE);
  const current = Math.min(page, Math.max(0, pages - 1));
  const visible = designs.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);

  return (
    <main className="min-h-0 flex-1 overflow-y-auto bg-surface text-ink">
      <div className="mx-auto max-w-6xl px-4 py-6 sm:px-8 sm:py-10">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-heading-1 font-semibold tracking-tight">All designs</h1>
          <div className="flex flex-wrap gap-2">
            <button onClick={() => create("16:9")} className="flex items-center gap-2 rounded-md bg-ink px-3 py-2 text-sm font-medium text-surface hover:bg-ink-hover">
              <Plus size={16} /> New deck
            </button>
            <button onClick={() => create("a4-portrait")} className="flex items-center gap-2 rounded-md bg-surface px-3 py-2 text-sm font-medium shadow-edge hover:bg-surface-sunken">
              <FileText size={16} /> New A4 document
            </button>
          </div>
        </div>
        {designs.length === 0 ? (
          <div className="rounded-lg border border-dashed border-edge py-16 text-center">
            <Presentation aria-hidden="true" size={28} className="mx-auto mb-3 text-muted" />
            <p className="font-medium">No designs yet</p>
            <p className="mt-1 text-sm text-muted">Create a deck or an A4 document to get started.</p>
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {visible.map((design) => {
              const document = design.format === "a4-portrait";
              const Icon = document ? FileText : Presentation;
              const updated = new Date(design.updated_at.replace(" ", "T") + "Z");
              return (
                <li key={design.id} className="min-w-0">
                  <a href={deckHref(design.id)} onClick={(e) => {
                    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    open(design.id);
                  }} className="block overflow-hidden rounded-lg bg-surface p-px shadow-edge hover:outline hover:outline-edge focus-visible:outline-2 focus-visible:outline-offset-2">
                    <div aria-hidden="true" className="flex aspect-video items-center justify-center overflow-hidden rounded-t-lg bg-surface-sunken" inert>
                      <iframe title="First page" tabIndex={-1} loading="lazy" sandbox="allow-scripts"
                        src={`/api/decks/${encodeURIComponent(design.id)}/view?only=0&thumb=1&sample=1`}
                        className={`pointer-events-none h-full border-0 ${document ? "aspect-[210/297]" : "w-full"}`} />
                    </div>
                    <div className="p-4">
                      <h2 className="truncate text-sm font-semibold">{design.title || "Untitled"}</h2>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                        <Icon aria-hidden="true" size={14} />
                        <span>{document ? "A4 document" : "Slide deck"}</span>
                        {Number.isFinite(updated.getTime()) && <span>· Updated <time dateTime={updated.toISOString()}>{dateFormat.format(updated)}</time></span>}
                      </div>
                    </div>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
        {pages > 1 && (
          <nav aria-label="Design pages" className="mt-5 flex items-center justify-end gap-4 text-sm">
            <button disabled={!current} onClick={() => setPage(current - 1)} className="disabled:opacity-40">Previous</button>
            <span aria-live="polite">{current + 1} of {pages}</span>
            <button disabled={current + 1 === pages} onClick={() => setPage(current + 1)} className="disabled:opacity-40">Next</button>
          </nav>
        )}
      </div>
    </main>
  );
}
