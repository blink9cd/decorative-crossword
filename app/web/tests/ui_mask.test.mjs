// The mask editor's DOM half, in jsdom against the shipped index.html.
import assert from "node:assert/strict";
import test from "node:test";

import { MAX_SIDE } from "../js/mask.js";
import { cellLabel, mountMaskEditor, pinLetters } from "../js/ui_mask.js";
import {
  cellAt,
  key,
  labels,
  loadPage,
  maskElements,
  mouse,
} from "./dom_helpers.mjs";

/**
 * A mounted editor on a fresh page, with every change recorded. Its `api`
 * adds `getMask`, the mask last set or reported, read as the page reads it:
 * through `onChange`, since the editor itself exposes no getter.
 */
function editor(mask = ["X.", ".."]) {
  const win = loadPage();
  const doc = win.document;
  const els = maskElements(doc);
  const changes = [];
  let shown = [...mask];
  const mounted = mountMaskEditor(doc, els, (next) => {
    changes.push([...next]);
    shown = [...next];
  });
  const api = {
    ...mounted,
    /** @param {readonly string[]} next */
    setMask(next) {
      shown = [...next];
      mounted.setMask(next);
    },
    getMask: () => shown,
  };
  api.setMask(mask);
  return { win, doc, els, api, changes };
}

test("a cell's label counts from 1 and names its state and pinned letter", () => {
  assert.equal(cellLabel(2, 4, ".", ""), "row 3, column 5, free");
  assert.equal(cellLabel(0, 0, "X", ""), "row 1, column 1, forbidden");
  assert.equal(cellLabel(0, 1, ".", "L"), "row 1, column 2, free, pinned L");
});

test("pin letters follow each placed pin; the first pin wins a crossing", () => {
  const letters = pinLetters([
    { answer: "AB", row: 0, col: 0, dir: "across" },
    { answer: "CD", row: 0, col: 1, dir: "down" },
    { answer: "BARE", row: null, col: null, dir: null },
  ]);
  assert.deepEqual(Object.fromEntries(letters), {
    "0,0": "A",
    "0,1": "B",
    "1,1": "D",
  });
});

test("setMask draws one labeled button per cell, one of them tabbable", () => {
  const { doc, els } = editor();
  assert.deepEqual(labels(doc), [
    "row 1, column 1, forbidden",
    "row 1, column 2, free",
    "row 2, column 1, free",
    "row 2, column 2, free",
  ]);
  const tabbable = [...doc.querySelectorAll("#mask-grid button")].map(
    (b) => b.tabIndex,
  );
  assert.deepEqual(tabbable, [0, -1, -1, -1]);
  assert.equal(cellAt(doc, 0, 0).classList.contains("masked"), true);
  assert.equal(els.grid.style.getPropertyValue("--cols"), "2");
  assert.equal(els.rows.value, "2");
  assert.equal(els.cols.value, "2");
  assert.equal(els.hint.hidden, true);
  assert.equal(els.undo.disabled, true);
});

test("an empty mask draws no cells and shows the size hint", () => {
  const { doc, els } = editor([]);
  assert.equal(doc.querySelectorAll("#mask-grid button").length, 0);
  assert.equal(els.hint.hidden, false);
  assert.equal(els.rows.value, "");
});

test("a press and drag paints one stroke that undoes and redoes as one", () => {
  const { win, doc, els, api, changes } = editor(["...", "..."]);
  mouse(win, cellAt(doc, 0, 0), "pointerdown");
  mouse(win, cellAt(doc, 0, 1), "pointerover");
  mouse(win, cellAt(doc, 0, 1), "pointerover"); // already painted: no change
  mouse(win, els.grid, "pointerover"); // the grid's gaps are not cells
  mouse(win, doc.body, "pointerup");
  assert.deepEqual(api.getMask(), ["XX.", "..."]);
  assert.equal(changes.length, 2);
  assert.equal(doc.activeElement, cellAt(doc, 0, 0));
  assert.equal(els.undo.disabled, false);
  mouse(win, els.undo, "click");
  assert.deepEqual(api.getMask(), ["...", "..."]);
  assert.equal(els.redo.disabled, false);
  mouse(win, els.redo, "click");
  assert.deepEqual(api.getMask(), ["XX.", "..."]);
});

