// The page controller's menu items, export, Copy command, and setting file
// choosers, in jsdom against a fake shell holding the sample project.
import assert from "node:assert/strict";
import test from "node:test";

import { deferred, mouse, settle } from "./dom_helpers.mjs";
import {
  FOLDER,
  SAMPLE,
  byId,
  click,
  envelope,
  filled,
  last,
  opened,
  status,
} from "./run_page.mjs";

test("Export SVG and the export-svg menu item save the round's picture", async () => {
  const page = await opened();
  await click(page, "round-back");
  await click(page, "round-export");
  assert.deepEqual(last(page, "save-file").request, {
    source: `${FOLDER}/rounds/002/preview.svg`,
    suggested_name: "Sample round 2.svg",
  });
  assert.equal(status(page), "Saved a copy as heart.svg.");
  page.win.pageApp.receive({ event: "menu", item: "export-svg" });
  await settle();
  assert.equal(
    page.posted.filter((message) => message.action === "save-file").length,
    2,
  );
});

test("an export with no round, or a canceled save, writes nothing", async () => {
  const page = await opened({ "save-file": () => ({ path: null }) });
  page.win.pageApp.receive({ event: "menu", item: "export-svg" });
  await settle();
  assert.equal(status(page), "Fill or pick a round before exporting.");
  await click(page, "round-back");
  page.win.pageApp.receive({ event: "menu", item: "export-svg" });
  await settle();
  assert.equal(status(page), "Showing round 2.");
});

test("the open-recent menu item opens that folder", async () => {
  const page = await opened();
  page.win.pageApp.receive({ event: "menu", item: "close" });
  page.win.pageApp.receive({
    event: "menu",
    item: "open-recent",
    path: "/work/Other",
  });
  await settle();
  assert.deepEqual(last(page, "open-project").request, {
    folder: "/work/Other",
  });
  assert.equal(page.app.state.folder, "/work/Other");
  assert.equal(byId(page, "project-name").textContent, "Other");
});

test("Copy command copies command-line's text", async () => {
  const written = [];
  const page = await opened(
    {},
    {
      clipboard: {
        navigator: { clipboard: { writeText: async (t) => written.push(t) } },
      },
    },
  );
  await click(page, "copy-command");
  assert.deepEqual(last(page, "command-line").request, {
    folder: FOLDER,
    session: SAMPLE,
    mode: "fill",
  });
  assert.deepEqual(written, ["python3 decorative_crossword.py fill --seed 1"]);
  assert.equal(status(page), "Copied the command line.");
  assert.equal(
    byId(page, "command-text").textContent,
    "python3 decorative_crossword.py fill --seed 1",
  );
});

test("a command line that cannot be copied is left to copy by hand", async () => {
  const page = await opened();
  await click(page, "copy-command");
  assert.equal(
    status(page),
    "Could not copy: select the line below and copy it.",
  );
  const refused = await opened({
    "command-line": () => envelope("command-line", {}, 2, "bad\n"),
  });
  await click(refused, "copy-command");
  assert.equal(status(refused), "bad");
});

test("a setting's file chooser stores the file relative to the project", async () => {
  const page = await opened();
  await click(page, "setting-fill-excluded_terms-choose");
  assert.deepEqual(last(page, "choose-file").request, {
    extensions: ["json", "txt", "lst", "dict", "words", "csv"],
  });
  assert.equal(page.app.state.session.fill.excluded_terms, "lists/words.txt");

  const none = await opened({ "choose-file": () => ({ path: null }) });
  await click(none, "setting-fill-excluded_terms-choose");
  assert.equal(none.app.state.session.fill.excluded_terms, null);

  const failed = await opened({
    "choose-file": () => ({ error: { kind: "native", detail: "no" } }),
  });
  await click(failed, "setting-fill-excluded_terms-choose");
  assert.equal(failed.app.state.session.fill.excluded_terms, null);
});

test("a file chosen while the project changed is dropped", async () => {
  const held = deferred();
  const page = await opened({ "choose-file": () => held.promise });
  await click(page, "setting-fill-excluded_terms-choose");
  page.win.pageApp.receive({ event: "menu", item: "close" });
  held.resolve({ path: `${FOLDER}/lists/words.txt` });
  await settle();
  assert.equal(page.app.state.session, null);
  page.win.pageApp.receive({ event: "menu", item: "open" });
  await settle();
  assert.equal(page.app.state.session.fill.excluded_terms, null);
});

test("a command line the bridge fails to answer is reported once", async () => {
  const page = await opened({
    "command-line": () => ({
      error: { kind: "busy", detail: "fill is running" },
    }),
  });
  await click(page, "copy-command");
  assert.equal(status(page), "command-line failed (busy): fill is running");
});

test("a command line answered after the project changed copies nothing", async () => {
  const held = deferred();
  const written = [];
  const page = await opened(
    { "command-line": () => held.promise },
    {
      clipboard: {
        navigator: { clipboard: { writeText: async (t) => written.push(t) } },
      },
    },
  );
  await click(page, "copy-command");
  page.win.pageApp.receive({ event: "menu", item: "close" });
  held.resolve(envelope("command-line", { argv: [], text: "stale line" }));
  await settle();
  assert.deepEqual(written, []);
  assert.equal(byId(page, "command-text").textContent, "");
});

