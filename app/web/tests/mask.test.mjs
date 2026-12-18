// The mask model: a list of row strings in the CLI's shape.txt alphabet.
import assert from "node:assert/strict";
import test from "node:test";

import {
  FREE,
  MASKED,
  MAX_SIDE,
  oversizeReason,
  paintCells,
  raggedReason,
  resize,
  toggleCell,
  undoStack,
} from "../js/mask.js";

/**
 * An all-free mask of `rows` by `cols`.
 * @param {number} rows
 * @param {number} cols
 */
const blank = (rows, cols) =>
  Array.from({ length: rows }, () => FREE.repeat(cols));

test("the alphabet and the cap are the CLI's", () => {
  assert.equal(FREE, ".");
  assert.equal(MASKED, "X");
  assert.equal(MAX_SIDE, 25);
});

test("toggleCell flips one cell and leaves the input untouched", () => {
  const mask = blank(2, 2);
  const once = toggleCell(mask, 1, 0);
  assert.deepEqual(once, ["..", "X."]);
  assert.deepEqual(mask, ["..", ".."]);
  assert.deepEqual(toggleCell(once, 1, 0), ["..", ".."]);
});

test("toggleCell refuses a cell off the picture", () => {
  const mask = blank(2, 2);
  assert.throws(() => toggleCell(mask, 2, 0), RangeError);
  assert.throws(() => toggleCell(mask, 0, -1), RangeError);
  assert.throws(() => toggleCell(mask, 0.5, 0), RangeError);
});

test("paintCells sets every named cell to one value", () => {
  const mask = blank(2, 3);
  const painted = paintCells(
    mask,
    [
      [0, 0],
      [0, 2],
      [1, 1],
    ],
    MASKED,
  );
  assert.deepEqual(painted, ["X.X", ".X."]);
  assert.deepEqual(paintCells(painted, [[0, 0]], FREE), ["..X", ".X."]);
  assert.deepEqual(mask, ["...", "..."]);
});

test("paintCells refuses an unknown value or an off-picture cell", () => {
  const mask = blank(2, 2);
  assert.throws(() => paintCells(mask, [[0, 0]], "#"), TypeError);
  assert.throws(() => paintCells(mask, [[0, 5]], MASKED), RangeError);
});

test("resize keeps the top-left corner and pads with free cells", () => {
  const mask = ["X.", ".X"];
  assert.deepEqual(resize(mask, 3, 3), ["X..", ".X.", "..."]);
  assert.deepEqual(resize(mask, 1, 1), ["X"]);
  for (const [rows, cols] of [
    [0, 3],
    [3, 0],
    [26, 3],
    [3, 26],
    [1.5, 3],
    [3, Number.NaN],
  ]) {
    assert.throws(() => resize(mask, rows, cols), RangeError);
  }
});

test("undo takes a whole drag back in one step", () => {
  const history = undoStack();
  let mask = blank(2, 3);
  const before = mask;
  history.beginDrag(mask);
  for (const col of [0, 1, 2]) {
    mask = paintCells(mask, [[0, col]], MASKED);
  }
  history.endDrag(mask);
  assert.deepEqual(mask, ["XXX", "..."]);
  assert.equal(history.canUndo(), true);
  const undone = history.undo(mask);
  assert.deepEqual(undone, before);
  assert.equal(history.canUndo(), false);
  assert.deepEqual(history.redo(undone), ["XXX", "..."]);
});

test("single changes undo and redo one at a time", () => {
  const history = undoStack();
  const first = blank(1, 2);
  const second = toggleCell(first, 0, 0);
  const third = toggleCell(second, 0, 1);
  history.record(first, second);
  history.record(second, third);
  assert.deepEqual(history.undo(third), second);
  assert.deepEqual(history.undo(second), first);
  assert.equal(history.undo(first), null);
  assert.deepEqual(history.redo(first), second);
  assert.equal(history.canRedo(), true);
  assert.deepEqual(history.redo(second), third);
  assert.equal(history.redo(third), null);
});

test("a new change clears the redo side", () => {
  const history = undoStack();
  const first = blank(1, 1);
  const second = toggleCell(first, 0, 0);
  history.record(first, second);
  history.undo(second);
  history.record(first, ["X"]);
  assert.equal(history.canRedo(), false);
});

test("a change that changes nothing records nothing", () => {
  const history = undoStack();
  const mask = blank(1, 1);
  history.record(mask, [...mask]);
  history.beginDrag(mask);
  history.endDrag(mask);
  assert.equal(history.canUndo(), false);
});

test("record inside a drag is folded into the drag", () => {
  const history = undoStack();
  const first = blank(1, 2);
  history.beginDrag(first);
  const mid = toggleCell(first, 0, 0);
  history.record(first, mid);
  history.beginDrag(mid);
  const last = toggleCell(mid, 0, 1);
  history.endDrag(last);
  assert.deepEqual(history.undo(last), first);
  assert.equal(history.canUndo(), false);
});

test("undo during a drag closes the drag as one step first", () => {
  const history = undoStack();
  const first = blank(1, 2);
  const second = toggleCell(first, 0, 0);
  history.record(first, second);
  history.beginDrag(second);
  const dragged = toggleCell(second, 0, 1);
  assert.deepEqual(history.undo(dragged), second);
  assert.deepEqual(history.undo(second), first);
  history.endDrag(first);
  assert.equal(history.canUndo(), false);
  assert.deepEqual(history.redo(first), second);
  assert.deepEqual(history.redo(second), dragged);
});

test("redo during a drag closes the drag, which clears the redo side", () => {
  const history = undoStack();
  const first = blank(1, 2);
  const second = toggleCell(first, 0, 0);
  history.record(first, second);
  history.undo(second);
  history.beginDrag(first);
  const dragged = toggleCell(first, 0, 1);
  assert.equal(history.redo(dragged), null);
  assert.deepEqual(history.undo(dragged), first);
});

test("endDrag with no drag open records nothing", () => {
  const history = undoStack();
  history.endDrag(blank(1, 1));
  assert.equal(history.canUndo(), false);
});

test("the history keeps only the newest steps", () => {
  const history = undoStack(2);
  const states = [["."], ["X"], ["."], ["X"]];
  for (let index = 1; index < states.length; index += 1) {
    history.record(states[index - 1], states[index]);
  }
  assert.deepEqual(history.undo(states[3]), states[2]);
  assert.deepEqual(history.undo(states[2]), states[1]);
  assert.equal(history.undo(states[1]), null);
});

test("undoStack refuses a depth below one", () => {
  assert.throws(() => undoStack(0), RangeError);
});

test("oversizeReason names a side past MAX_SIDE, rows first", () => {
  assert.equal(oversizeReason(25, 25), null);
  assert.equal(oversizeReason(26, 3), "the picture has 26 rows; at most 25");
  assert.equal(oversizeReason(3, 26), "the picture has 26 columns; at most 25");
  assert.equal(oversizeReason(30, 30), "the picture has 30 rows; at most 25");
});

test("raggedReason names a mask's narrowest and widest rows, or null", () => {
  assert.equal(raggedReason([]), null);
  assert.equal(raggedReason(["..", ".."]), null);
  const reason = "press Return in Columns to give them one width";
  assert.equal(
    raggedReason(["...", ".", ".."]),
    `the rows are 1 to 3 cells wide; ${reason}`,
  );
  assert.equal(
    raggedReason([".", "...."]),
    `the rows are 1 to 4 cells wide; ${reason}`,
  );
});
