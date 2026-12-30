// Concurrency, supersede-token, and unsaved-edit confirmation regressions
// across banks, list editor, and project switching/closing.
import assert from "node:assert/strict";
import test from "node:test";

import { SAVE_CHUNK_CHARS } from "../js/bank_io.js";
import { deferred, mouse, settle } from "./dom_helpers.mjs";
import { FOLDER, SAMPLE, byId, envelope, opened, status } from "./run_page.mjs";

test("saveBank blocks concurrent saves and ignores stale completions after close/reopen", async () => {
  const firstSave = deferred();
  const secondSave = deferred();
  let saves = 0;
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: ["local.json"] },
        rounds: [],
        adopted: false,
      }),
    "read-bank": () =>
      envelope("read-bank", { text: '{"themes":{},"entries":[]}' }),
    "save-bank": () => {
      saves += 1;
      return saves === 1 ? firstSave.promise : secondSave.promise;
    },
  });

  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit local.json"]'),
    "click",
  );
  await settle();

  const editorText = byId(page, "bank-editor-text");
  const saveBtn = byId(page, "bank-save");
  editorText.value = '{"themes":{},"entries":[{"answer":"ONE"}]}';
  editorText.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  assert.equal(saveBtn.disabled, false);

  // First click disables Save and starts save 1; a second click does nothing.
  mouse(page.win, saveBtn, "click");
  assert.equal(saveBtn.disabled, true);
  mouse(page.win, saveBtn, "click");
  await settle();
  assert.equal(saves, 1);

  // Close the editor (discarding) before save 1 resolves; stale save 1 is ignored.
  mouse(page.win, byId(page, "bank-close"), "click");
  await settle();
  mouse(page.win, byId(page, "confirm-accept"), "click");
  await settle();
  const answersBefore = page.posted.filter(
    (m) => m.action === "bank-answers",
  ).length;
  firstSave.resolve(envelope("save-bank", { saved: true }));
  await settle();
  assert.equal(byId(page, "bank-editor").hidden, true);
  assert.notEqual(status(page), "Saved local.json.");
  assert.equal(
    page.posted.filter((m) => m.action === "bank-answers").length,
    answersBefore,
  );

  // Reopen, dirty, start save 2, and fail with bridge error -> cancelSave re-enables Save.
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit local.json"]'),
    "click",
  );
  await settle();
  editorText.value = '{"themes":{},"entries":[{"answer":"TWO"}]}';
  editorText.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  mouse(page.win, saveBtn, "click");
  assert.equal(saveBtn.disabled, true);
  secondSave.resolve({ error: { kind: "native", detail: "io" } });
  await settle();
  assert.equal(saveBtn.disabled, false);
});

test("saveBank ignores stale showEditError and stale cancelSave after editor closes", async () => {
  const save1 = deferred();
  const save2 = deferred();
  let saves = 0;
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: ["local.json"] },
        rounds: [],
        adopted: false,
      }),
    "read-bank": () =>
      envelope("read-bank", { text: '{"themes":{},"entries":[]}' }),
    "save-bank": () => {
      saves += 1;
      return saves === 1 ? save1.promise : save2.promise;
    },
  });

  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit local.json"]'),
    "click",
  );
  await settle();
  const editorText = byId(page, "bank-editor-text");
  editorText.value = '{"themes":{},"entries":[{"answer":"A"}]}';
  editorText.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  mouse(page.win, byId(page, "bank-save"), "click");
  await settle();

  // Close editor while save1 is pending, then resolve save1 with an error.
  mouse(page.win, byId(page, "bank-close"), "click");
  await settle();
  mouse(page.win, byId(page, "confirm-accept"), "click");
  await settle();
  save1.resolve(envelope("save-bank", {}, 2, "stale error\n"));
  await settle();
  assert.equal(byId(page, "bank-editor-error").textContent, "");

  // Reopen, trigger save2, close, then resolve save2 with bridge error (stale cancelSave).
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit local.json"]'),
    "click",
  );
  await settle();
  editorText.value = '{"themes":{},"entries":[{"answer":"B"}]}';
  editorText.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  mouse(page.win, byId(page, "bank-save"), "click");
  await settle();
  mouse(page.win, byId(page, "bank-close"), "click");
  await settle();
  mouse(page.win, byId(page, "confirm-accept"), "click");
  await settle();
  save2.resolve({ error: { kind: "native", detail: "gone" } });
  await settle();
  assert.equal(byId(page, "bank-editor").hidden, true);
});

