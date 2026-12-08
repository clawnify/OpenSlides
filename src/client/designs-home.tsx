import { FileText, Plus, Presentation } from "lucide-react";
import { useState } from "react";
import { useHostChanges } from "@clawnify/app/client";
import { Button, Empty, Toolbar } from "./ui";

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

  // The two ways to start: in the toolbar, or in the empty library's own way forward.
  const actions = (
    <>
      <Button onClick={() => create("a4-portrait")}><FileText size={16} /> New A4 document</Button>
      <Button variant="primary" onClick={() => create("16:9")}><Plus size={16} /> New deck</Button>
    </>
  );

  return (
    <>
    <Toolbar title="All designs" subtitle={designs.length ? <span className="data">{designs.length} {designs.length === 1 ? "design" : "designs"}</span> : null}>
      {designs.length ? actions : null}
    </Toolbar>
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        {designs.length === 0 ? (
          <Empty icon={<Presentation size={28} />} title="No designs yet"
            hint="Start a slide deck to present, or an A4 document to export as a PDF." action={actions} />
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
                  }} className="block overflow-hidden rounded-md bg-surface p-px shadow-edge hover:shadow-raised focus-visible:outline-2 focus-visible:outline-offset-2">
                    <div aria-hidden="true" className="flex aspect-video items-center justify-center overflow-hidden rounded-t-[11px] bg-sunken" inert>
                      <iframe title="First page" tabIndex={-1} loading="lazy" sandbox="allow-scripts"
                        src={`/api/decks/${encodeURIComponent(design.id)}/view?only=0&thumb=1&sample=1`}
                        className={`pointer-events-none h-full border-0 bg-canvas ${document ? "aspect-[210/297]" : "w-full"}`} />
                    </div>
                    <div className="p-4">
                      <h2 className="truncate text-[0.9375rem] font-semibold">{design.title || "Untitled"}</h2>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-muted">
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
          <nav aria-label="Design pages" className="mt-5 flex items-center justify-end gap-2 text-sm">
            <Button variant="ghost" disabled={!current} onClick={() => setPage(current - 1)}>Previous</Button>
            <span aria-live="polite" className="data text-muted">{current + 1} of {pages}</span>
            <Button variant="ghost" disabled={current + 1 === pages} onClick={() => setPage(current + 1)}>Next</Button>
          </nav>
        )}
      </div>
    </main>
    </>
  );
}
