// In-app word-bank editing in the page controller (jsdom + fake shell).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { startApp } from "../js/app.js";
import {
  deferred,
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
const EXT_BANK = "../../samples/heart_mask/bank.json";
const INITIAL_TEXT = '{"themes":{},"entries":[{"answer":"VEGA"}]}\n';
const UPDATED_TEXT = '{"themes":{},"entries":[{"answer":"RIGEL"}]}\n';

const envelope = (action, result, exit = 0, report = "") => ({
  schema: 1,
  action,
  exit,
  report,
  warnings: [],
  result,
});

function started(overrides = {}) {
  let answers = [{ answer: "VEGA", theme: null, written: "VEGA" }];
  const win = loadPage();
  const posted = fakeShell(win, {
    "choose-folder": () => ({ path: FOLDER }),
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: [LOCAL_BANK, EXT_BANK] },
        rounds: [],
        adopted: false,
      }),
    "bank-answers": () =>
      envelope("bank-answers", { answers, themes: {}, bank_errors: [] }),
    "read-bank": () => envelope("read-bank", { text: INITIAL_TEXT }),
    "save-bank": () => {
      answers = [{ answer: "RIGEL", theme: null, written: "RIGEL" }];
      return envelope("save-bank", {}, 0, `saved ${LOCAL_BANK}\n`);
    },
    "save-session": () => envelope("save-session", { mask_errors: [] }),
    "open-recent": () => ({}),
    cancel: () => ({}),
    ...overrides,
  });
  const app = startApp(win.document, win, { timers: fakeTimers() });
  return { win, doc: win.document, posted, app };
}

async function openProject(page) {
  mouse(page.win, page.doc.getElementById("project-open"), "click");
  await settle();
}

