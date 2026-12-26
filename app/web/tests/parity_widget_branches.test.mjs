// Branch-coverage tests for ui_editors, ui_pins, and ui_run edge paths.
import assert from "node:assert/strict";
import test from "node:test";

import {
  mountGridEditor,
  mountListEditor,
  mountReportViewer,
} from "../js/ui_editors.js";
import { mountPins } from "../js/ui_pins.js";
import { refusalOption } from "../js/ui_run.js";
import { loadPage, mouse, settle } from "./dom_helpers.mjs";

test("ui_editors, ui_pins, and ui_run edge branches", async () => {
  assert.equal(refusalOption("mask file shape.txt holds no rows"), "--mask");
  assert.equal(refusalOption("plain error without flag"), null);

  const win = loadPage();
  const doc = win.document;
  const byId = (id) => doc.getElementById(id);
  const pins = mountPins(
    doc,
    {
      answer: byId("pin-answer"),
      choices: byId("pin-choices"),
      dir: byId("pin-dir"),
      place: byId("pin-place"),
      bare: byId("pin-bare"),
      row: byId("pin-row"),
      col: byId("pin-col"),
      placeCoords: byId("pin-place-coords"),
      message: byId("pin-message"),
      list: byId("pin-list"),
    },
    { armPick: () => {}, onChange: () => {}, hasGrid: () => false },
  );
  pins.setAnswers([{ answer: "ROSE", theme: null, written: "ROSE" }]);
  mouse(win, byId("pin-place-coords"), "click");
  assert.match(byId("pin-message").textContent, /Type an answer/);
  byId("pin-answer").value = "ROSE";
  mouse(win, byId("pin-place"), "click");
  assert.match(byId("pin-message").textContent, /No mask grid/);
  byId("pin-row").value = "0";
  byId("pin-col").value = "1";
  mouse(win, byId("pin-place-coords"), "click");
  assert.match(byId("pin-message").textContent, /whole numbers/);

  const noCoordWin = loadPage();
  const noCoordDoc = noCoordWin.document;
  const noCoordEls = mountPins(
    noCoordDoc,
    {
      answer: noCoordDoc.getElementById("pin-answer"),
      choices: noCoordDoc.getElementById("pin-choices"),
      dir: noCoordDoc.getElementById("pin-dir"),
      place: noCoordDoc.getElementById("pin-place"),
      bare: noCoordDoc.getElementById("pin-bare"),
      placeCoords: noCoordDoc.getElementById("pin-place-coords"),
      message: noCoordDoc.getElementById("pin-message"),
      list: noCoordDoc.getElementById("pin-list"),
    },
    { armPick: () => {}, onChange: () => {} },
  );
  noCoordEls.setAnswers([{ answer: "ROSE", theme: null, written: "ROSE" }]);
  noCoordDoc.getElementById("pin-answer").value = "ROSE";
  mouse(noCoordWin, noCoordDoc.getElementById("pin-place-coords"), "click");
  assert.match(
    noCoordDoc.getElementById("pin-message").textContent,
    /whole numbers/,
  );

  const le = mountListEditor(
    doc,
    {
      panel: byId("list-editor"),
      label: byId("list-editor-label"),
      path: byId("list-editor-path"),
      text: byId("list-editor-text"),
      error: byId("list-editor-error"),
      save: byId("list-editor-save"),
      revert: byId("list-editor-revert"),
      close: byId("list-editor-close"),
    },
    { onSave: async () => false },
  );
  le.openNew("gaps", "words", "");
  byId("list-editor-text").value = "TEMP";
  mouse(win, byId("list-editor-save"), "click");
  await settle();
  assert.match(byId("list-editor-error").textContent, /Enter a list filename/);
  byId("list-editor-path").value = "lists/x.txt";
  mouse(win, byId("list-editor-save"), "click");
  await settle();
  mouse(win, byId("list-editor-revert"), "click");
  assert.equal(byId("list-editor-text").value, "");
  mouse(win, byId("list-editor-close"), "click");
  mouse(win, byId("list-editor-save"), "click");
  await settle();

  const seenRows = [];
  const ge = mountGridEditor(
    doc,
    {
      panel: byId("grid-editor"),
      label: byId("grid-editor-label"),
      cells: byId("grid-editor-cells"),
      error: byId("grid-editor-error"),
      save: byId("grid-editor-save"),
      close: byId("grid-editor-close"),
    },
    {
      onSave: async (_r, rows) => {
        seenRows.push(rows);
        return true;
      },
    },
  );
  ge.open(1, ["A."], [[0, 0, "A"]], "a".repeat(64));
  const cell = doc.querySelector(
    '#grid-editor-cells [data-row="0"][data-col="0"]',
  );
  cell.value = "";
  cell.dispatchEvent(new win.Event("input", { bubbles: true }));
  mouse(win, byId("grid-editor-save"), "click");
  await settle();
  assert.deepEqual(seenRows, [[".."]]);
  ge.open(1, ["A."], [[0, 0, "A"]], "a".repeat(64));
  const reopenedCell = doc.querySelector(
    '#grid-editor-cells [data-row="0"][data-col="0"]',
  );
  reopenedCell.value = "ß";
  reopenedCell.dispatchEvent(new win.Event("input", { bubbles: true }));
  mouse(win, byId("grid-editor-save"), "click");
  await settle();
  assert.deepEqual(seenRows.at(-1), ["S."]);
  reopenedCell.dispatchEvent(new win.Event("input", { bubbles: true }));
  mouse(win, byId("grid-editor-save"), "click");
  await settle();
  ge.open(1, [], [], "a".repeat(64));
  assert.equal(doc.querySelectorAll("#grid-editor-cells input").length, 0);

  let callIdx = 0;
  const rv = mountReportViewer(
    doc,
    {
      panel: byId("report-full-viewer"),
      info: byId("report-full-info"),
      prev: byId("report-full-prev"),
      next: byId("report-full-next"),
      close: byId("report-full-close"),
      text: byId("report-full-text"),
    },
    {
      loadChunk: async (offset) => {
        callIdx += 1;
        if (callIdx === 3) {
          return null;
        }
        return offset === 0
          ? { text: "AB", next_offset: 2, total_chars: 4, done: false }
          : { text: "", next_offset: 0, total_chars: 0, done: true };
      },
    },
  );
  await rv.open();
  mouse(win, byId("report-full-next"), "click");
  await settle();
  assert.equal(byId("report-full-info").textContent, "Empty report");
  mouse(win, byId("report-full-prev"), "click");
  await settle();

  // Three-chunk navigation exercises omitted fields and revisiting an offset in history.
  let step = 0;
  const rv2 = mountReportViewer(
    doc,
    {
      panel: byId("report-full-viewer"),
      info: byId("report-full-info"),
      prev: byId("report-full-prev"),
      next: byId("report-full-next"),
      close: byId("report-full-close"),
      text: byId("report-full-text"),
    },
    {
      loadChunk: async (offset) => {
        step += 1;
        if (step === 1) {
          return { done: false };
        }
        if (offset === 0) {
          return { text: "AB", next_offset: 2, total_chars: 6, done: false };
        }
        if (offset === 2) {
          return { text: "CD", next_offset: 4, total_chars: 6, done: false };
        }
        return { text: "EF", next_offset: 6, total_chars: 6, done: true };
      },
    },
  );
  await rv2.open();
  assert.equal(byId("report-full-info").textContent, "Empty report");
  mouse(win, byId("report-full-next"), "click");
  await settle();
  mouse(win, byId("report-full-next"), "click");
  await settle();
  mouse(win, byId("report-full-next"), "click");
  await settle();
  mouse(win, byId("report-full-prev"), "click");
  await settle();
  assert.equal(byId("report-full-text").textContent, "CD");
});
