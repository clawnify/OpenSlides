import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DesignsHome, type Design } from "./designs-home";

const render = (designs: Design[]) => renderToStaticMarkup(
  <DesignsHome designs={designs} open={() => {}} create={() => {}} refresh={() => {}} />,
);
const design = (id: string, format = "16:9"): Design => ({
  id, title: id, format, updated_at: "2026-11-30 09:00:00",
});

describe("All designs", () => {
  it("offers both creation formats in an empty library", () => {
    const html = render([]);
    expect(html).toContain("No designs yet");
    expect(html).toContain("New deck");
    expect(html).toContain("New A4 document");
    expect(html).not.toContain("<iframe");
  });

  it("links both formats to their editors and previews their first page", () => {
    const html = render([design("deck 1"), design("quote", "a4-portrait")]);
    expect(html).toContain('href="/?deck=deck%201"');
    expect(html).toContain('href="/?deck=quote"');
    expect(html).toContain("/api/decks/quote/view?only=0&amp;thumb=1");
    expect(html).toContain("Slide deck");
    expect(html).toContain("A4 document");
  });

  it("bounds the number of simultaneous previews in a larger library", () => {
    const html = render(Array.from({ length: 13 }, (_, i) => design(String(i))));
    expect(html.match(/<iframe /g)).toHaveLength(12);
    expect(html).toContain("Next</button>");
  });
});