test("a drag that starts on a forbidden cell paints free", () => {
  const { win, doc, api } = editor(["XX"]);
  mouse(win, cellAt(doc, 0, 1), "pointerdown");
  mouse(win, cellAt(doc, 0, 0), "pointerover");
  mouse(win, doc.body, "pointercancel");
  mouse(win, doc.body, "pointerup"); // no stroke open: nothing to file
  assert.deepEqual(api.getMask(), [".."]);
});

test("a touch pointer's capture is released so the drag reaches other cells", () => {
  const { win, doc } = editor();
  const cell = cellAt(doc, 1, 1);
  const released = [];
  cell.hasPointerCapture = () => true;
  cell.releasePointerCapture = (id) => released.push(id);
  mouse(win, cell, "pointerdown");
  assert.equal(released.length, 1);
});

test("a secondary button, the grid itself, or a hover without a press changes nothing", () => {
  const { win, doc, els, changes } = editor();
  mouse(win, cellAt(doc, 0, 1), "pointerdown", { button: 2 });
  mouse(win, els.grid, "pointerdown");
  mouse(win, cellAt(doc, 0, 1), "pointerover");
  assert.equal(changes.length, 0);
});

test("a keyboard click switches a cell; a mouse click is left to pointerdown", () => {
  const { win, doc, els, api } = editor();
  mouse(win, cellAt(doc, 1, 0), "click", { detail: 1 });
  assert.deepEqual(api.getMask(), ["X.", ".."]);
  mouse(win, els.grid, "click", { detail: 0 });
  mouse(win, cellAt(doc, 1, 0), "click", { detail: 0 });
  assert.deepEqual(api.getMask(), ["X.", "X."]);
  assert.equal(cellAt(doc, 1, 0).tabIndex, 0);
});

test("arrow keys move the focus and stop at the edges", () => {
  const { win, doc, els } = editor();
  const start = cellAt(doc, 0, 0);
  key(win, start, "ArrowLeft");
  assert.equal(doc.activeElement, start);
  key(win, start, "ArrowRight");
  assert.equal(doc.activeElement, cellAt(doc, 0, 1));
  const event = key(win, cellAt(doc, 0, 1), "ArrowDown");
  assert.equal(event.defaultPrevented, true);
  assert.equal(doc.activeElement, cellAt(doc, 1, 1));
  key(win, cellAt(doc, 1, 1), "ArrowDown");
  key(win, cellAt(doc, 1, 1), "ArrowUp");
  assert.equal(doc.activeElement, cellAt(doc, 0, 1));
  assert.equal(key(win, cellAt(doc, 0, 1), "a").defaultPrevented, false);
  assert.equal(key(win, els.grid, "ArrowUp").defaultPrevented, false);
});

test("the size fields resize the mask, and undo puts the old size back", () => {
  const { win, doc, els, api } = editor([]);
  els.rows.value = "2";
  els.rows.dispatchEvent(new win.Event("change"));
  assert.deepEqual(api.getMask(), []);
  els.cols.value = "3";
  key(win, els.cols, "Enter");
  assert.deepEqual(api.getMask(), ["...", "..."]);
  assert.equal(doc.querySelectorAll("#mask-grid button").length, 6);
  key(win, els.cols, "Tab");
  els.cols.dispatchEvent(new win.Event("change")); // same size: no edit
  for (const bad of ["0", "26", "1.5", "x"]) {
    els.rows.value = bad;
    els.rows.dispatchEvent(new win.Event("change"));
    assert.deepEqual(api.getMask(), ["...", "..."]);
  }
  mouse(win, els.undo, "click");
  assert.deepEqual(api.getMask(), []);
  assert.equal(els.hint.hidden, false);
});

