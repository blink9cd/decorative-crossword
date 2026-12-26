// The results panel: picture, marked cells, report, warnings, Copy command.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  copyText,
  mountResults,
  overlaySize,
  svgDataUrl,
} from "../js/ui_results.js";
import { deferred, loadPage, mouse, settle } from "./dom_helpers.mjs";

const fixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../../samples/replies/${name}`, import.meta.url),
      "utf8",
    ),
  ).reply;
const SAMPLE = JSON.parse(
  readFileSync(new URL("../../samples/session.json", import.meta.url), "utf8"),
);
const CONTEXT = { pins: SAMPLE.pins, mask: SAMPLE.mask, round: 1 };

function panel(handlers = {}) {
  const win = loadPage();
  const doc = win.document;
  const byId = (id) => doc.getElementById(id);
  const els = {
    picture: byId("result-picture"),
    note: byId("result-note"),
    overlay: byId("overlay-grid"),
    report: byId("result-report"),
    warnings: byId("result-warnings"),
    copy: byId("copy-command"),
    command: byId("command-text"),
    section: byId("results"),
  };
  const events = [];
  const api = mountResults(doc, els, {
    commandText: handlers.commandText ?? (async () => "fill --seed 1"),
    copied: (ok, text) => events.push([ok, text]),
    clipboard: handlers.clipboard ?? {
      navigator: {},
    },
  });
  return { win, doc, els, api, events };
}

const marked = (doc, kind) =>
  [...doc.querySelectorAll(`#overlay-grid .mark-${kind}`)].map((cell) => [
    Number(cell.dataset.row),
    Number(cell.dataset.col),
  ]);

test("svgDataUrl percent-encodes the text as a data URL", () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg"><text>é #&amp;</text></svg>';
  const url = svgDataUrl(svg);
  assert.match(url, /^data:image\/svg\+xml;charset=utf-8,/);
  assert.equal(url.includes("<"), false);
  assert.equal(url.includes("#"), false);
  assert.equal(decodeURIComponent(url.slice(url.indexOf(",") + 1)), svg);
});

test("overlaySize takes the grid's rows, else the mask, and fits every cell", () => {
  assert.deepEqual(overlaySize(["ABC", "DEF"], [], []), { rows: 2, cols: 3 });
  assert.deepEqual(overlaySize(null, ["XX.", "..."], []), { rows: 2, cols: 3 });
  assert.deepEqual(
    overlaySize(null, ["X"], [{ row: 4, col: 2, kind: "gap" }]),
    { rows: 5, cols: 3 },
  );
  assert.deepEqual(overlaySize(null, [], []), { rows: 0, cols: 0 });
});

test("overlaySize never passes MAX_SIDE, however big the mask or rows", () => {
  const tall = Array.from({ length: 1000 }, () => "..");
  assert.deepEqual(overlaySize(null, tall, []), { rows: 25, cols: 2 });
  assert.deepEqual(overlaySize([".".repeat(1000)], [], []), {
    rows: 1,
    cols: 25,
  });
});

test("a fill shows its SVG as a data: image, its report, and its letters", () => {
  const page = panel();
  page.api.showReply(fixture("fill-exit0.json"), CONTEXT);
  const img = page.els.picture.querySelector("img");
  assert.match(img.getAttribute("src"), /^data:image\/svg\+xml;charset=utf-8,/);
  assert.equal(img.alt, "Round 1 as drawn");
  assert.equal(img.hidden, false);
  assert.match(page.els.report.textContent, /^Placed 7 of 28/);
  assert.equal(page.els.warnings.children.length, 0);
  const cells = page.doc.querySelectorAll("#overlay-grid .ocell");
  assert.equal(cells.length, 88);
  assert.equal(
    page.doc.querySelector('[data-row="0"][data-col="3"]').textContent,
    "R",
  );
  assert.deepEqual(marked(page.doc, "pin"), [
    [1, 5],
    [2, 5],
    [3, 5],
    [4, 5],
    [5, 5],
    [6, 5],
    [7, 5],
  ]);
});

test("a near miss lists its warnings and outlines missed and stray cells", () => {
  const page = panel();
  page.api.showReply(fixture("fill-exit1.json"), { ...CONTEXT, round: 2 });
  assert.match(page.els.report.textContent, /NOT CONFORMING/);
  assert.deepEqual(
    [...page.els.warnings.children].map((item) => item.textContent),
    fixture("fill-exit1.json").warnings,
  );
  assert.deepEqual(marked(page.doc, "missed"), [[3, 9]]);
  assert.deepEqual(marked(page.doc, "stray"), [[3, 9]]);
  const cell = page.doc.querySelector(
    '#overlay-grid [data-row="3"][data-col="9"]',
  );
  assert.equal(cell.getAttribute("role"), "img");
  assert.equal(
    cell.getAttribute("aria-label"),
    "row 4, column 10: Q, missed, stray",
  );
});

