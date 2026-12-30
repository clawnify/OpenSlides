import { describe, expect, it } from "vitest";
import { contentMark, isBlank, lockBroken, pageSettings, pageTitle, pageWhen, setPageSettings, typedFigures, typedGaps } from "./pages";
import { collectFields, fillPages, pageOn } from "./variables";
import { revealDoc } from "./reveal";
import { FORMATS } from "./formats";
import { expandStyles, shareStyles, sketchValues } from "./ai";

const cover = `<div class="fixed"><h1>{{client}}</h1></div>`;
const optional = `<!-- html -->\n<!-- .slide: data-if="pages.sale" data-name="Sale prices" -->\n<div class="fixed"><h2>Sale</h2><p>{{sale_text}}</p></div>`;
const flowing = `<!-- .slide: data-flow data-if="pages.terms" -->\n<div style="padding:0 9%"><p>Long terms</p></div>`;
const deck = [cover, optional, flowing];

const sheets = (pages: string[]) => {
  const html = revealDoc({ mode: "print", content: pages.join("\n\n---\n\n"), theme: "white", format: FORMATS["a4-portrait"], brandHeadHtml: "", brandLogoHtml: "", nav: { mode: "none" } });
  return { fixed: html.split(`<div class="pdf-page">`).length - 1, flowing: html.split(`<div class="pdf-flow">`).length - 1 };
};

describe("optional pages", () => {
  it("leaves out a page that is off, whatever it is missing, with no empty sheet", () => {
    const off = fillPages(deck, { client: "Acme" }, { strict: true });
    expect(off.missing).toEqual([]);
    expect(off.pages.map(Boolean)).toEqual([true, false, false]);
    expect(sheets(off.pages)).toEqual({ fixed: 1, flowing: 0 });
  });

  it("puts a page in when its value is set, and then needs its values", () => {
    const gap = fillPages(deck, { client: "Acme", pages: { sale: true } }, { strict: true });
    expect(gap.missing).toEqual(["sale_text"]);
    const on = fillPages(deck, { client: "Acme", pages: { sale: true, terms: true }, sale_text: "Up" }, { strict: true });
    expect(on.missing).toEqual([]);
    expect(sheets(on.pages)).toEqual({ fixed: 2, flowing: 1 });
  });

  it("reads a flat key and text flags like any other data-if", () => {
    expect(pageOn(optional, { "pages.sale": "true" })).toBe(true);
    expect(pageOn(optional, { pages: { sale: "false" } })).toBe(false);
    expect(pageOn(cover, {})).toBe(true);
  });

  it("leaves no empty sheet when a data-if hides everything on a continuing page", () => {
    const page = `<!-- .slide: data-flow -->\n<div data-if="terms"><p>Long</p></div>\n<aside class="notes">Say this</aside>`;
    expect(sheets(fillPages([cover, page], { client: "A" }, { strict: true }).pages)).toEqual({ fixed: 1, flowing: 0 });
  });

  it("keeps a page that is only a background image", () => {
    const page = `<!-- .slide: data-background-image="assets/x.png" -->`;
    expect(fillPages([page], {}, { strict: true }).pages).toEqual([page]);
  });

  it("lists the switch as a flag and everything on the page as optional", () => {
    const { fields, problems } = collectFields(deck);
    expect(problems).toEqual([]);
    expect(fields.map((f) => [f.name, f.type, f.optional])).toEqual([["client", "text", false], ["pages.sale", "flag", true], ["sale_text", "text", true], ["pages.terms", "flag", true]]);
    expect(collectFields([`<!-- .slide: data-if="no good" --><p>x</p>`]).problems).toHaveLength(1);
  });
});