test("an armed pick turns the next cell activation into a choice", () => {
  const { win, doc, els, api, changes } = editor();
  const picks = [];
  api.armPick((row, col) => picks.push([row, col]));
  assert.equal(els.grid.classList.contains("picking"), true);
  mouse(win, cellAt(doc, 1, 0), "pointerdown");
  assert.equal(els.grid.classList.contains("picking"), false);
  api.armPick((row, col) => picks.push([row, col]));
  mouse(win, cellAt(doc, 0, 1), "click", { detail: 0 });
  assert.deepEqual(picks, [
    [1, 0],
    [0, 1],
  ]);
  assert.equal(changes.length, 0);
  assert.equal(api.cancelPick(), false);
  api.armPick(() => assert.fail("canceled"));
  assert.equal(api.cancelPick(), true);
  mouse(win, cellAt(doc, 1, 1), "click", { detail: 0 });
  assert.deepEqual(api.getMask(), ["X.", ".X"]);
});

test("Cmd-Z undoes and Shift-Cmd-Z redoes, but never inside a text field", () => {
  const { win, doc, els, api } = editor();
  mouse(win, cellAt(doc, 1, 1), "click", { detail: 0 });
  const undo = key(win, cellAt(doc, 1, 1), "z", { metaKey: true });
  assert.equal(api.handleShortcut(undo), true);
  assert.deepEqual(api.getMask(), ["X.", ".."]);
  const redo = key(win, doc.body, "Z", { ctrlKey: true, shiftKey: true });
  assert.equal(api.handleShortcut(redo), true);
  assert.deepEqual(api.getMask(), ["X.", ".X"]);
  assert.equal(
    api.handleShortcut(key(win, els.rows, "z", { metaKey: true })),
    false,
  );
  assert.equal(api.handleShortcut(key(win, doc.body, "z")), false);
  assert.equal(
    api.handleShortcut(key(win, doc.body, "y", { metaKey: true })),
    false,
  );
  api.setMask(["."]);
  assert.equal(
    api.handleShortcut(key(win, doc.body, "z", { metaKey: true })),
    true,
  );
  assert.deepEqual(api.getMask(), ["."]);
});

test("an undo in the middle of a drag takes back that drag", () => {
  const { win, doc, api } = editor(["..."]);
  mouse(win, cellAt(doc, 0, 0), "pointerdown");
  mouse(win, cellAt(doc, 0, 1), "pointerover");
  api.handleShortcut(key(win, doc.body, "z", { metaKey: true }));
  assert.deepEqual(api.getMask(), ["..."]);
  mouse(win, cellAt(doc, 0, 2), "pointerover"); // the stroke is over
  assert.deepEqual(api.getMask(), ["..."]);
});

test("pins put their letters on the cells they cover", () => {
  const { doc, api } = editor(["...", "..."]);
  api.setPins([{ answer: "AB", row: 1, col: 1, dir: "across" }]);
  assert.equal(cellAt(doc, 1, 1).textContent, "A");
  assert.equal(
    cellAt(doc, 1, 2).getAttribute("aria-label"),
    "row 2, column 3, free, pinned B",
  );
  assert.equal(cellAt(doc, 0, 0).textContent, "");
});

test("mask problems are listed, with their line when they have one", () => {
  const { doc, api } = editor();
  api.setErrors([
    { line: 2, reason: "the row is short" },
    { line: null, reason: "<b>no</b> free cell" },
  ]);
  const items = [...doc.querySelectorAll("#mask-errors li")].map(
    (li) => li.textContent,
  );
  assert.deepEqual(items, ["line 2: the row is short", "<b>no</b> free cell"]);
  assert.equal(doc.querySelectorAll("#mask-errors b").length, 0);
});

