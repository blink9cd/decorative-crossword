// The banks and pins panels' DOM halves, in jsdom against the shipped index.html.
import assert from "node:assert/strict";
import test from "node:test";

import { ANSWER_PAGE_SIZE, mountBanks, moveBank } from "../js/ui_banks.js";
import { findAnswer, MAX_PIN_CHOICES, mountPins } from "../js/ui_pins.js";
import { loadPage, mouse } from "./dom_helpers.mjs";

const texts = (doc, selector) =>
  [...doc.querySelectorAll(selector)].map((el) => el.textContent);

function banksPanel(canEdit = () => true) {
  const win = loadPage();
  const doc = win.document;
  const byId = (id) => doc.getElementById(id);
  const events = [];
  const api = mountBanks(
    doc,
    {
      list: byId("bank-list"),
      add: byId("bank-add"),
      errors: byId("bank-errors"),
      themes: byId("theme-list"),
      answers: byId("answer-list"),
      answerPager: byId("answer-pager"),
      answerCount: byId("answer-count"),
      answerPrev: byId("answer-prev"),
      answerNext: byId("answer-next"),
      editor: byId("bank-editor"),
      editorLabel: byId("bank-editor-label"),
      editorText: byId("bank-editor-text"),
      editorError: byId("bank-editor-error"),
      save: byId("bank-save"),
      revert: byId("bank-revert"),
      close: byId("bank-close"),
    },
    {
      canEdit,
      onAdd: () => events.push("add"),
      onChange: (banks) => events.push(banks),
      onEdit: (path) => events.push(["edit", path]),
      onSave: (path, text) => events.push(["save", path, text]),
      onAnswerPage: (offset) => events.push(["page", offset]),
    },
  );
  return { win, doc, api, events };
}

function pinsPanel(
  answers = [{ answer: "SWEETPEA", theme: null, written: "SWEET PEA" }],
) {
  const win = loadPage();
  const doc = win.document;
  const byId = (id) => doc.getElementById(id);
  const els = {
    answer: byId("pin-answer"),
    choices: byId("pin-choices"),
    dir: byId("pin-dir"),
    place: byId("pin-place"),
    bare: byId("pin-bare"),
    message: byId("pin-message"),
    list: byId("pin-list"),
  };
  const picks = [];
  const changes = [];
  const api = mountPins(doc, els, {
    armPick: (chosen) => picks.push(chosen),
    onChange: (pins) => changes.push(pins),
  });
  api.setAnswers(answers);
  return { win, doc, els, api, picks, changes };
}

test("moveBank swaps a bank with its neighbor and never leaves the list", () => {
  assert.deepEqual(moveBank(["a", "b", "c"], 2, -1), ["a", "c", "b"]);
  assert.deepEqual(moveBank(["a", "b"], 0, 1), ["b", "a"]);
  assert.deepEqual(moveBank(["a", "b"], 0, -1), ["a", "b"]);
  assert.deepEqual(moveBank(["a", "b"], 1, 1), ["a", "b"]);
});

test("the bank list shows each path with its move and remove buttons", () => {
  const { win, doc, api, events } = banksPanel();
  api.showBanks(["first.json", "<b>second</b>.json"]);
  assert.deepEqual(texts(doc, ".bank-path"), [
    "first.json",
    "<b>second</b>.json",
  ]);
  assert.equal(doc.querySelectorAll("#bank-list b").length, 0);
  const named = (label) =>
    doc.querySelector(`#bank-list [aria-label="${label}"]`);
  assert.equal(named("Move first.json up").disabled, true);
  assert.equal(named("Move <b>second</b>.json down").disabled, true);
  mouse(win, named("Move <b>second</b>.json up"), "click");
  mouse(win, named("Move first.json down"), "click");
  mouse(win, named("Remove first.json"), "click");
  mouse(win, doc.getElementById("bank-add"), "click");
  assert.deepEqual(events, [
    ["<b>second</b>.json", "first.json"],
    ["<b>second</b>.json", "first.json"],
    ["<b>second</b>.json"],
    "add",
  ]);
});

