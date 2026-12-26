// Parity tests for bank, list-editor, and answer/warning features (DCW-P01, P05, P06, P09, P10, P12 dup bank, P13).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { startApp } from "../js/app.js";
import { LIST_EXTENSIONS } from "../js/paths.js";
import { mountBanks } from "../js/ui_banks.js";
import {
  fakeShell,
  fakeTimers,
  loadPage,
  mouse,
  settle,
} from "./dom_helpers.mjs";

const SAMPLE = JSON.parse(
  readFileSync(new URL("../../samples/session.json", import.meta.url), "utf8"),
);
const FOLDER = "/work/Sample";
const LOCAL_BANK = "bank.json";
const EXT_BANK = "/shared/ext.json";
const envelope = (action, result, exit = 0, report = "", warnings = []) => ({
  schema: 1,
  action,
  exit,
  report,
  warnings,
  result,
});

function startWith(overrides = {}) {
  const win = loadPage();
  const posted = fakeShell(win, {
    "choose-folder": () => ({ path: FOLDER }),
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: [LOCAL_BANK, EXT_BANK], current_round: 1 },
        rounds: [1, 2],
        adopted: false,
      }),
    "bank-answers": () =>
      envelope(
        "bank-answers",
        { answers: [], themes: {}, bank_errors: [] },
        0,
        "",
        [],
      ),
    "save-session": () => envelope("save-session", { mask_errors: [] }),
    "open-recent": () => ({}),
    reveal: () => ({}),
    "save-file": () => ({ path: "/exports/out.svg" }),
    cancel: () => ({}),
    ...overrides,
  });
  const app = startApp(win.document, win, { timers: fakeTimers() });
  return { win, doc: win.document, posted, app };
}

async function open(page) {
  mouse(page.win, page.doc.getElementById("project-open"), "click");
  await settle();
}

test("DCW-P01: save-bank and import-words send session banks", async () => {
  const page = startWith({
    "read-bank": () =>
      envelope("read-bank", {
        text: '{"themes":{},"entries":[{"answer":"VEGA"}]}\n',
      }),
    "save-bank": () => envelope("save-bank", {}, 0, "saved\n"),
    "import-words": () =>
      envelope("import-words", {
        bank: LOCAL_BANK,
        created: false,
        imported: 1,
        duplicates: 0,
        invalid: 0,
        invalid_samples: [],
        total_entries: 2,
      }),
  });
  await open(page);
  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  const editor = page.doc.getElementById("bank-editor-text");
  editor.value = '{"themes":{},"entries":[{"answer":"RIGEL"}]}\n';
  editor.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  mouse(page.win, page.doc.getElementById("bank-save"), "click");
  await settle();
  const saveCall = page.posted.find((m) => m.action === "save-bank");
  assert.deepEqual(saveCall.request.banks, [LOCAL_BANK, EXT_BANK]);

  mouse(page.win, page.doc.getElementById("bank-import-toggle"), "click");
  const target = page.doc.getElementById("import-target");
  target.value = LOCAL_BANK;
  target.dispatchEvent(new page.win.Event("change", { bubbles: true }));
  page.doc.getElementById("import-text").value = "DENEB\n";
  mouse(page.win, page.doc.getElementById("import-run"), "click");
  await settle();
  const importCall = page.posted.find((m) => m.action === "import-words");
  assert.deepEqual(importCall.request.banks, [LOCAL_BANK, EXT_BANK]);
});

test("DCW-P05 & P10 & P13: copy external bank, surface warnings, and confirmed repair", async () => {
  let repaired = false;
  const page = startWith({
    "bank-answers": () =>
      envelope(
        "bank-answers",
        {
          answers: [
            {
              answer: "VEGA",
              theme: null,
              written: "VEGA",
              clue: "Lyra star",
              rating: 5,
            },
          ],
          themes: {},
          bank_errors: [],
        },
        0,
        "",
        ["themes were truncated to fit the app's reply"],
      ),
    "copy-bank": () =>
      envelope("copy-bank", { bank: "ext.json" }, 0, "copied\n"),
    "read-bank": () =>
      repaired
        ? envelope("read-bank", {
            text: '{"themes":{},"entries":[{"answer":"VEGA"}]}\n',
          })
        : envelope("read-bank", { repairable: "bom" }, 2, "has BOM\n"),
    "repair-bank": () => {
      repaired = true;
      return envelope("repair-bank", {
        repaired: true,
        stripped_bom: true,
        replacements: 0,
      });
    },
  });
  await open(page);
  assert.deepEqual(
    [...page.doc.querySelectorAll("#bank-warnings li")].map(
      (li) => li.textContent,
    ),
    ["themes were truncated to fit the app's reply"],
  );
  assert.equal(
    page.doc.querySelector("#answer-list li").textContent,
    "VEGA [rating 5/5] - Lyra star",
  );

  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Copy ${EXT_BANK} into project"]`),
    "click",
  );
  await settle();
  assert.deepEqual(page.app.state.session.banks, [LOCAL_BANK, "ext.json"]);

  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  assert.equal(page.doc.getElementById("confirm-dialog").hidden, false);
  assert.equal(page.doc.getElementById("confirm-accept").textContent, "Repair");
  mouse(page.win, page.doc.getElementById("confirm-accept"), "click");
  await settle();
  assert.equal(
    page.posted.find((m) => m.action === "repair-bank").request.mode,
    "strip-bom",
  );
  assert.equal(page.doc.getElementById("bank-editor").hidden, false);
});