test("editing a local bank loads, saves, and refreshes answers and pins", async () => {
  const page = started();
  await openProject(page);

  const editLocal = page.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`);
  const editExt = page.doc.querySelector(`[aria-label="Edit ${EXT_BANK}"]`);
  assert.equal(editLocal.disabled, false);
  assert.equal(editExt.disabled, true);

  mouse(page.win, editLocal, "click");
  await settle();
  const text = page.doc.getElementById("bank-editor-text");
  assert.equal(page.doc.getElementById("bank-editor").hidden, false);
  assert.equal(text.value, INITIAL_TEXT);

  text.value = UPDATED_TEXT;
  text.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  mouse(page.win, page.doc.getElementById("bank-save"), "click");
  await settle();

  const saveCall = page.posted.find((m) => m.action === "save-bank");
  assert.deepEqual(saveCall.request, {
    folder: FOLDER,
    bank: LOCAL_BANK,
    text: UPDATED_TEXT,
    banks: [LOCAL_BANK, EXT_BANK],
  });
  assert.equal(page.doc.getElementById("bank-save").disabled, true);
  assert.equal(
    page.doc.getElementById("status").textContent,
    `Saved ${LOCAL_BANK}.`,
  );
  const choices = [...page.doc.querySelectorAll("#pin-choices option")].map(
    (o) => o.value,
  );
  assert.deepEqual(choices, ["RIGEL"]);
});

test("a refused save shows its error and keeps the draft open", async () => {
  const page = started({
    "save-bank": () =>
      envelope("save-bank", {}, 2, "entry 'VEGA' names undeclared theme 'x'\n"),
  });
  await openProject(page);
  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  const text = page.doc.getElementById("bank-editor-text");
  text.value = "{bad}";
  text.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  mouse(page.win, page.doc.getElementById("bank-save"), "click");
  await settle();

  assert.equal(page.doc.getElementById("bank-editor").hidden, false);
  assert.equal(text.value, "{bad}");
  assert.equal(
    page.doc.getElementById("bank-editor-error").textContent,
    "entry 'VEGA' names undeclared theme 'x'",
  );
});

test("a refused read reports the reason and leaves the editor hidden", async () => {
  const page = started({
    "read-bank": () => envelope("read-bank", {}, 2, "outside project folder\n"),
  });
  await openProject(page);
  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();

  assert.equal(page.doc.getElementById("bank-editor").hidden, true);
  assert.equal(
    page.doc.getElementById("status").textContent,
    "outside project folder",
  );
});

test("closing the project closes the editor and drops stale read/save replies", async () => {
  const pendingRead = deferred();
  const page = started({ "read-bank": () => pendingRead.promise });
  await openProject(page);
  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  page.win.pageApp.receive(JSON.stringify({ event: "menu", item: "close" }));
  pendingRead.resolve(envelope("read-bank", { text: INITIAL_TEXT }));
  await settle();
  assert.equal(page.doc.getElementById("bank-editor").hidden, true);

  // Stale save reply after close is also dropped cleanly.
  const pendingSave = deferred();
  const page2 = started({ "save-bank": () => pendingSave.promise });
  await openProject(page2);
  mouse(
    page2.win,
    page2.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  const text = page2.doc.getElementById("bank-editor-text");
  text.value = UPDATED_TEXT;
  text.dispatchEvent(new page2.win.Event("input", { bubbles: true }));
  mouse(page2.win, page2.doc.getElementById("bank-save"), "click");
  await settle();
  page2.win.pageApp.receive(JSON.stringify({ event: "menu", item: "close" }));
  await settle();
  mouse(page2.win, page2.doc.getElementById("confirm-accept"), "click");
  await settle();
  pendingSave.resolve(envelope("save-bank", {}, 0, "saved\n"));
  await settle();
  assert.equal(page2.doc.getElementById("bank-editor").hidden, true);
  assert.equal(page2.doc.getElementById("bank-save").disabled, true);
  assert.equal(page2.doc.getElementById("bank-revert").disabled, true);
});

test("stale in-flight save replies do not corrupt editor state", async () => {
  const pendingSave = deferred();
  const page = started({ "save-bank": () => pendingSave.promise });
  await openProject(page);
  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  const text = page.doc.getElementById("bank-editor-text");
  text.value = UPDATED_TEXT;
  text.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  mouse(page.win, page.doc.getElementById("bank-save"), "click");
  await settle();
  // Closing the editor while save is in flight keeps Save/Revert disabled.
  mouse(page.win, page.doc.getElementById("bank-close"), "click");
  await settle();
  mouse(page.win, page.doc.getElementById("confirm-accept"), "click");
  await settle();
  pendingSave.resolve(envelope("save-bank", {}, 0, "saved\n"));
  await settle();
  assert.equal(page.doc.getElementById("bank-editor").hidden, true);
  assert.equal(page.doc.getElementById("bank-save").disabled, true);
  assert.equal(page.doc.getElementById("bank-revert").disabled, true);

  // Editing while a save is in flight ignores a late refusal for the old draft.
  const pendingFail = deferred();
  const page2 = started({ "save-bank": () => pendingFail.promise });
  await openProject(page2);
  mouse(
    page2.win,
    page2.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  const text2 = page2.doc.getElementById("bank-editor-text");
  text2.value = "{old-bad}";
  text2.dispatchEvent(new page2.win.Event("input", { bubbles: true }));
  mouse(page2.win, page2.doc.getElementById("bank-save"), "click");
  await settle();
  text2.value = UPDATED_TEXT;
  text2.dispatchEvent(new page2.win.Event("input", { bubbles: true }));
  pendingFail.resolve(envelope("save-bank", {}, 2, "not valid JSON\n"));
  await settle();
  assert.equal(page2.doc.getElementById("bank-editor-error").textContent, "");
});

test("stale in-flight read replies are dropped when removed or superseded", async () => {
  const pendingRemove = deferred();
  const page = started({ "read-bank": () => pendingRemove.promise });
  await openProject(page);
  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Remove ${LOCAL_BANK}"]`),
    "click",
  );
  pendingRemove.resolve(envelope("read-bank", { text: INITIAL_TEXT }));
  await settle();
  assert.equal(page.doc.getElementById("bank-editor").hidden, true);

  // Superseding read-bank with a second Edit drops the first reply.
  const firstRead = deferred();
  const secondRead = deferred();
  let reads = 0;
  const page2 = started({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: ["a.json", "b.json"] },
        rounds: [],
        adopted: false,
      }),
    "read-bank": () => {
      reads += 1;
      return reads === 1 ? firstRead.promise : secondRead.promise;
    },
  });
  await openProject(page2);
  mouse(
    page2.win,
    page2.doc.querySelector('[aria-label="Edit a.json"]'),
    "click",
  );
  mouse(
    page2.win,
    page2.doc.querySelector('[aria-label="Edit b.json"]'),
    "click",
  );
  await settle();
  firstRead.resolve(envelope("read-bank", { text: INITIAL_TEXT }));
  await settle();
  assert.equal(page2.doc.getElementById("bank-editor").hidden, true);
  secondRead.resolve(envelope("read-bank", { text: UPDATED_TEXT }));
  await settle();
  assert.equal(page2.doc.getElementById("bank-editor").hidden, false);
  assert.equal(
    page2.doc.getElementById("bank-editor-label").textContent,
    "Editing b.json",
  );
  assert.equal(
    page2.doc.getElementById("bank-editor-text").value,
    UPDATED_TEXT,
  );
});

test("closing a project clears pin choices and mask errors", async () => {
  const page = started({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: [LOCAL_BANK] },
        rounds: [],
        adopted: false,
        mask_errors: [{ line: 1, reason: "bad row" }],
      }),
  });
  await openProject(page);
  assert.equal(page.doc.querySelectorAll("#pin-choices option").length, 1);
  assert.equal(page.doc.querySelectorAll("#mask-errors li").length, 1);

  page.win.pageApp.receive(JSON.stringify({ event: "menu", item: "close" }));
  await settle();
  assert.equal(page.doc.querySelectorAll("#pin-choices option").length, 0);
  assert.equal(page.doc.querySelectorAll("#mask-errors li").length, 0);
});