test("the banks' themes, answers, and errors show as text", () => {
  const { doc, api } = banksPanel();
  api.showContents({
    themes: {
      flowers: { label: "Flowers <b>x</b>", summary: "Spring <img src=x>" },
    },
    answers: [
      { answer: "TULIP", theme: "flowers", written: "TULIP" },
      { answer: "ROSE", theme: null, written: "ROSE" },
      { answer: "IRIS", theme: "constructor", written: "IRIS" },
    ],
    bank_errors: ["bad <b>bank</b>"],
  });
  assert.deepEqual(texts(doc, "#theme-list li"), [
    "Flowers <b>x</b>: Spring <img src=x>",
  ]);
  assert.deepEqual(texts(doc, "#answer-list li"), [
    "TULIP (Flowers <b>x</b>)",
    "ROSE",
    "IRIS",
  ]);
  assert.deepEqual(texts(doc, "#bank-errors li"), ["bad <b>bank</b>"]);
  assert.equal(
    doc.querySelectorAll(".bank-contents b, .bank-contents img").length,
    0,
  );
  api.showContents({});
  assert.equal(
    doc.querySelectorAll(".bank-contents li, #bank-errors li").length,
    0,
  );
});

test("bank answers paginate and cap rendered DOM items without freezing", () => {
  const { win, doc, api, events } = banksPanel();
  const pager = doc.getElementById("answer-pager");
  const count = doc.getElementById("answer-count");
  const prev = doc.getElementById("answer-prev");
  const next = doc.getElementById("answer-next");

  // Unpaginated huge payload is still capped at ANSWER_PAGE_SIZE DOM nodes.
  const huge = Array.from({ length: ANSWER_PAGE_SIZE + 50 }, (_, i) => ({
    answer: `W${i}`,
    theme: null,
    written: `W${i}`,
  }));
  api.showContents({ answers: huge, themes: {}, bank_errors: [] });
  assert.equal(
    doc.querySelectorAll("#answer-list li").length,
    ANSWER_PAGE_SIZE,
  );
  assert.equal(pager.hidden, false);
  assert.equal(
    count.textContent,
    `Showing 1-${ANSWER_PAGE_SIZE} of ${ANSWER_PAGE_SIZE + 50}`,
  );
  assert.equal(prev.disabled, true);
  assert.equal(next.disabled, false);

  // Backend-paginated slices step forward and back via onAnswerPage.
  api.showContents({
    answers: [
      { answer: "A1", theme: null, written: "A1" },
      { answer: "A2", theme: null, written: "A2" },
    ],
    themes: {},
    bank_errors: [],
    offset: 0,
    total_answers: 5,
    next_offset: 2,
    has_more: true,
  });
  assert.equal(pager.hidden, false);
  assert.equal(count.textContent, "Showing 1-2 of 5");
  mouse(win, next, "click");
  assert.deepEqual(events.at(-1), ["page", 2]);

  api.showContents({
    answers: [
      { answer: "A3", theme: null, written: "A3" },
      { answer: "A4", theme: null, written: "A4" },
    ],
    themes: {},
    bank_errors: [],
    offset: 2,
    total_answers: 5,
    next_offset: 4,
    has_more: true,
  });
  assert.equal(count.textContent, "Showing 3-4 of 5");
  assert.equal(prev.disabled, false);
  mouse(win, prev, "click");
  assert.deepEqual(events.at(-1), ["page", 0]);

  // Empty slice past offset still renders a sensible count.
  api.showContents({
    answers: [],
    themes: {},
    bank_errors: [],
    offset: 5,
    total_answers: 5,
    next_offset: 5,
    has_more: false,
  });
  assert.equal(count.textContent, "0 of 5");
  assert.equal(next.disabled, true);
});

test("isDirty reports unsaved edits only for the currently open bank", () => {
  const { win, doc, api } = banksPanel();
  assert.equal(api.isDirty("local.json"), false);
  api.openEditor("local.json", '{"a": 1}');
  assert.equal(api.isDirty("local.json"), false);
  const text = doc.getElementById("bank-editor-text");
  text.value = '{"a": 2}';
  text.dispatchEvent(new win.Event("input", { bubbles: true }));
  assert.equal(api.isDirty("local.json"), true);
  assert.equal(api.isDirty("./local.json"), true);
  assert.equal(api.isDirty("sub/../local.json"), true);
  assert.equal(api.isDirty("other.json"), false);

  // Symmetric normalization when activePath itself has leading ./ or redundant segments.
  api.openEditor("./local.json", '{"a": 1}');
  text.value = '{"a": 3}';
  text.dispatchEvent(new win.Event("input", { bubbles: true }));
  assert.equal(api.isDirty("local.json"), true);
  assert.equal(api.isDirty("./local.json"), true);
  api.closeEditorIf("local.json");
  assert.equal(doc.getElementById("bank-editor").hidden, true);
});

