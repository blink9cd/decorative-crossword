// Regression tests for bank pagination errors, ./local.json dirty guard, and pin truncation.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { startApp } from "../js/app.js";
import { ANSWER_PAGE_SIZE } from "../js/ui_banks.js";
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
  const win = loadPage();
  const posted = fakeShell(win, {
    "choose-folder": () => ({ path: FOLDER }),
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: ["./local.json"] },
        rounds: [],
        adopted: false,
      }),
    "bank-answers": () =>
      envelope("bank-answers", {
        answers: [{ answer: "VEGA", theme: null, written: "VEGA" }],
        themes: {},
        bank_errors: [],
      }),
    "read-bank": () => envelope("read-bank", { text: INITIAL_TEXT }),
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

test("dirty-bank guard blocks import when open bank path is ./local.json", async () => {
  const page = started({
    "import-words": () =>
      envelope("import-words", {
        bank: "local.json",
        created: false,
        imported: 1,
        duplicates: 0,
        invalid: 0,
        invalid_samples: [],
        total_entries: 2,
      }),
  });
  await openProject(page);

  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit ./local.json"]'),
    "click",
  );
  await settle();
  const editorText = page.doc.getElementById("bank-editor-text");
  editorText.value = UPDATED_TEXT;
  editorText.dispatchEvent(new page.win.Event("input", { bubbles: true }));

  mouse(page.win, page.doc.getElementById("bank-import-toggle"), "click");
  const target = page.doc.getElementById("import-target");
  target.value = "./local.json";
  target.dispatchEvent(new page.win.Event("change", { bubbles: true }));
  page.doc.getElementById("import-text").value = "ALPHA\n";
  mouse(page.win, page.doc.getElementById("import-run"), "click");
  await settle();

  assert.equal(
    page.posted.filter((m) => m.action === "import-words").length,
    0,
  );
  assert.equal(page.doc.getElementById("bank-editor").hidden, false);
  assert.match(
    page.doc.getElementById("import-error").textContent,
    /unsaved edits/i,
  );

  // After reverting, import runs and closes the clean ./local.json editor using canonical "local.json".
  mouse(page.win, page.doc.getElementById("bank-revert"), "click");
  mouse(page.win, page.doc.getElementById("import-run"), "click");
  await settle();
  assert.equal(
    page.posted.filter((m) => m.action === "import-words").length,
    1,
  );
  assert.equal(page.doc.getElementById("bank-editor").hidden, true);
});