test("dirty listEditor prompts before close, open-recent, and project switch", async () => {
  let picks = 0;
  const page = await opened({
    "choose-folder": () => {
      picks += 1;
      return { path: picks === 1 ? FOLDER : "/work/Other" };
    },
  });

  // Open new list and dirty it.
  mouse(page.win, byId(page, "setting-gaps-words-new-list"), "click");
  byId(page, "list-editor-text").value = "UNSAVED\n";

  // Menu close -> cancel keeps project open.
  page.win.pageApp.receive({ event: "menu", item: "close" });
  await settle();
  assert.equal(byId(page, "confirm-dialog").hidden, false);
  mouse(page.win, byId(page, "confirm-cancel"), "click");
  await settle();
  assert.equal(page.app.state.folder, FOLDER);

  // Open Recent -> cancel keeps project open.
  page.win.pageApp.receive({
    event: "menu",
    item: "open-recent",
    path: "/work/Other",
  });
  await settle();
  assert.equal(byId(page, "confirm-dialog").hidden, false);
  mouse(page.win, byId(page, "confirm-cancel"), "click");
  await settle();
  assert.equal(page.app.state.folder, FOLDER);

  // Open project -> accept switches project and closes list editor.
  mouse(page.win, byId(page, "project-open"), "click");
  await settle();
  assert.equal(byId(page, "confirm-dialog").hidden, false);
  mouse(page.win, byId(page, "confirm-accept"), "click");
  await settle();
  assert.equal(page.app.state.folder, "/work/Other");
  assert.equal(byId(page, "list-editor").hidden, true);
});

test("editList supersedes earlier in-flight read-list replies", async () => {
  const firstRead = deferred();
  const secondRead = deferred();
  let reads = 0;
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: {
          ...SAMPLE,
          gaps: { ...SAMPLE.gaps, words: ["lists/a.txt"] },
          fill: { ...SAMPLE.fill, excluded_terms: "lists/b.txt" },
        },
        rounds: [],
        adopted: false,
      }),
    "read-list": () => {
      reads += 1;
      return reads === 1 ? firstRead.promise : secondRead.promise;
    },
  });

  mouse(page.win, byId(page, "setting-gaps-words-edit-list"), "click");
  mouse(page.win, byId(page, "setting-fill-excluded_terms-edit-list"), "click");
  await settle();
  firstRead.resolve(
    envelope("read-list", { path: "lists/a.txt", text: "FIRST\n" }),
  );
  await settle();
  assert.equal(byId(page, "list-editor").hidden, true);

  secondRead.resolve(
    envelope("read-list", { path: "lists/b.txt", text: "SECOND\n" }),
  );
  await settle();
  assert.equal(byId(page, "list-editor").hidden, false);
  assert.equal(byId(page, "list-editor-text").value, "SECOND\n");
});

