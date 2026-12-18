// The overlay cells drawn over a result, read from the reply fixtures in
// app/samples/replies.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { MAX_SIDE } from "../js/mask.js";
import { overlayFromReply } from "../js/overlay.js";

const here = dirname(fileURLToPath(import.meta.url));
const samples = join(here, "..", "..", "samples");

/** The inner backend reply of one Swift-to-page fixture. */
function reply(name) {
  const path = join(samples, "replies", `${name}.json`);
  return JSON.parse(readFileSync(path, "utf8")).reply;
}

const ofKind = (entries, kind) => entries.filter((e) => e.kind === kind);

test("a conforming fill draws nothing but the pins it is given", () => {
  assert.deepEqual(overlayFromReply(reply("fill-exit0")), []);
});

test("a near miss outlines its missed cell and its stray", () => {
  const entries = overlayFromReply(reply("fill-exit1"));
  assert.deepEqual(entries, [
    { row: 3, col: 9, kind: "missed" },
    { row: 3, col: 9, kind: "stray" },
  ]);
});

test("a gaps reply rings every cell of every pattern group, once", () => {
  const entries = overlayFromReply(reply("gaps"));
  // The first four groups: ?T, R?, ?R and ?E, as the fixture's report lists them.
  assert.deepEqual(entries.slice(0, 6), [
    { row: 0, col: 1, kind: "gap" },
    { row: 0, col: 4, kind: "gap" },
    { row: 0, col: 6, kind: "gap" },
    { row: 4, col: 2, kind: "gap" },
    { row: 0, col: 9, kind: "gap" },
    { row: 7, col: 4, kind: "gap" },
  ]);
  // 18 groups name 21 distinct cells.
  assert.equal(entries.length, 21);
  assert.equal(ofKind(entries, "gap").length, 21);
});

test("a shade reply marks the found word's cells", () => {
  const source = reply("shade-word");
  const entries = overlayFromReply(source);
  assert.deepEqual(
    entries,
    source.result.found[0].cells.map(([row, col]) => ({
      row,
      col,
      kind: "shade",
    })),
  );
});

test("a refusal draws nothing", () => {
  assert.deepEqual(overlayFromReply(reply("refusal")), []);
});

test("placed pins from the session are drawn along their answers", () => {
  const session = JSON.parse(
    readFileSync(join(samples, "session.json"), "utf8"),
  );
  const entries = overlayFromReply(reply("fill-exit1"), session.pins);
  assert.deepEqual(ofKind(entries, "pin"), [
    { row: 1, col: 5, kind: "pin" },
    { row: 2, col: 5, kind: "pin" },
    { row: 3, col: 5, kind: "pin" },
    { row: 4, col: 5, kind: "pin" },
    { row: 5, col: 5, kind: "pin" },
    { row: 6, col: 5, kind: "pin" },
    { row: 7, col: 5, kind: "pin" },
  ]);
});

test("malformed fields are skipped rather than drawn", () => {
  const entries = overlayFromReply({
    result: {
      missed: [{ reason: "x" }, { reason: "y", cells: [[1, 1], "bad"] }, null],
      strays: [[-1, 0], [1.5, 2], [2], [0, 0]],
      gaps: "nope",
      found: [{ word: "ROSE", cells: null }],
    },
  });
  assert.deepEqual(entries, [
    { row: 1, col: 1, kind: "missed" },
    { row: 0, col: 0, kind: "stray" },
  ]);
});

test("a reply with no result, or none at all, draws only the pins", () => {
  const pin = { answer: "AB", row: 0, col: 0, dir: "across" };
  assert.deepEqual(overlayFromReply({}), []);
  assert.deepEqual(overlayFromReply(null, [pin]), [
    { row: 0, col: 0, kind: "pin" },
    { row: 0, col: 1, kind: "pin" },
  ]);
});

test("a cell at or past the grid's largest side is skipped", () => {
  const entries = overlayFromReply({
    result: {
      strays: [
        [MAX_SIDE, 0],
        [0, MAX_SIDE],
        [MAX_SIDE - 1, MAX_SIDE - 1],
      ],
      gaps: [{ cells: [[1e9, 2]] }],
    },
  });
  assert.deepEqual(entries, [
    { row: MAX_SIDE - 1, col: MAX_SIDE - 1, kind: "stray" },
  ]);
});