test("exit 2 pagination error reports status without wiping current bank contents and allows retry", async () => {
  let failOnce = true;
  const page = started({
    "bank-answers": (req) => {
      const offset = req.offset ?? 0;
      if (offset === 2 && failOnce) {
        failOnce = false;
        return envelope("bank-answers", {}, 2, "offset 2 is past the end\n");
      }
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

  // First click on Next receives exit 2 with empty result: UI stays intact, status reports error.
  mouse(page.win, page.doc.getElementById("answer-next"), "click");
  await settle();
  assert.equal(
    page.doc.getElementById("status").textContent,
    "offset 2 is past the end",
  );
  assert.equal(page.doc.querySelectorAll("#answer-list li").length, 2);
  assert.equal(
    page.doc.getElementById("answer-count").textContent,
    "Showing 1-2 of 3",
  );

  // Retrying Next succeeds and Prev returns cleanly to offset 0.
  mouse(page.win, page.doc.getElementById("answer-next"), "click");
  await settle();
  assert.equal(
    page.doc.getElementById("answer-count").textContent,
    "Showing 3-3 of 3",
  );
  mouse(page.win, page.doc.getElementById("answer-prev"), "click");
  await settle();
  assert.equal(
    page.doc.getElementById("answer-count").textContent,
    "Showing 1-2 of 3",
  );
});

test("unpaginated bank-answers reply exceeding ANSWER_PAGE_SIZE marks pin choices truncated", async () => {
  const huge = Array.from({ length: ANSWER_PAGE_SIZE + 5 }, (_, i) => ({
    answer: `WORD${i}`,
    theme: null,
    written: `WORD${i}`,
  }));
  const page = started({
    "bank-answers": () =>
      envelope("bank-answers", {
        answers: huge,
        themes: {},
        bank_errors: [],
        offset: 0,
        has_more: false,
      }),
  });
  await openProject(page);

  // Typing an answer outside the capped datalist is accepted because truncated is true.
  const before = page.doc.querySelectorAll("#pin-list li").length;
  page.doc.getElementById("pin-answer").value = "ZEBRA";
  mouse(page.win, page.doc.getElementById("pin-bare"), "click");
  assert.equal(page.doc.getElementById("pin-message").textContent, "");
  assert.equal(page.doc.querySelectorAll("#pin-list li").length, before + 1);
  assert.match(page.doc.getElementById("pin-list").textContent, /ZEBRA/);
});

test("absolute in-project bank path matches relative import-words path for dirty guard, editor close, and deduplication", async () => {
  const absBank = `${FOLDER}/local.json`;
  const page = started({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: [absBank] },
        rounds: [],
        adopted: false,
      }),
    "import-words": () =>
      envelope("import-words", {
        bank: "local.json",
        created: false,
        imported: 1,
        duplicates: 0,
        invalid: 0,
        invalid_samples: [],
        total_entries: 2,
      }),
  });
  await openProject(page);

  // Open the absolute bank path in the editor and make it dirty.
  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Edit ${absBank}"]`),
    "click",
  );
  await settle();
  const text = page.doc.getElementById("bank-editor-text");
  text.value = UPDATED_TEXT;
  text.dispatchEvent(new page.win.Event("input", { bubbles: true }));

  // Importing into the relative name (mismatched path form vs absBank) must be blocked by the dirty guard.
  mouse(page.win, page.doc.getElementById("bank-import-toggle"), "click");
  const target = page.doc.getElementById("import-target");
  target.value = "";
  target.dispatchEvent(new page.win.Event("change", { bubbles: true }));
  page.doc.getElementById("import-filename").value = "local.json";
  page.doc.getElementById("import-text").value = "ALTAIR\n";
  mouse(page.win, page.doc.getElementById("import-run"), "click");
  await settle();
  assert.equal(
    page.posted.filter((m) => m.action === "import-words").length,
    0,
  );
  assert.match(
    page.doc.getElementById("import-error").textContent,
    /unsaved edits/i,
  );

  // Revert so it is clean, then import into the existing bank: editor closes and bank is not duplicated.
  mouse(page.win, page.doc.getElementById("bank-revert"), "click");
  target.value = absBank;
  target.dispatchEvent(new page.win.Event("change", { bubbles: true }));
  mouse(page.win, page.doc.getElementById("import-run"), "click");
  await settle();
  assert.equal(
    page.posted.filter((m) => m.action === "import-words").length,
    1,
  );
  assert.equal(page.doc.getElementById("bank-editor").hidden, true);
  assert.equal(page.app.state.session.banks.length, 1);
  assert.equal(page.app.state.session.banks[0], absBank);
});