test("paginating bank-answers requests the next and previous slices", async () => {
  const page = started({
    "bank-answers": (req) => {
      const offset = req.offset ?? 0;
      const slice =
        offset === 0
          ? [
              { answer: "ONE", theme: null, written: "ONE" },
              { answer: "TWO", theme: null, written: "TWO" },
            ]
          : [{ answer: "THREE", theme: null, written: "THREE" }];
      return envelope("bank-answers", {
        answers: slice,
        themes: {},
        bank_errors: [],
        offset,
        total_answers: 3,
        next_offset: offset + slice.length,
        has_more: offset === 0,
      });
    },
  });
  await openProject(page);
  assert.equal(
    page.doc.getElementById("answer-count").textContent,
    "Showing 1-2 of 3",
  );
  mouse(page.win, page.doc.getElementById("answer-next"), "click");
  await settle();
  const pagedCall = page.posted.filter((m) => m.action === "bank-answers")[1];
  assert.deepEqual(pagedCall.request, {
    folder: FOLDER,
    banks: [LOCAL_BANK, EXT_BANK],
    offset: 2,
  });
  assert.equal(
    page.doc.getElementById("answer-count").textContent,
    "Showing 3-3 of 3",
  );
  mouse(page.win, page.doc.getElementById("answer-prev"), "click");
  await settle();
  const prevCall = page.posted.filter((m) => m.action === "bank-answers")[2];
  assert.deepEqual(prevCall.request, {
    folder: FOLDER,
    banks: [LOCAL_BANK, EXT_BANK],
  });
});

test("import-words warns and refuses to discard unsaved edits in a dirty open bank", async () => {
  const page = started({
    "import-words": (req) =>
      envelope("import-words", {
        bank: req.bank,
        created: false,
        imported: 1,
        duplicates: 0,
        invalid: 0,
        invalid_samples: [],
        total_entries: 2,
      }),
  });
  await openProject(page);

  // Open local bank and make unsaved edits.
  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  const editorText = page.doc.getElementById("bank-editor-text");
  editorText.value = UPDATED_TEXT;
  editorText.dispatchEvent(new page.win.Event("input", { bubbles: true }));

  // Try to import into the same dirty bank.
  mouse(page.win, page.doc.getElementById("bank-import-toggle"), "click");
  const target = page.doc.getElementById("import-target");
  target.value = LOCAL_BANK;
  target.dispatchEvent(new page.win.Event("change", { bubbles: true }));
  page.doc.getElementById("import-text").value = "ALPHA\n";
  mouse(page.win, page.doc.getElementById("import-run"), "click");
  await settle();

  assert.equal(
    page.posted.filter((m) => m.action === "import-words").length,
    0,
  );
  assert.equal(page.doc.getElementById("bank-editor").hidden, false);
  assert.equal(editorText.value, UPDATED_TEXT);
  assert.match(
    page.doc.getElementById("import-error").textContent,
    /unsaved edits/i,
  );

  // After reverting (clean), import proceeds and closes the clean editor.
  mouse(page.win, page.doc.getElementById("bank-revert"), "click");
  mouse(page.win, page.doc.getElementById("import-run"), "click");
  await settle();
  assert.equal(
    page.posted.filter((m) => m.action === "import-words").length,
    1,
  );
  assert.equal(page.doc.getElementById("bank-editor").hidden, true);
});

test("in-flight dirty edit keeps editor open with warning when import finishes", async () => {
  const pending = deferred();
  const page = started({
    "import-words": () => pending.promise,
  });
  await openProject(page);

  // Open local bank (clean), start import, then dirty the editor while in flight.
  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  mouse(page.win, page.doc.getElementById("bank-import-toggle"), "click");
  const target = page.doc.getElementById("import-target");
  target.value = LOCAL_BANK;
  target.dispatchEvent(new page.win.Event("change", { bubbles: true }));
  page.doc.getElementById("import-text").value = "ALPHA\n";
  mouse(page.win, page.doc.getElementById("import-run"), "click");
  await settle();

  const editorText = page.doc.getElementById("bank-editor-text");
  editorText.value = UPDATED_TEXT;
  editorText.dispatchEvent(new page.win.Event("input", { bubbles: true }));

  pending.resolve(
    envelope("import-words", {
      bank: LOCAL_BANK,
      created: false,
      imported: 1,
      duplicates: 0,
      invalid: 0,
      invalid_samples: [],
      total_entries: 2,
    }),
  );
  await settle();

  assert.equal(page.doc.getElementById("bank-editor").hidden, false);
  assert.equal(editorText.value, UPDATED_TEXT);
  assert.match(
    page.doc.getElementById("bank-editor-error").textContent,
    /unsaved edits/i,
  );
});

test("addBank deduplicates Windows case variants", async () => {
  const page = started({
    "choose-folder": () => ({ path: "C:\\Work\\Proj" }),
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: ["Banks\\Theme.json"] },
        rounds: [],
        adopted: false,
      }),
    "choose-file": () => ({ path: "C:\\Work\\Proj\\banks\\theme.json" }),
  });
  await openProject(page);
  mouse(page.win, page.doc.getElementById("bank-add"), "click");
  await settle();
  assert.match(
    page.doc.getElementById("status").textContent,
    /already in the bank list/,
  );
  assert.deepEqual(page.app.state.session.banks, ["Banks\\Theme.json"]);
});