test("a new mask drops a pending pick, so it cannot land in another project", () => {
  const { win, doc, els, api } = editor();
  api.armPick(() => assert.fail("the pick outlived its mask"));
  api.setMask([".."]);
  assert.equal(els.grid.classList.contains("picking"), false);
  mouse(win, cellAt(doc, 0, 1), "click", { detail: 0 });
  assert.deepEqual(api.getMask(), [".X"]);
  assert.equal(api.cancelPick(), false);
});

test("arming a pick puts the keyboard on the grid's tabbable cell", () => {
  const { win, doc, api } = editor();
  key(win, cellAt(doc, 0, 0), "ArrowDown");
  doc.getElementById("pin-place").focus();
  api.armPick(() => {});
  assert.equal(doc.activeElement, cellAt(doc, 1, 0));
  const empty = editor([]);
  empty.api.armPick(() => {}); // no cells: nothing to focus
  assert.equal(empty.els.grid.classList.contains("picking"), true);
});

test("the size fields' maximum is the mask model's MAX_SIDE", () => {
  const { els } = editor();
  assert.equal(els.rows.max, String(MAX_SIDE));
  assert.equal(els.cols.max, String(MAX_SIDE));
});

/** The texts of the mask's problem list. */
const problems = (doc) =>
  [...doc.querySelectorAll("#mask-errors li")].map((li) => li.textContent);

test("a mask of 26 rows draws no cells and says the picture is too tall", () => {
  const { doc, els, api } = editor(Array.from({ length: 26 }, () => ".."));
  assert.equal(doc.querySelectorAll("#mask-grid button").length, 0);
  assert.deepEqual(problems(doc), ["the picture has 26 rows; at most 25"]);
  // The fields show the size, so the operator can cut it to fit.
  assert.equal(els.rows.value, "26");
  assert.equal(els.cols.value, "2");
  // A backend list cannot hide the size problem while the mask is too big.
  api.setErrors([]);
  assert.deepEqual(problems(doc), ["the picture has 26 rows; at most 25"]);
});

test("a mask with a row of 26 columns draws no cells, wherever the row is", () => {
  const wide = ".".repeat(26);
  for (const mask of [
    [wide, wide],
    ["..", wide],
  ]) {
    const { win, doc, els, api } = editor(mask);
    assert.equal(doc.querySelectorAll("#mask-grid button").length, 0);
    assert.deepEqual(problems(doc), ["the picture has 26 columns; at most 25"]);
    api.setPins([{ answer: "AB", row: 0, col: 0, dir: "across" }]);
    assert.equal(doc.querySelectorAll("#mask-grid button").length, 0);
    // Columns shows the widest row, so one cut, even to the first row's width, draws it.
    assert.equal(els.cols.value, "26");
    els.cols.value = "2";
    els.cols.dispatchEvent(new win.Event("change"));
    assert.deepEqual(
      api.getMask(),
      mask.map((row) => row.slice(0, 2)),
    );
    assert.equal(doc.querySelectorAll("#mask-grid button").length, 4);
    assert.deepEqual(problems(doc), []);
    // Undo puts the too-big mask back undrawn, and Redo draws the cut again.
    els.undo.click();
    assert.deepEqual(api.getMask(), mask);
    assert.equal(doc.querySelectorAll("#mask-grid button").length, 0);
    assert.equal(els.cols.value, "26");
    assert.deepEqual(problems(doc), ["the picture has 26 columns; at most 25"]);
    els.redo.click();
    assert.equal(doc.querySelectorAll("#mask-grid button").length, 4);
    assert.equal(els.cols.value, "2");
    assert.deepEqual(problems(doc), []);
  }
});