test("gaps and shade draw their overlays over the round's letters", () => {
  const page = panel();
  page.api.showReply(fixture("fill-exit0.json"), CONTEXT);
  page.api.showReply(fixture("gaps.json"), CONTEXT);
  assert.ok(marked(page.doc, "gap").length > 0);
  assert.equal(
    page.doc.querySelector('[data-row="0"][data-col="3"]').textContent,
    "R",
  );
  page.api.showReply(fixture("shade-word.json"), { ...CONTEXT, round: 2 });
  assert.deepEqual(marked(page.doc, "shade"), [
    [0, 3],
    [1, 7],
    [2, 7],
    [7, 5],
  ]);
  // Round 2's letters are not known here, so none show.
  assert.equal(
    page.doc.querySelector('[data-row="0"][data-col="3"]').textContent,
    "",
  );
  const masked = page.doc.querySelector('[data-row="0"][data-col="0"]');
  assert.equal(masked.classList.contains("masked"), true);
});

test("a word-list shade shows its report with no picture", () => {
  const page = panel();
  page.api.showReply(fixture("fill-exit0.json"), CONTEXT);
  const listed = fixture("shade-word.json");
  page.api.showReply(
    { ...listed, result: { ...listed.result, svg: null } },
    CONTEXT,
  );
  assert.equal(page.els.picture.querySelector("img").hidden, true);
  assert.match(page.els.note.textContent, /no picture/);
  assert.match(page.els.report.textContent, /Hidden word ROSE/);
});

test("a word-list shade with unrelated warnings still reports that a word list draws no picture", () => {
  const page = panel();
  const listed = fixture("shade-word.json");
  page.api.showReply(
    {
      ...listed,
      result: { ...listed.result, svg: null },
      warnings: ["cell 3,9 (Q) belongs to no entry"],
    },
    CONTEXT,
  );
  assert.equal(page.els.picture.querySelector("img").hidden, true);
  assert.match(page.els.note.textContent, /word list/);
  assert.doesNotMatch(page.els.note.textContent, /warnings/i);
});

test("a non-shade reply with omitted SVG shows an omission note rather than the word-list shade note", () => {
  const page = panel();
  const fill = fixture("fill-exit0.json");
  page.api.showReply(
    {
      ...fill,
      result: { ...fill.result, svg: null, svg_omitted: true },
      warnings: ["SVG omitted"],
    },
    CONTEXT,
  );
  assert.equal(page.els.picture.querySelector("img").hidden, true);
  assert.doesNotMatch(page.els.note.textContent, /word list/);
  assert.match(page.els.note.textContent, /omitted|warnings/i);
});

test("a grid-shade reply with omitted SVG and warnings shows the omission note rather than the word-list note", () => {
  const page = panel();
  const shaded = fixture("shade-word.json");
  page.api.showReply(
    {
      ...shaded,
      result: { ...shaded.result, svg: null, svg_omitted: true },
      warnings: ["SVG omitted: reply size limit"],
    },
    CONTEXT,
  );
  assert.equal(page.els.picture.querySelector("img").hidden, true);
  assert.doesNotMatch(page.els.note.textContent, /word list/);
  assert.match(page.els.note.textContent, /warnings/i);
});

test("a refusal keeps the picture and shows its report", () => {
  const page = panel();
  page.api.showReply(fixture("fill-exit0.json"), CONTEXT);
  page.api.showReply(fixture("refusal.json"), CONTEXT);
  assert.equal(page.els.picture.querySelector("img").hidden, false);
  assert.match(page.els.report.textContent, /--feature PROMISE/);
  assert.deepEqual(marked(page.doc, "missed"), []);
});

test("clear empties the panel; busy marks it", () => {
  const page = panel();
  page.api.showReply(fixture("fill-exit1.json"), CONTEXT);
  page.els.command.textContent = "fill --seed 1";
  page.api.clear();
  assert.equal(page.els.picture.querySelector("img").hidden, true);
  assert.equal(page.els.report.textContent, "");
  assert.equal(page.els.warnings.children.length, 0);
  assert.equal(page.els.overlay.children.length, 0);
  assert.equal(page.els.command.textContent, "");
  assert.match(page.els.note.textContent, /Fill to draw/);
  page.api.setBusy(true);
  assert.equal(page.els.section.getAttribute("aria-busy"), "true");
  assert.equal(page.els.copy.disabled, true);
  page.api.setBusy(false);
  assert.equal(page.els.section.hasAttribute("aria-busy"), false);
  assert.equal(page.els.copy.disabled, false);
});

test("report and warning text never becomes markup", () => {
  const page = panel();
  page.api.showReply(
    {
      action: "fill",
      exit: 2,
      report: "<img src=x onerror=alert(1)>",
      warnings: ["<b>w</b>"],
      result: {},
    },
    CONTEXT,
  );
  assert.equal(page.els.report.querySelector("img"), null);
  assert.equal(page.els.warnings.querySelector("b"), null);
  assert.equal(page.els.warnings.textContent, "<b>w</b>");
});