test("MENU open-recent and close respect choosingProject, and openFolder drops superseded replies", async () => {
  const folderGate = deferred();
  const firstOpen = deferred();
  const secondOpen = deferred();
  let folderCalls = 0;
  let openCalls = 0;
  const page = await opened({
    "choose-folder": () => {
      folderCalls += 1;
      return folderCalls === 1 ? { path: FOLDER } : folderGate.promise;
    },
    "open-project": (req) => {
      openCalls += 1;
      if (openCalls === 1) {
        return envelope("open-project", {
          session: SAMPLE,
          rounds: [1],
          adopted: false,
        });
      }
      return req.folder === "/work/First"
        ? firstOpen.promise
        : secondOpen.promise;
    },
  });

  // While choose-folder is open, open-recent and close are ignored.
  mouse(page.win, byId(page, "project-open"), "click");
  await settle();
  page.win.pageApp.receive({ event: "menu", item: "close" });
  page.win.pageApp.receive({
    event: "menu",
    item: "open-recent",
    path: "/work/Ignored",
  });
  await settle();
  assert.equal(page.app.state.folder, FOLDER);
  assert.equal(openCalls, 1);

  folderGate.resolve({ path: null });
  await settle();

  // Overlapping open-recent calls: the second supersedes the first.
  page.win.pageApp.receive({
    event: "menu",
    item: "open-recent",
    path: "/work/First",
  });
  page.win.pageApp.receive({
    event: "menu",
    item: "open-recent",
    path: "/work/Second",
  });
  await settle();
  firstOpen.resolve(
    envelope("open-project", { session: SAMPLE, rounds: [], adopted: false }),
  );
  await settle();
  assert.equal(page.app.state.folder, FOLDER);

  secondOpen.resolve(
    envelope("open-project", { session: SAMPLE, rounds: [], adopted: false }),
  );
  await settle();
  assert.equal(page.app.state.folder, "/work/Second");
  assert.equal(status(page), "Opened Second.");
});

test("multi-chunk saveBank stops after the current chunk on Close+Discard", async () => {
  const chunk0 = deferred();
  const saveChunks = [];
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: ["big.json"] },
        rounds: [],
        adopted: false,
      }),
    "read-bank": () =>
      envelope("read-bank", { text: '{"themes":{},"entries":[]}' }),
    "save-bank": (req) => {
      saveChunks.push(req.chunk_index);
      return chunk0.promise;
    },
  });

  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit big.json"]'),
    "click",
  );
  await settle();
  const editorText = byId(page, "bank-editor-text");
  editorText.value = "X".repeat(SAVE_CHUNK_CHARS + 16);
  editorText.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  mouse(page.win, byId(page, "bank-save"), "click");
  await settle();
  assert.deepEqual(saveChunks, [0]);

  // Close + Discard while chunk 0 is in flight.
  mouse(page.win, byId(page, "bank-close"), "click");
  await settle();
  mouse(page.win, byId(page, "confirm-accept"), "click");
  await settle();
  chunk0.resolve(envelope("save-bank", { staged_bytes: SAVE_CHUNK_CHARS }));
  await settle();
  assert.deepEqual(saveChunks, [0]);
  assert.notEqual(status(page), "Saved big.json.");
});

test("editBank and onClose bail out if project epoch changes during confirmDiscardEdits", async () => {
  let reads = 0;
  const page = await opened({
    "open-project": (req) =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: ["a.json", "b.json"] },
        rounds: [],
        adopted: false,
        folder: req.folder,
      }),
    "read-bank": () => {
      reads += 1;
      return envelope("read-bank", { text: '{"themes":{},"entries":[]}' });
    },
  });

  // Open a.json and dirty it.
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit a.json"]'),
    "click",
  );
  await settle();
  assert.equal(reads, 1);
  const editorText = byId(page, "bank-editor-text");
  editorText.value = '{"themes":{},"entries":[{"answer":"DIRTY"}]}';
  editorText.dispatchEvent(new page.win.Event("input", { bubbles: true }));

  // Start editBank("b.json") -> opens confirm dialog; before accepting, close the project.
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit b.json"]'),
    "click",
  );
  await settle();
  assert.equal(byId(page, "confirm-dialog").hidden, false);
  // Accept the discard dialog after switching projects via a second confirm.
  page.app.state.folder = null;
  mouse(page.win, byId(page, "confirm-accept"), "click");
  await settle();
  assert.equal(reads, 1);

  // Restore project, dirty a.json, click Close -> project closes before accept -> onClose bails.
  page.app.state.folder = FOLDER;
  mouse(page.win, byId(page, "bank-close"), "click");
  await settle();
  assert.equal(byId(page, "confirm-dialog").hidden, false);
  page.app.state.folder = null;
  mouse(page.win, byId(page, "confirm-accept"), "click");
  await settle();
  // Editor was not closed by stale onClose (it remained visible because onClose bailed out).
  assert.equal(byId(page, "bank-editor").hidden, false);
});