test("pager history updates only on rendered pages (double-click Prev and failed Next)", () => {
  const { win, doc, api, events } = banksPanel();
  const prev = doc.getElementById("answer-prev");
  const next = doc.getElementById("answer-next");
  const page = (offset, hasMore) => ({
    answers: [{ answer: `A${offset}`, theme: null, written: `A${offset}` }],
    themes: {},
    bank_errors: [],
    offset,
    total_answers: 6,
    next_offset: offset + 2,
    has_more: hasMore,
  });

  api.showContents(page(0, true));
  // Click Next, simulate failure (no showContents), then retry Next.
  mouse(win, next, "click");
  mouse(win, next, "click");
  assert.deepEqual(events.slice(-2), [
    ["page", 2],
    ["page", 2],
  ]);

  // Page 2 renders, then page 4 renders.
  api.showContents(page(2, true));
  api.showContents(page(4, false));

  // Double-click Prev before any response arrives: both request offset 2 (not 0/undefined).
  mouse(win, prev, "click");
  mouse(win, prev, "click");
  assert.deepEqual(events.slice(-2), [
    ["page", 2],
    ["page", 2],
  ]);

  // Once page 2 renders, Prev goes back to 0.
  api.showContents(page(2, true));
  mouse(win, prev, "click");
  assert.deepEqual(events.at(-1), ["page", 0]);
});

test("the banks' editor opens, tracks dirty state, reverts, saves, and closes", () => {
  const { win, doc, api, events } = banksPanel((p) => !p.startsWith("/"));
  api.showBanks(["local.json", "/ext/shared.json"]);
  const editLocal = doc.querySelector('[aria-label="Edit local.json"]');
  const editExt = doc.querySelector('[aria-label="Edit /ext/shared.json"]');
  assert.equal(editLocal.disabled, false);
  assert.equal(editExt.disabled, true);
  mouse(win, editLocal, "click");
  assert.deepEqual(events, [["edit", "local.json"]]);

  const editor = doc.getElementById("bank-editor");
  const text = doc.getElementById("bank-editor-text");
  const save = doc.getElementById("bank-save");
  const revert = doc.getElementById("bank-revert");
  const error = doc.getElementById("bank-editor-error");
  assert.equal(editor.hidden, true);

  api.openEditor("local.json", '{"a": 1}');
  assert.equal(editor.hidden, false);
  assert.equal(
    doc.getElementById("bank-editor-label").textContent,
    "Editing local.json",
  );
  assert.equal(text.value, '{"a": 1}');
  assert.equal(save.disabled, true);
  assert.equal(revert.disabled, true);

  text.value = '{"a": 2}';
  text.dispatchEvent(new win.Event("input", { bubbles: true }));
  assert.equal(save.disabled, false);
  assert.equal(revert.disabled, false);

  api.showEditError("local.json", '{"a": 2}', "bad json");
  assert.equal(error.textContent, "bad json");
  // Stale errors (wrong path or outdated draft text) are ignored.
  api.showEditError("other.json", '{"a": 2}', "wrong bank");
  api.showEditError("local.json", '{"a": 1}', "old draft");
  assert.equal(error.textContent, "bad json");
  mouse(win, revert, "click");
  assert.equal(text.value, '{"a": 1}');
  assert.equal(error.textContent, "");
  assert.equal(save.disabled, true);
  assert.equal(revert.disabled, true);

  text.value = '{"a": 3}';
  text.dispatchEvent(new win.Event("input", { bubbles: true }));
  mouse(win, save, "click");
  assert.deepEqual(events.at(-1), ["save", "local.json", '{"a": 3}']);

  // Stale markSaved for another bank is ignored.
  api.markSaved("other.json", '{"a": 3}');
  assert.equal(save.disabled, false);

  // If the operator edited again after saving, markSaved keeps the editor dirty.
  text.value = '{"a": 4}';
  api.showEditError("local.json", '{"a": 4}', "newer error");
  api.markSaved("local.json", '{"a": 3}');
  assert.equal(save.disabled, false);
  assert.equal(error.textContent, "newer error");

  api.markSaved("local.json", '{"a": 4}');
  assert.equal(save.disabled, true);
  assert.equal(revert.disabled, true);
  assert.equal(error.textContent, "");

  mouse(win, doc.getElementById("bank-close"), "click");
  assert.equal(editor.hidden, true);

  // Stale markSaved after closing the editor does not re-enable Save or Revert.
  api.markSaved("local.json", '{"a": 4}');
  assert.equal(save.disabled, true);
  assert.equal(revert.disabled, true);

  // closeEditorIf closes only when the named bank is currently open.
  api.openEditor("local.json", '{"a": 3}');
  api.closeEditorIf("other.json");
  assert.equal(editor.hidden, false);
  api.closeEditorIf("local.json");
  assert.equal(editor.hidden, true);

  // Removing the bank currently open in the editor closes it.
  api.openEditor("local.json", '{"a": 3}');
  api.showBanks(["/ext/shared.json"]);
  assert.equal(editor.hidden, true);

  // Saving when no bank is open is a no-op.
  const count = events.length;
  mouse(win, save, "click");
  assert.equal(events.length, count);
});