test("copyText writes the text, and fails softly", async () => {
  const written = [];
  const nav = { clipboard: { writeText: async (text) => written.push(text) } };
  assert.equal(await copyText(nav, Promise.resolve("fill")), true);
  assert.deepEqual(written, ["fill"]);
  assert.equal(await copyText(nav, Promise.resolve(null)), false);
  assert.equal(await copyText({}, Promise.resolve("fill")), false);
  const refusing = {
    clipboard: {
      writeText: async () => {
        throw new Error("not allowed");
      },
    },
  };
  assert.equal(await copyText(refusing, Promise.resolve("x")), false);
});

test("Copy command shows the line and reports whether it was copied", async () => {
  const written = [];
  const held = deferred();
  const page = panel({
    commandText: () => held.promise,
    clipboard: {
      navigator: {
        clipboard: { writeText: async (text) => written.push(text) },
      },
    },
  });
  mouse(page.win, page.els.copy, "click");
  held.resolve("python decorative_crossword.py fill --seed 1");
  await settle();
  assert.equal(
    page.els.command.textContent,
    "python decorative_crossword.py fill --seed 1",
  );
  assert.deepEqual(written, ["python decorative_crossword.py fill --seed 1"]);
  assert.deepEqual(page.events, [
    [true, "python decorative_crossword.py fill --seed 1"],
  ]);

  const failed = panel({ commandText: async () => null });
  mouse(failed.win, failed.els.copy, "click");
  await settle();
  assert.deepEqual(failed.events, [[false, null]]);
});

test("a reply missing its fields, or a ragged grid, still draws", () => {
  const page = panel();
  page.api.showReply(
    { action: "fill", exit: 0, result: { round: 1, rows: ["AB"] } },
    {
      pins: [],
      mask: ["XX", "..", "."],
      round: 1,
    },
  );
  assert.equal(page.els.report.textContent, "");
  assert.equal(page.els.warnings.children.length, 0);
  const cells = page.doc.querySelectorAll("#overlay-grid .ocell");
  assert.equal(cells.length, 2);
  page.api.showReply(
    { action: "preview", exit: 0 },
    {
      pins: [],
      mask: ["XX", "."],
      round: 2,
    },
  );
  const late = page.doc.querySelector(
    '#overlay-grid [data-row="1"][data-col="1"]',
  );
  assert.equal(late.classList.contains("masked"), false);
  assert.equal(late.textContent, "");
  page.api.showReply(
    { action: "preview", exit: 0, result: {} },
    {
      pins: [],
      mask: [],
      round: 2,
    },
  );
  assert.equal(page.els.overlay.children.length, 0);
});

test("copyText starts a ClipboardItem write at once, the text to follow", async () => {
  const written = [];
  class Item {
    constructor(parts) {
      this.parts = parts;
    }
  }
  const nav = {
    clipboard: {
      write(items) {
        written.push("write called");
        return items[0].parts["text/plain"].then(async (blob) => {
          written.push(await blob.text());
        });
      },
    },
  };
  const held = deferred();
  const copied = copyText(nav, held.promise, Item);
  // The write began before the text arrived, inside the click.
  assert.deepEqual(written, ["write called"]);
  held.resolve("fill --seed 1");
  assert.equal(await copied, true);
  assert.deepEqual(written, ["write called", "fill --seed 1"]);
  const empty = copyText(nav, Promise.resolve(null), Item);
  assert.equal(await empty, false);
  const refusing = {
    clipboard: {
      write: async () => {
        throw new Error("not allowed");
      },
    },
  };
  assert.equal(await copyText(refusing, Promise.resolve("x"), Item), false);
});

test("Copy command uses the window's ClipboardItem when it has one", async () => {
  const written = [];
  class Item {
    constructor(parts) {
      this.parts = parts;
    }
  }
  const page = panel({
    clipboard: {
      navigator: {
        clipboard: {
          write: async (items) =>
            written.push(await (await items[0].parts["text/plain"]).text()),
        },
      },
      ClipboardItem: Item,
    },
  });
  mouse(page.win, page.els.copy, "click");
  await settle();
  assert.deepEqual(written, ["fill --seed 1"]);
  assert.deepEqual(page.events, [[true, "fill --seed 1"]]);
});

test("a write refused before it reads a missing line leaves no unhandled rejection", async () => {
  const unhandled = [];
  const listen = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", listen);
  try {
    class Item {
      constructor(parts) {
        this.parts = parts;
      }
    }
    // The write refuses at once and never reads the item's promise.
    const nav = { clipboard: { write: () => Promise.reject(new Error("no")) } };
    assert.equal(await copyText(nav, Promise.resolve(null), Item), false);
    // Two macrotask turns: long enough for node to report a rejection
    // nobody handled, which it does once the microtask queue drains.
    await settle();
    await settle();
  } finally {
    process.off("unhandledRejection", listen);
  }
  assert.deepEqual(unhandled, []);
});
