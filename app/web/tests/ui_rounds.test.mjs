// The rounds bar: stepping back and forth, Show, and Export.
import assert from "node:assert/strict";
import test from "node:test";

import { mountRounds, roundsLabel } from "../js/ui_rounds.js";
import { loadPage, mouse } from "./dom_helpers.mjs";

function bar() {
  const win = loadPage();
  const doc = win.document;
  const byId = (id) => doc.getElementById(id);
  const els = {
    back: byId("round-back"),
    forward: byId("round-forward"),
    label: byId("round-label"),
    show: byId("round-show"),
    exportSvg: byId("round-export"),
  };
  const events = [];
  const api = mountRounds(doc, els, {
    onPick: (round) => events.push(["pick", round]),
    onShow: () => events.push(["show"]),
    onExport: () => events.push(["export"]),
  });
  return { win, els, api, events };
}

const off = (els) =>
  ["back", "forward", "show", "exportSvg"].filter((name) => els[name].disabled);

test("roundsLabel names the round and where it sits", () => {
  assert.equal(roundsLabel([], 0), "No round yet");
  assert.equal(roundsLabel([1, 3], 3), "Round 3 (2 of 2)");
  assert.equal(roundsLabel([1, 3], 0), "No round shown (2 rounds)");
  assert.equal(roundsLabel([4], 0), "No round shown (1 round)");
});

test("with no rounds every control is off", () => {
  const page = bar();
  page.api.show([], 0);
  assert.equal(page.els.label.textContent, "No round yet");
  assert.deepEqual(off(page.els), ["back", "forward", "show", "exportSvg"]);
});

test("Back and Forward step through the rounds and stop at either end", () => {
  const page = bar();
  page.api.show([1, 2, 3], 2);
  assert.deepEqual(off(page.els), []);
  mouse(page.win, page.els.back, "click");
  mouse(page.win, page.els.forward, "click");
  assert.deepEqual(page.events, [
    ["pick", 1],
    ["pick", 3],
  ]);
  page.api.show([1, 2, 3], 1);
  assert.deepEqual(off(page.els), ["back"]);
  page.api.show([1, 2, 3], 3);
  assert.deepEqual(off(page.els), ["forward"]);
});

test("from no round shown, either step lands on the newest", () => {
  const page = bar();
  page.api.show([1, 2], 0);
  assert.deepEqual(off(page.els), ["show", "exportSvg"]);
  mouse(page.win, page.els.back, "click");
  assert.deepEqual(page.events, [["pick", 2]]);
});

test("Show and Export report their clicks; busy turns every control off", () => {
  const page = bar();
  page.api.show([1], 1);
  mouse(page.win, page.els.show, "click");
  mouse(page.win, page.els.exportSvg, "click");
  assert.deepEqual(page.events, [["show"], ["export"]]);
  page.api.setBusy(true);
  assert.deepEqual(off(page.els), ["back", "forward", "show", "exportSvg"]);
  page.api.setBusy(false);
  assert.deepEqual(off(page.els), ["back", "forward"]);
});