test("findAnswer matches the grid form, ignoring case and spacing", () => {
  const answers = [{ answer: "SWEETPEA", theme: null, written: "SWEET PEA" }];
  assert.deepEqual(findAnswer(answers, " sweet-pea "), { answer: "SWEETPEA" });
  assert.deepEqual(findAnswer(answers, "  "), {
    problem: "Type an answer from the chosen banks first.",
  });
  assert.deepEqual(findAnswer(answers, "rose"), {
    problem: "ROSE is not an answer in the chosen banks.",
  });
  assert.deepEqual(findAnswer(answers, "rose", true), { answer: "ROSE" });
});

test("pin choices cap datalist options on huge banks", () => {
  const { doc, api } = pinsPanel([]);
  const huge = Array.from({ length: MAX_PIN_CHOICES + 30 }, (_, i) => ({
    answer: `ANS${i}`,
    theme: null,
    written: `ANS${i}`,
  }));
  api.setAnswers(huge, true);
  assert.equal(
    doc.querySelectorAll("#pin-choices option").length,
    MAX_PIN_CHOICES,
  );
});

test("the answer choices come from the banks", () => {
  const { doc } = pinsPanel();
  const options = [...doc.querySelectorAll("#pin-choices option")].map(
    (o) => o.value,
  );
  assert.deepEqual(options, ["SWEETPEA"]);
});

test("placing a pin arms a start-cell pick, and the pick adds the pin", () => {
  const { win, doc, els, picks, changes } = pinsPanel();
  els.answer.value = "sweet pea";
  els.dir.value = "down";
  mouse(win, els.place, "click");
  assert.equal(
    els.message.textContent,
    "Choose the start cell for SWEETPEA, down. Escape cancels.",
  );
  picks[0](2, 3);
  assert.deepEqual(changes, [
    [{ answer: "SWEETPEA", row: 2, col: 3, dir: "down" }],
  ]);
  assert.deepEqual(texts(doc, "#pin-list li span"), [
    "SWEETPEA, row 3, column 4, down",
  ]);
  assert.equal(els.message.textContent, "");
});

test("a bare pin is added at once; an answer pinned twice is refused", () => {
  const { win, els, changes } = pinsPanel();
  els.answer.value = "SWEETPEA";
  mouse(win, els.bare, "click");
  mouse(win, els.bare, "click");
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0], [
    { answer: "SWEETPEA", row: null, col: null, dir: null },
  ]);
  assert.match(els.message.textContent, /already pinned/);
});

test("an answer outside the banks is refused before any pick", () => {
  const { win, els, picks, changes } = pinsPanel();
  els.answer.value = "zebra";
  mouse(win, els.place, "click");
  mouse(win, els.bare, "click");
  assert.equal(picks.length, 0);
  assert.equal(changes.length, 0);
  assert.equal(
    els.message.textContent,
    "ZEBRA is not an answer in the chosen banks.",
  );
});

test("a pin can be removed, and a loaded session's pins replace the list", () => {
  const { win, doc, api, changes } = pinsPanel();
  api.setPins([
    { answer: "ONE", row: null, col: null, dir: null },
    { answer: "TWO", row: 0, col: 0, dir: "across" },
  ]);
  mouse(win, doc.querySelector('[aria-label="Remove ONE"]'), "click");
  assert.deepEqual(changes, [
    [{ answer: "TWO", row: 0, col: 0, dir: "across" }],
  ]);
  assert.deepEqual(texts(doc, "#pin-list li span"), [
    "TWO, row 1, column 1, across",
  ]);
});

test("a pending placement can be canceled once", () => {
  const { win, els, api } = pinsPanel();
  assert.equal(api.cancelPlacement(), false);
  els.answer.value = "SWEETPEA";
  mouse(win, els.place, "click");
  assert.equal(api.cancelPlacement(), true);
  assert.equal(els.message.textContent, "Placement canceled.");
  assert.equal(api.cancelPlacement(), false);
});