/** The sample project, opened, with a fill posted and still running. */
async function filling() {
  const held = deferred();
  const page = await opened({ fill: () => held.promise });
  await click(page, "run-fill");
  return { page, held };
}

/** How many `cancel` messages `page` has posted. */
const cancels = (page) =>
  page.posted.filter((message) => message.action === "cancel").length;

for (const [name, leave] of [
  [
    "Close",
    (page) => page.win.pageApp.receive({ event: "menu", item: "close" }),
  ],
  [
    "Open Recent",
    (page) =>
      page.win.pageApp.receive({
        event: "menu",
        item: "open-recent",
        path: "/work/Other",
      }),
  ],
  ["Open project", (page) => click(page, "project-open")],
  ["New project", (page) => click(page, "project-new")],
]) {
  test(`${name} stops a run the project was making`, async () => {
    const { page, held } = await filling();
    await leave(page);
    await settle();
    assert.equal(cancels(page), 1);
    held.resolve({ error: { kind: "canceled", detail: "stopped" } });
    await settle();
  });
}

test("canceling the folder chooser leaves the run going", async () => {
  const held = deferred();
  let chosen = FOLDER;
  const page = await opened({
    fill: () => held.promise,
    "choose-folder": () => ({ path: chosen }),
  });
  await click(page, "run-fill");
  chosen = null;
  await click(page, "project-open");
  assert.equal(cancels(page), 0);
  held.resolve(filled(3));
  await settle();
});

/** Open a project with a local editable bank, dirty it, and trigger the confirm dialog. */
async function withConfirmOpen() {
  const localSession = { ...SAMPLE, banks: ["banks/local.txt"] };
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: localSession,
        rounds: [1, 2],
        adopted: false,
      }),
    "read-bank": () =>
      envelope("read-bank", {
        bank: "banks/local.txt",
        text: "HEART\n",
        offset: 0,
        total_lines: 1,
        has_more: false,
      }),
  });
  await click(page, "round-back");
  // Toggle cell (0, 0) on the mask so the undo stack is non-empty.
  const cell = page.doc.querySelector(
    '#mask-grid .cell[data-row="0"][data-col="0"]',
  );
  mouse(page.win, cell, "pointerdown");
  mouse(page.win, page.win, "pointerup");
  await settle();
  const editedMask = [...page.app.state.session.mask];
  assert.notDeepEqual(editedMask, SAMPLE.mask);

  // Open the local bank editor and dirty it, then request Close to open #confirm-dialog.
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit banks/local.txt"]'),
    "click",
  );
  await settle();
  const editorText = byId(page, "bank-editor-text");
  editorText.value = "HEART\nPROMISE\n";
  editorText.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  page.win.pageApp.receive({ event: "menu", item: "close" });
  await settle();
  assert.equal(byId(page, "confirm-dialog").hidden, false);
  return { page, editedMask };
}

test("Cmd+Z and Ctrl+Z do not undo the mask while #confirm-dialog is open", async () => {
  const { page, editedMask } = await withConfirmOpen();
  page.doc.dispatchEvent(
    new page.win.KeyboardEvent("keydown", {
      key: "z",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  page.doc.dispatchEvent(
    new page.win.KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  await settle();
  assert.deepEqual(page.app.state.session.mask, editedMask);

  // After canceling the confirm dialog, Ctrl+Z undoes the mask edit again.
  await click(page, "confirm-cancel");
  assert.equal(byId(page, "confirm-dialog").hidden, true);
  page.doc.dispatchEvent(
    new page.win.KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  await settle();
  assert.deepEqual(page.app.state.session.mask, SAMPLE.mask);
});

test("the export-svg menu item is ignored while #confirm-dialog is open", async () => {
  const { page } = await withConfirmOpen();
  const before = page.posted.filter((m) => m.action === "save-file").length;
  page.win.pageApp.receive({ event: "menu", item: "export-svg" });
  await settle();
  assert.equal(
    page.posted.filter((m) => m.action === "save-file").length,
    before,
  );
  await click(page, "confirm-cancel");
});

test("close and open-recent menu items are ignored while #confirm-dialog is open", async () => {
  const page = await opened();
  await click(page, "round-back");
  await click(page, "round-delete");
  assert.equal(byId(page, "confirm-dialog").hidden, false);
  const beforeOpens = page.posted.filter(
    (m) => m.action === "open-project",
  ).length;
  page.win.pageApp.receive({ event: "menu", item: "close" });
  page.win.pageApp.receive({
    event: "menu",
    item: "open-recent",
    path: "/work/Other",
  });
  await settle();
  assert.equal(page.app.state.folder, FOLDER);
  assert.equal(
    page.posted.filter((m) => m.action === "open-project").length,
    beforeOpens,
  );
  await click(page, "confirm-cancel");
});