describe("page settings", () => {
  it("round-trips, and leaves the rest of the line and the page alone", () => {
    const page = `<!-- html -->\n<!-- .slide: data-flow data-background-color="#fff" -->\n<div data-if="x">A</div>`;
    expect(pageSettings(page)).toEqual({ when: null, name: "", locked: false }); // the div's data-if is not the page's
    const set = setPageSettings(page, { when: "pages.a", name: `50 "off" --> <b>`, locked: true });
    expect(pageSettings(set)).toEqual({ when: "pages.a", name: `50 "off" --> <b>`, locked: true });
    expect(set).toContain(`data-flow data-background-color="#fff"`);
    expect(setPageSettings(set, { when: null, name: "", locked: false })).toBe(page);
  });

  it("adds and removes the line on a page without one", () => {
    const set = setPageSettings("<p>A</p>", { locked: true });
    expect(set).toBe(`<!-- .slide: data-locked -->\n<p>A</p>`);
    expect(setPageSettings(set, { locked: false })).toBe("<p>A</p>");
  });

  it("names a page by its setting, its heading or its number", () => {
    expect(pageTitle(optional, 1)).toBe("Sale prices");
    expect(pageTitle(`<h2 class="x">Good <em>news</em></h2>`, 1)).toBe("Good news");
    expect(pageTitle("<h1>{{month}} at a glance</h1>", 1)).toBe("at a glance");
    expect(pageTitle("<h1>{{client}}</h1>", 1)).toBe("Page 2");
    expect(pageTitle("<p>x</p>", 1)).toBe("Page 2");
  });

  it("makes a free value name from a page's name", () => {
    expect(pageWhen("Actieprijzen & korting")).toBe("pages.actieprijzen_korting");
    expect(pageWhen("Één", ["pages.een"])).toBe("pages.een_2");
    expect(pageWhen("2026")).toBe("pages.p_2026");
    expect(pageWhen("!!")).toBe("pages.page");
  });
});

describe("locked pages", () => {
  const locked = setPageSettings(optional, { locked: true });
  it("lets everything else change, and the locked page move", () => {
    expect(lockBroken([cover, locked], [locked, cover + "<p>new</p>", flowing])).toBeNull();
  });
  it("refuses changing, removing, unlocking or adding one", () => {
    expect(lockBroken([locked], [locked.replace("Sale</h2>", "Deal</h2>")])).toContain("Sale prices");
    expect(lockBroken([locked, cover], [cover])).toContain("locked");
    expect(lockBroken([locked], [optional])).toContain("locked");
    expect(lockBroken([optional], [locked])).toContain("Only a person");
  });
});

describe("typed figures", () => {
  it("finds amounts, percentages and chart data, not variables, styles or plain numbers", () => {
    expect(typedFigures(`<p>Up 12,5% to €1.200 and 3.5</p>`)).toEqual(["12,5%", "€1.200", "3.5"]);
    expect(typedFigures(`<div data-chart='{"data":[1,2]}'></div>`)).toEqual(["chart data"]);
    expect(typedFigures(`<style>.a{width:50%}</style><div style="width:{{w}}%" data-chart="{{chart}}"><h2>Top 5, ISO 9001</h2>{{growth}} {{amount}}</div><aside class="notes">about 10%</aside>`)).toEqual([]);
  });
});

it("spots a dash typed where a figure belongs, not one between two values", () => {
  expect(typedGaps(`<tr data-each="rows"><td>{{units}}</td><td class="num"> — </td></tr>`)).toBe(true);
  expect(typedGaps(`<div class="value">N/A</div>`)).toBe(true);
  expect(typedGaps(`<p><b>{{from}}</b> – <b>{{to}}</b></p><td>{{change}}</td><!-- <td>-</td> -->`)).toBe(false);
});

it("spots blank pages and changed content", () => {
  expect(isBlank(`<!-- .slide: data-flow -->\n \n<aside class="notes">x</aside>`)).toBe(true);
  expect(isBlank(`<img src="a">`)).toBe(false);
  expect(contentMark("a")).not.toBe(contentMark("b"));
  expect(contentMark("same")).toBe(contentMark("same"));
});

describe("the page writer's shortcuts", () => {
  it("points repeated style blocks at the first page that has them, and back", () => {
    const pages = [`<div><style>.a{}</style>A</div>`, `<div><style>.a{}</style>B</div>`, `<div><style>.b{}</style>C</div>`, `<p>D</p>`];
    const shared = shareStyles(pages);
    expect(shared).toEqual([pages[0], `<div><style data-same-as="0"></style>B</div>`, pages[2], pages[3]]);
    expect(shared.map((p) => expandStyles(p, pages))).toEqual(pages);
    expect(expandStyles(`<style data-same-as="3"></style>`, pages)).toContain("data-same-as"); // no such block: the check refuses it
  });
  it("shows the shape of long lists, not all of them", () => {
    expect(sketchValues({ rows: [1, 2, 3, 4], t: "x" })).toEqual({ rows: [1, 2, 3, "… 4 items in all"], t: "x" });
  });
});