test("a ragged mask inside the cap shows its widest row and cuts in one step", () => {
  const { win, doc, els, api } = editor(["..", "....."]);
  assert.equal(els.cols.value, "5");
  els.cols.value = "2";
  els.cols.dispatchEvent(new win.Event("change"));
  assert.deepEqual(api.getMask(), ["..", ".."]);
  assert.equal(els.cols.value, "2");
  assert.equal(doc.querySelectorAll("#mask-grid button").length, 4);
});

/** The reason a ragged mask of rows `narrowest` to `widest` cells wide is not drawn. */
const raggedText = (narrowest, widest) =>
  `the rows are ${narrowest} to ${widest} cells wide; press Return in Columns to give them one width`;

test("a ragged mask inside the cap draws no cells, whichever row is widest", () => {
  for (const mask of [
    ["....", "..", "...."],
    ["..", "....", "...."],
  ]) {
    const { doc, els, api } = editor(mask);
    // Drawn, a short row's cells would be off by one or missing: none are drawn.
    assert.equal(doc.querySelectorAll("#mask-grid button").length, 0);
    assert.deepEqual(problems(doc), [raggedText(2, 4)]);
    assert.equal(els.rows.value, "3");
    assert.equal(els.cols.value, "4");
    api.setErrors([{ line: 2, reason: "stale" }]);
    assert.deepEqual(problems(doc), [raggedText(2, 4)]);
  }
});

test("Enter on the Columns it already shows squares a ragged mask", () => {
  for (const mask of [
    ["....", "..", "...."],
    ["..", "....", "...."],
  ]) {
    const { win, doc, els, api, changes } = editor(mask);
    // The value is unchanged, so no change event fires: Enter is the path.
    key(win, els.cols, "Enter");
    assert.deepEqual(api.getMask(), ["....", "....", "...."]);
    assert.equal(changes.length, 1);
    assert.equal(doc.querySelectorAll("#mask-grid button").length, 12);
    assert.deepEqual(problems(doc), []);
    // Undo brings the ragged mask back undrawn; Redo draws the square one.
    els.undo.click();
    assert.deepEqual(api.getMask(), mask);
    assert.equal(doc.querySelectorAll("#mask-grid button").length, 0);
    assert.deepEqual(problems(doc), [raggedText(2, 4)]);
    els.redo.click();
    assert.equal(doc.querySelectorAll("#mask-grid button").length, 12);
    // Enter again on a square mask of the same size changes nothing.
    key(win, els.cols, "Enter");
    assert.equal(changes.length, 3);
  }
});

test("cutting a too-big mask to size draws it and shows the backend's list again", () => {
  const { win, doc, els, api, changes } = editor(
    Array.from({ length: 26 }, () => "..."),
  );
  api.setErrors([{ line: 1, reason: "stale" }]);
  assert.deepEqual(problems(doc), ["the picture has 26 rows; at most 25"]);
  els.rows.value = "25";
  els.rows.dispatchEvent(new win.Event("change"));
  assert.equal(api.getMask().length, 25);
  assert.equal(changes.length, 1);
  assert.equal(doc.querySelectorAll("#mask-grid button").length, 75);
  assert.deepEqual(problems(doc), ["line 1: stale"]);
});

test("out-of-range Rows or Columns shows an inline error and valid input clears it", () => {
  const { win, doc, els } = editor(["..", ".."]);
  els.rows.value = "99";
  els.rows.dispatchEvent(new win.Event("change"));
  assert.deepEqual(problems(doc), [
    `Rows and columns must be whole numbers from 1 to ${MAX_SIDE}.`,
  ]);
  els.rows.value = "3";
  els.rows.dispatchEvent(new win.Event("change"));
  assert.deepEqual(problems(doc), []);
  els.cols.value = "0";
  els.cols.dispatchEvent(new win.Event("change"));
  assert.deepEqual(problems(doc), [
    `Rows and columns must be whole numbers from 1 to ${MAX_SIDE}.`,
  ]);
  els.cols.value = "2";
  els.cols.dispatchEvent(new win.Event("change"));
  assert.deepEqual(problems(doc), []);
});