test("stale save-list refusal does not overwrite error text of a newly opened list editor", async () => {
  const firstSave = deferred();
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: SAMPLE,
        rounds: [],
        adopted: false,
      }),
    "save-list": () => firstSave.promise,
  });

  // Open new list A, edit, and trigger save-list (held in flight).
  mouse(page.win, byId(page, "setting-gaps-words-new-list"), "click");
  byId(page, "list-editor-path").value = "lists/a.txt";
  byId(page, "list-editor-text").value = "ALPHA\n";
  mouse(page.win, byId(page, "list-editor-save"), "click");
  await settle();

  // Close (discarding) and open a fresh list editor for B while A's save is still in flight.
  mouse(page.win, byId(page, "list-editor-close"), "click");
  await settle();
  mouse(page.win, byId(page, "confirm-accept"), "click");
  await settle();
  mouse(page.win, byId(page, "setting-gaps-words-new-list"), "click");
  assert.equal(byId(page, "list-editor").hidden, false);
  assert.equal(byId(page, "list-editor-error").textContent, "");

  // Resolve A's save with a refusal; it must not pollute B's error banner.
  firstSave.resolve({
    ...envelope("save-list", {}),
    exit: 2,
    report: "stale refusal for lists/a.txt\n",
  });
  await settle();
  assert.equal(byId(page, "list-editor").hidden, false);
  assert.equal(byId(page, "list-editor-error").textContent, "");
});

test("stale save-grid refusal does not overwrite a newly opened grid editor error", async () => {
  const firstSave = deferred();
  let reads = 0;
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, current_round: 1 },
        rounds: [1],
        adopted: false,
      }),
    "read-grid": () => {
      reads += 1;
      return envelope("read-grid", {
        round: 1,
        rows: ["AB"],
        strays: [],
        sha256: reads === 1 ? "a".repeat(64) : "b".repeat(64),
      });
    },
    "save-grid": () => firstSave.promise,
  });

  mouse(page.win, byId(page, "round-edit-grid"), "click");
  await settle();
  mouse(page.win, byId(page, "grid-editor-save"), "click");
  await settle();
  mouse(page.win, byId(page, "grid-editor-close"), "click");
  assert.equal(byId(page, "grid-editor").hidden, true);
  assert.equal(byId(page, "grid-editor-error").textContent, "");

  firstSave.resolve(envelope("save-grid", {}, 2, "stale grid refusal\n"));
  await settle();
  assert.equal(byId(page, "grid-editor").hidden, true);
  assert.equal(byId(page, "grid-editor-error").textContent, "");

  mouse(page.win, byId(page, "round-edit-grid"), "click");
  await settle();
  assert.equal(byId(page, "grid-editor").hidden, false);
  assert.equal(byId(page, "grid-editor-error").textContent, "");
});

test("stale read-report refusal does not overwrite status after viewer closes", async () => {
  const firstChunk = deferred();
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, current_round: 1 },
        rounds: [1],
        adopted: false,
      }),
    "read-report": () => firstChunk.promise,
  });

  mouse(page.win, byId(page, "report-view-full"), "click");
  await settle();
  const before = status(page);
  mouse(page.win, byId(page, "report-full-close"), "click");
  firstChunk.resolve(envelope("read-report", {}, 2, "stale report refusal\n"));
  await settle();
  assert.equal(byId(page, "report-full-viewer").hidden, true);
  assert.equal(status(page), before);
});