test("DCW-P06: LIST_EXTENSIONS matches WORD_LIST_EXTENSIONS and plain-text list editor works", async () => {
  assert.deepEqual(LIST_EXTENSIONS, [
    "json",
    "txt",
    "lst",
    "dict",
    "words",
    "csv",
  ]);
  const page = startWith({
    "save-list": () => envelope("save-list", { path: "lists/words.lst" }),
    "read-list": () =>
      envelope("read-list", { path: "lists/words.lst", text: "ALPHA\n" }),
  });
  await open(page);
  mouse(
    page.win,
    page.doc.getElementById("setting-gaps-words-new-list"),
    "click",
  );
  assert.equal(page.doc.getElementById("list-editor").hidden, false);
  page.doc.getElementById("list-editor-path").value = "lists/words.lst";
  page.doc.getElementById("list-editor-text").value = "ALPHA\nBETA\n";
  mouse(page.win, page.doc.getElementById("list-editor-save"), "click");
  await settle();
  assert.equal(
    page.posted.find((m) => m.action === "save-list").request.path,
    "lists/words.lst",
  );
  assert.deepEqual(page.app.state.session.gaps.words, ["lists/words.lst"]);
});

test("DCW-P09 & P12: clue renders as textContent and duplicate banks are rejected", async () => {
  const bDoc = loadPage().document;
  const bApi = mountBanks(
    bDoc,
    {
      list: bDoc.getElementById("bank-list"),
      add: bDoc.getElementById("bank-add"),
      errors: bDoc.getElementById("bank-errors"),
      warnings: bDoc.getElementById("bank-warnings"),
      themes: bDoc.getElementById("theme-list"),
      answers: bDoc.getElementById("answer-list"),
      answerPager: bDoc.getElementById("answer-pager"),
      answerCount: bDoc.getElementById("answer-count"),
      answerPrev: bDoc.getElementById("answer-prev"),
      answerNext: bDoc.getElementById("answer-next"),
      editor: bDoc.getElementById("bank-editor"),
      editorLabel: bDoc.getElementById("bank-editor-label"),
      editorText: bDoc.getElementById("bank-editor-text"),
      editorError: bDoc.getElementById("bank-editor-error"),
      save: bDoc.getElementById("bank-save"),
      revert: bDoc.getElementById("bank-revert"),
      close: bDoc.getElementById("bank-close"),
    },
    {
      canEdit: () => true,
      onAdd: () => {},
      onChange: () => {},
      onEdit: () => {},
      onSave: () => {},
      onAnswerPage: () => {},
    },
  );
  bApi.showContents({
    answers: [
      {
        answer: "ROSE",
        theme: null,
        written: "ROSE",
        clue: "<b>thorn</b>",
        rating: 4,
      },
    ],
  });
  assert.equal(bDoc.querySelectorAll("#answer-list b").length, 0);
  assert.equal(
    bDoc.querySelector("#answer-list li").textContent,
    "ROSE [rating 4/5] - <b>thorn</b>",
  );

  const dupPage = startWith({
    "choose-file": () => ({ path: `${FOLDER}/${LOCAL_BANK}` }),
  });
  await open(dupPage);
  mouse(dupPage.win, dupPage.doc.getElementById("bank-add"), "click");
  await settle();
  assert.deepEqual(dupPage.app.state.session.banks, [LOCAL_BANK, EXT_BANK]);
  assert.match(dupPage.doc.getElementById("status").textContent, /already/i);
});
