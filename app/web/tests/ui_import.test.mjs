// Word-list / dictionary importer UI and app integration tests (jsdom + fake shell).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { startApp } from "../js/app.js";
import { formatImportSummary } from "../js/ui_import.js";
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
    "choose-file": () => ({ path: "/work/words.txt" }),
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: [LOCAL_BANK, EXT_BANK] },
        rounds: [],
        adopted: false,
      }),
    "bank-answers": () =>
      envelope("bank-answers", { answers: [], themes: {}, bank_errors: [] }),
    "import-words": (req) =>
      envelope(
        "import-words",
        {
          bank: req.bank,
          created: Boolean(req.create),
          imported: 2,
          duplicates: 1,
          invalid: 1,
          invalid_samples: [
            { line: 4, text: "bad123", reason: "must be letters A-Z" },
          ],
          total_entries: 2,
        },
        0,
        `imported 2 words into ${req.bank}\n`,
      ),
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

test("formatImportSummary formats singular and plural counts clearly", () => {
  assert.equal(
    formatImportSummary({
      bank: "dict.json",
      imported: 1,
      duplicates: 0,
      invalid: 0,
      total_entries: 1,
    }),
    "Imported 1 word into dict.json (0 duplicates, 0 invalid; 1 total).",
  );
  assert.equal(
    formatImportSummary({
      bank: "dict.json",
      imported: 3,
      duplicates: 1,
      invalid: 2,
      total_entries: 10,
    }),
    "Imported 3 words into dict.json (1 duplicate, 2 invalid; 10 total).",
  );
});

test("importing pasted words into a new bank creates it, adds it to session, and shows summary", async () => {
  const page = started();
  await openProject(page);

  const toggle = page.doc.getElementById("bank-import-toggle");
  const panel = page.doc.getElementById("bank-importer");
  assert.equal(panel.hidden, true);
  mouse(page.win, toggle, "click");
  assert.equal(panel.hidden, false);

  // Only editable project-local banks appear beside the "Create new bank file" option.
  const options = [...page.doc.querySelectorAll("#import-target option")].map(
    (o) => o.value,
  );
  assert.deepEqual(options, ["", LOCAL_BANK]);

  const filename = page.doc.getElementById("import-filename");
  filename.value = "my-words.json";
  const text = page.doc.getElementById("import-text");
  text.value = "ALPHA\nBETA\nALPHA\nbad123\n";
  text.dispatchEvent(new page.win.Event("input", { bubbles: true }));

  mouse(page.win, page.doc.getElementById("import-run"), "click");
  await settle();

  const importCall = page.posted.find((m) => m.action === "import-words");
  assert.deepEqual(importCall.request, {
    folder: FOLDER,
    bank: "my-words.json",
    create: true,
    banks: [LOCAL_BANK, EXT_BANK],
    words_text: "ALPHA\nBETA\nALPHA\nbad123\n",
  });
  assert.match(
    page.doc.getElementById("import-summary").textContent,
    /Imported 2 words into my-words\.json/,
  );
  assert.deepEqual(
    [...page.doc.querySelectorAll("#import-invalid-list li")].map(
      (el) => el.textContent,
    ),
    ['Line 4 ("bad123"): must be letters A-Z'],
  );
  assert.ok(page.app.state.session.banks.includes("my-words.json"));
});

test("importing from a chosen file into an existing bank sends source_path", async () => {
  const page = started();
  await openProject(page);

  mouse(page.win, page.doc.getElementById("bank-import-toggle"), "click");
  const target = page.doc.getElementById("import-target");
  target.value = LOCAL_BANK;
  target.dispatchEvent(new page.win.Event("change", { bubbles: true }));
  assert.equal(page.doc.getElementById("import-filename-wrap").hidden, true);

  mouse(page.win, page.doc.getElementById("import-choose-file"), "click");
  await settle();
  assert.equal(
    page.doc.getElementById("import-file-label").textContent,
    "/work/words.txt",
  );

  mouse(page.win, page.doc.getElementById("import-run"), "click");
  await settle();

  const importCall = page.posted.find((m) => m.action === "import-words");
  assert.deepEqual(importCall.request, {
    folder: FOLDER,
    bank: LOCAL_BANK,
    create: false,
    banks: [LOCAL_BANK, EXT_BANK],
    source_path: "/work/words.txt",
  });
});

