// Pins: the session's `--feature` list, placed or bare.
import assert from "node:assert/strict";
import test from "node:test";

import { addPin, gridForm, pinCells, pinLabel, removePin } from "../js/pins.js";

const BARE = { answer: "ROSE", row: null, col: null, dir: null };
const PLACED = { answer: "LEARNING", row: 2, col: 6, dir: "down" };

test("addPin appends a bare pin when no place is given", () => {
  const pins = addPin([], "ROSE");
  assert.deepEqual(pins, [BARE]);
});

test("addPin appends a placed pin and leaves the input untouched", () => {
  const start = [BARE];
  const pins = addPin(start, "LEARNING", { row: 2, col: 6, dir: "down" });
  assert.deepEqual(pins, [BARE, PLACED]);
  assert.deepEqual(start, [BARE]);
});

test("addPin refuses an answer already pinned, in its grid form", () => {
  const pins = [{ answer: "ATTABOY", row: null, col: null, dir: null }];
  assert.throws(() => addPin(pins, "ATTA-BOY"), /already pinned/);
});

test("addPin refuses an empty answer or a non-string", () => {
  assert.throws(() => addPin([], " - "), /names no answer/);
  assert.throws(() => addPin([], 7), TypeError);
});

test("a place must be a whole cell and a direction", () => {
  for (const place of [
    { row: -1, col: 0, dir: "down" },
    { row: 0, col: 1.5, dir: "down" },
    { row: 0, col: 0, dir: "diagonal" },
  ]) {
    assert.throws(() => addPin([], "ROSE", place), RangeError);
  }
});

test("removePin refuses an index off the list", () => {
  assert.throws(() => removePin([BARE], 1), RangeError);
  assert.throws(() => removePin([BARE], -1), RangeError);
  assert.throws(() => removePin([BARE], 0.5), RangeError);
});

test("removePin drops one pin and keeps the rest in order", () => {
  assert.deepEqual(removePin([BARE, PLACED], 0), [PLACED]);
});

test("pinLabel reads 1-based, as the editor's cell labels do", () => {
  assert.equal(pinLabel(PLACED), "LEARNING, row 3, column 7, down");
  assert.equal(pinLabel(BARE), "ROSE, anywhere");
});

test("gridForm closes up spaces, hyphens and apostrophes only", () => {
  assert.equal(gridForm("ATTA-BOY"), "ATTABOY");
  assert.equal(gridForm(" O'ER  THE\tTOP "), "OERTHETOP");
  assert.equal(gridForm("chalk"), "chalk");
});

test("pinCells walks the answer's grid form from its start", () => {
  assert.deepEqual(pinCells({ answer: "A-B C", row: 1, col: 2, dir: "down" }), [
    [1, 2],
    [2, 2],
    [3, 2],
  ]);
  assert.deepEqual(pinCells({ answer: "AB", row: 0, col: 4, dir: "across" }), [
    [0, 4],
    [0, 5],
  ]);
  assert.deepEqual(pinCells(BARE), []);
});