test("dirty bank editor uses in-page confirm dialog for switch, remove, close editor, and project transitions", async () => {
  let choosePath = "/work/Next";
  const page = started({
    "choose-folder": () => ({ path: choosePath }),
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: ["a.json", "b.json"] },
        rounds: [],
        adopted: false,
      }),
  });
  page.win.confirm = () => {
    throw new Error("window.confirm must not be called");
  };
  await openProject(page);

  const dialog = () => page.doc.getElementById("confirm-dialog");
  const msg = () => page.doc.getElementById("confirm-message");
  const cancel = () => page.doc.getElementById("confirm-cancel");
  const accept = () => page.doc.getElementById("confirm-accept");

  // Open a.json and make it dirty.
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit a.json"]'),
    "click",
  );
  await settle();
  const text = page.doc.getElementById("bank-editor-text");
  text.value = UPDATED_TEXT;
  text.dispatchEvent(new page.win.Event("input", { bubbles: true }));

  // 1. Switching to b.json while dirty opens the in-page dialog; Cancel keeps a.json.
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit b.json"]'),
    "click",
  );
  await settle();
  assert.equal(dialog().hidden, false);
  assert.match(msg().textContent, /a\.json/);
  mouse(page.win, cancel(), "click");
  await settle();
  assert.equal(dialog().hidden, true);
  assert.equal(
    page.doc.getElementById("bank-editor-label").textContent,
    "Editing a.json",
  );
  assert.equal(text.value, UPDATED_TEXT);

  // 2. Removing a.json while dirty opens the in-page dialog; Escape cancels.
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Remove a.json"]'),
    "click",
  );
  await settle();
  assert.equal(dialog().hidden, false);
  page.doc.dispatchEvent(
    new page.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  await settle();
  assert.equal(dialog().hidden, true);
  assert.deepEqual(page.app.state.session.banks, ["a.json", "b.json"]);

  // 3. Clicking the editor Close button while dirty prompts; a concurrent close-project
  // while the dialog is already open is ignored; Cancel keeps editor open.
  mouse(page.win, page.doc.getElementById("bank-close"), "click");
  await settle();
  assert.equal(dialog().hidden, false);
  page.win.pageApp.receive(JSON.stringify({ event: "menu", item: "close" }));
  await settle();
  assert.equal(page.app.state.folder, "/work/Next");
  mouse(page.win, cancel(), "click");
  await settle();
  assert.equal(page.doc.getElementById("bank-editor").hidden, false);

  // 4. Closing project while dirty prompts; Cancel keeps project open.
  page.win.pageApp.receive(JSON.stringify({ event: "menu", item: "close" }));
  await settle();
  assert.equal(dialog().hidden, false);
  mouse(page.win, cancel(), "click");
  await settle();
  assert.equal(page.app.state.folder, "/work/Next");

  // 5. Open project with canceled folder chooser does NOT prompt at all.
  choosePath = null;
  mouse(page.win, page.doc.getElementById("project-open"), "click");
  await settle();
  assert.equal(dialog().hidden, true);
  assert.equal(page.app.state.folder, "/work/Next");

  // 6. Open project with chosen folder prompts AFTER choosing; Cancel keeps project.
  choosePath = "/work/Other";
  mouse(page.win, page.doc.getElementById("project-open"), "click");
  await settle();
  assert.equal(dialog().hidden, false);
  mouse(page.win, cancel(), "click");
  await settle();
  assert.equal(page.app.state.folder, "/work/Next");

  // 7. Open recent while dirty prompts; Cancel keeps project.
  page.win.pageApp.receive(
    JSON.stringify({ event: "menu", item: "open-recent", path: "/work/Other" }),
  );
  await settle();
  assert.equal(dialog().hidden, false);
  mouse(page.win, cancel(), "click");
  await settle();
  assert.equal(page.app.state.folder, "/work/Next");

  // 8. Confirming Discard allows switching bank, closing editor, and closing project.
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit b.json"]'),
    "click",
  );
  await settle();
  assert.equal(dialog().hidden, false);
  mouse(page.win, accept(), "click");
  await settle();
  assert.equal(
    page.doc.getElementById("bank-editor-label").textContent,
    "Editing b.json",
  );
  text.value = UPDATED_TEXT;
  text.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  mouse(page.win, page.doc.getElementById("bank-close"), "click");
  await settle();
  mouse(page.win, accept(), "click");
  await settle();
  assert.equal(page.doc.getElementById("bank-editor").hidden, true);

  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit b.json"]'),
    "click",
  );
  await settle();
  text.value = UPDATED_TEXT;
  text.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  page.win.pageApp.receive(JSON.stringify({ event: "menu", item: "close" }));
  await settle();
  mouse(page.win, accept(), "click");
  await settle();
  assert.equal(page.app.state.folder, null);
});

test("confirm dialog blocks choose-folder when already open and Escape does not cancel armed pin placement", async () => {
  let chooseCalls = 0;
  const page = started({
    "choose-folder": () => {
      chooseCalls += 1;
      return { path: "/work/Other" };
    },
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: ["a.json"] },
        rounds: [],
        adopted: false,
      }),
  });
  await openProject(page);
  assert.equal(chooseCalls, 1);

  // Arm a pin placement first.
  const answer = page.doc.getElementById("pin-answer");
  answer.value = "VEGA";
  mouse(page.win, page.doc.getElementById("pin-place"), "click");
  assert.match(
    page.doc.getElementById("pin-message").textContent,
    /Choose the start cell/,
  );

  // Open a.json, make it dirty, and open the confirmation dialog.
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit a.json"]'),
    "click",
  );
  await settle();
  const text = page.doc.getElementById("bank-editor-text");
  text.value = UPDATED_TEXT;
  text.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  mouse(page.win, page.doc.getElementById("bank-close"), "click");
  await settle();
  assert.equal(page.doc.getElementById("confirm-dialog").hidden, false);

  // Triggering open/new project while the confirmation dialog is open must not call choose-folder.
  page.win.pageApp.receive(JSON.stringify({ event: "menu", item: "open" }));
  page.win.pageApp.receive(JSON.stringify({ event: "menu", item: "new" }));
  await settle();
  assert.equal(chooseCalls, 1);

  // Pressing Escape closes the confirmation dialog without canceling the armed pin placement.
  page.doc.dispatchEvent(
    new page.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  await settle();
  assert.equal(page.doc.getElementById("confirm-dialog").hidden, true);
  assert.match(
    page.doc.getElementById("pin-message").textContent,
    /Choose the start cell/,
  );
});