test("importer validates missing inputs and reports backend refusals", async () => {
  const page = started({
    "import-words": () =>
      envelope(
        "import-words",
        {
          bank: "bad.json",
          imported: 0,
          duplicates: 0,
          invalid: 1,
          invalid_samples: [
            { line: 1, text: "123", reason: "must be letters A-Z" },
          ],
          total_entries: 0,
        },
        2,
        "no valid words to import into bad.json\n",
      ),
  });
  await openProject(page);

  mouse(page.win, page.doc.getElementById("bank-import-toggle"), "click");
  // Empty filename check.
  page.doc.getElementById("import-filename").value = "   ";
  mouse(page.win, page.doc.getElementById("import-run"), "click");
  assert.match(
    page.doc.getElementById("import-error").textContent,
    /bank filename/i,
  );

  // Empty source check.
  page.doc.getElementById("import-filename").value = "bad.json";
  mouse(page.win, page.doc.getElementById("import-run"), "click");
  assert.match(
    page.doc.getElementById("import-error").textContent,
    /word list/i,
  );

  // Backend refusal surfaces error and invalid samples.
  page.doc.getElementById("import-text").value = "123\n";
  mouse(page.win, page.doc.getElementById("import-run"), "click");
  await settle();
  assert.equal(
    page.doc.getElementById("import-error").textContent,
    "no valid words to import into bad.json",
  );
  assert.equal(page.doc.querySelectorAll("#import-invalid-list li").length, 1);

  // Clear file button, typing over a chosen file, and Close button work cleanly.
  mouse(page.win, page.doc.getElementById("import-choose-file"), "click");
  await settle();
  const textArea = page.doc.getElementById("import-text");
  textArea.value = "ALPHA\n";
  textArea.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  assert.equal(
    page.doc.getElementById("import-file-label").textContent,
    "No file chosen",
  );
  mouse(page.win, page.doc.getElementById("import-choose-file"), "click");
  await settle();
  mouse(page.win, page.doc.getElementById("import-clear-file"), "click");
  assert.equal(
    page.doc.getElementById("import-file-label").textContent,
    "No file chosen",
  );
  mouse(page.win, page.doc.getElementById("import-close"), "click");
  assert.equal(page.doc.getElementById("bank-importer").hidden, true);
});

test("importer handles canceled file choice, stale import replies, and preserves target selection", async () => {
  const page = started({
    "choose-file": () => ({ path: null }),
    "import-words": () =>
      envelope("import-words", undefined, 2, "import failed\n"),
  });
  await openProject(page);
  mouse(page.win, page.doc.getElementById("bank-import-toggle"), "click");

  // Canceled file chooser leaves label untouched.
  mouse(page.win, page.doc.getElementById("import-choose-file"), "click");
  await settle();
  assert.equal(
    page.doc.getElementById("import-file-label").textContent,
    "No file chosen",
  );

  // Refusal with no result payload still renders error cleanly.
  const target = page.doc.getElementById("import-target");
  target.value = LOCAL_BANK;
  target.dispatchEvent(new page.win.Event("change", { bubbles: true }));
  page.doc.getElementById("import-text").value = "ALPHA\n";
  mouse(page.win, page.doc.getElementById("import-run"), "click");
  await settle();
  assert.equal(
    page.doc.getElementById("import-error").textContent,
    "import failed",
  );

  // Reordering banks preserves the currently selected merge target.
  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Move ${LOCAL_BANK} down"]`),
    "click",
  );
  await settle();
  assert.equal(target.value, LOCAL_BANK);

  // Bridge error (null reply) during import is handled cleanly without throwing.
  const page2 = started({
    "import-words": () => ({ error: { kind: "backend", detail: "boom" } }),
  });
  await openProject(page2);
  mouse(page2.win, page2.doc.getElementById("bank-import-toggle"), "click");
  page2.doc.getElementById("import-text").value = "ALPHA\n";
  mouse(page2.win, page2.doc.getElementById("import-run"), "click");
  await settle();
  assert.match(page2.doc.getElementById("status").textContent, /boom/);
});

test("importer guards in-flight clicks and only closes the editor for the imported bank", async () => {
  const pending = deferred();
  const page = started({
    "read-bank": () =>
      envelope("read-bank", {
        text: '{"themes":{},"entries":[{"answer":"VEGA"}]}\n',
      }),
    "import-words": () => pending.promise,
  });
  await openProject(page);

  // Open local bank in inline editor, then import into a different bank.
  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  assert.equal(page.doc.getElementById("bank-editor").hidden, false);

  mouse(page.win, page.doc.getElementById("bank-import-toggle"), "click");
  page.doc.getElementById("import-filename").value = "other.json";
  page.doc.getElementById("import-text").value = "ALPHA\n";
  const runBtn = page.doc.getElementById("import-run");
  mouse(page.win, runBtn, "click");
  assert.equal(runBtn.disabled, true);
  // A second click while in flight is ignored (even if dispatched programmatically).
  runBtn.disabled = false;
  mouse(page.win, runBtn, "click");
  await settle();
  assert.equal(
    page.posted.filter((m) => m.action === "import-words").length,
    1,
  );

  pending.resolve(
    envelope("import-words", {
      bank: "other.json",
      created: true,
      imported: 1,
      duplicates: 0,
      invalid: 0,
      invalid_samples: [],
      total_entries: 1,
    }),
  );
  await settle();
  assert.equal(runBtn.disabled, false);
  // Editor stayed open because other.json != bank.json.
  assert.equal(page.doc.getElementById("bank-editor").hidden, false);

  // Closing the project while an import is in flight resets cleanly without errors.
  const pending2 = deferred();
  const page2 = started({ "import-words": () => pending2.promise });
  await openProject(page2);
  mouse(page2.win, page2.doc.getElementById("bank-import-toggle"), "click");
  page2.doc.getElementById("import-text").value = "ALPHA\n";
  mouse(page2.win, page2.doc.getElementById("import-run"), "click");
  await settle();
  page2.win.pageApp.receive(JSON.stringify({ event: "menu", item: "close" }));
  pending2.resolve(
    envelope("import-words", {
      bank: "imported-words.json",
      created: true,
      imported: 1,
      duplicates: 0,
      invalid: 0,
      invalid_samples: [],
      total_entries: 1,
    }),
  );
  await settle();
  assert.equal(page2.doc.getElementById("import-run").disabled, false);
});
