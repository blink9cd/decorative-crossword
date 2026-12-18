// The page controller in jsdom, against a fake shell and the sample session.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { AUTOSAVE_MS, startApp } from "../js/app.js";
import {
  cellAt,
  deferred,
  fakeShell,
  fakeTimers,
  key,
  loadPage,
  mouse,
  settle,
} from "./dom_helpers.mjs";

const SAMPLE = JSON.parse(
  readFileSync(new URL("../../samples/session.json", import.meta.url), "utf8"),
);
const FOLDER = "/work/Sample";
const ANSWERS = [{ answer: "PROMISE", theme: "feelings", written: "PROMISE" }];

const envelope = (action, result, exit = 0, report = "") => ({
  schema: 1,
  action,
  exit,
  report,
  warnings: [],
  result,
});

/** Answers for a shell holding the sample project at FOLDER. */
function sampleAnswers(overrides = {}) {
  return {
    "choose-folder": () => ({ path: FOLDER }),
    "choose-file": () => ({ path: `${FOLDER}/banks/extra.json` }),
    "open-project": () =>
      envelope("open-project", {
        session: SAMPLE,
        rounds: [1, 2],
        adopted: false,
      }),
    "new-project": () =>
      envelope("new-project", { session: { ...SAMPLE, banks: [], pins: [] } }),
    "bank-answers": () =>
      envelope("bank-answers", {
        answers: ANSWERS,
        themes: {},
        bank_errors: [],
      }),
    "save-session": () => envelope("save-session", { mask_errors: [] }),
    "open-recent": () => ({}),
    cancel: () => ({}),
    ...overrides,
  };
}

/** A started page with a fake shell and fake timers. */
function started(overrides) {
  const win = loadPage();
  const posted = fakeShell(win, sampleAnswers(overrides));
  const timers = fakeTimers();
  const app = startApp(win.document, win, { timers });
  return { win, doc: win.document, posted, timers, app };
}

const actions = (posted) => posted.map((message) => message.action);
const status = (doc) => doc.getElementById("status").textContent;

async function openSample(page) {
  mouse(page.win, page.doc.getElementById("project-open"), "click");
  await settle();
}

test("without the shell's handler the page says so and stays inert", () => {
  for (const webkit of [undefined, {}, { messageHandlers: {} }]) {
    const win = loadPage();
    win.webkit = webkit;
    assert.equal(startApp(win.document, win), null);
    assert.match(
      status(win.document),
      /runs inside the Decorative Crossword app/,
    );
    assert.equal(
      win.document.getElementById("workspace").hasAttribute("inert"),
      true,
    );
  }
});

test("Open project chooses a folder, opens it, and looks up its banks", async () => {
  const page = started();
  await openSample(page);
  assert.deepEqual(actions(page.posted), [
    "choose-folder",
    "open-project",
    "open-recent",
    "bank-answers",
  ]);
  assert.deepEqual(page.posted[1].request, { folder: FOLDER });
  // An opened project joins Open Recent.
  assert.deepEqual(page.posted[2].request, { path: FOLDER });
  assert.deepEqual(page.posted[3].request, {
    folder: FOLDER,
    banks: SAMPLE.banks,
  });
  assert.equal(page.doc.getElementById("project-name").textContent, "Sample");
  assert.equal(
    page.doc.getElementById("workspace").hasAttribute("inert"),
    false,
  );
  assert.equal(status(page.doc), "Opened Sample.");
  assert.deepEqual(page.app.state.rounds, [1, 2]);
  assert.equal(page.doc.querySelectorAll("#mask-grid button").length, 88);
  assert.equal(cellAt(page.doc, 1, 5).textContent, "P");
  assert.equal(page.doc.querySelectorAll("#pin-choices option").length, 1);
});

test("an adopted folder and a new project say what happened", async () => {
  const adopted = started({
    "open-project": () =>
      envelope("open-project", { session: SAMPLE, adopted: true }),
  });
  await openSample(adopted);
  assert.equal(status(adopted.doc), "Adopted Sample.");
  assert.deepEqual(adopted.app.state.rounds, []);

  const fresh = started();
  mouse(fresh.win, fresh.doc.getElementById("project-new"), "click");
  await settle();
  assert.deepEqual(actions(fresh.posted), [
    "choose-folder",
    "new-project",
    "open-recent",
  ]);
  assert.equal(status(fresh.doc), "Created Sample.");
  assert.equal(fresh.doc.querySelectorAll("#answer-list li").length, 0);
});

test("a refused project shows the backend's report", async () => {
  const page = started({
    "new-project": () =>
      envelope("new-project", {}, 2, "the folder is not empty\n"),
  });
  mouse(page.win, page.doc.getElementById("project-new"), "click");
  await settle();
  assert.equal(status(page.doc), "the folder is not empty");
  assert.equal(page.app.state.folder, null);
});

test("a canceled or failed folder choice opens nothing", async () => {
  const none = started({ "choose-folder": () => ({ path: null }) });
  await openSample(none);
  assert.deepEqual(actions(none.posted), ["choose-folder"]);

  const canceled = started({
    "choose-folder": () => ({ error: { kind: "canceled", detail: "stopped" } }),
  });
  await openSample(canceled);
  assert.equal(status(canceled.doc), "");

  const busy = started({
    "open-project": () => ({
      error: { kind: "busy", detail: "fill is running" },
    }),
  });
  await openSample(busy);
  assert.equal(status(busy.doc), "open-project failed (busy): fill is running");
});

test("a bridge misuse is not swallowed as a bridge failure", async () => {
  const page = started();
  await assert.rejects(page.app.ask("", {}), TypeError);
});

test("a burst of edits saves once, after the quiet period", async () => {
  const page = started({
    "save-session": () =>
      envelope("save-session", {
        mask_errors: [{ line: null, reason: "too <b>few</b>" }],
      }),
  });
  await openSample(page);
  mouse(page.win, cellAt(page.doc, 1, 1), "click", { detail: 0 });
  mouse(page.win, cellAt(page.doc, 1, 2), "click", { detail: 0 });
  assert.equal(page.timers.live.size, 1);
  page.timers.run();
  await settle();
  const saves = page.posted.filter(
    (message) => message.action === "save-session",
  );
  assert.equal(saves.length, 1);
  assert.equal(saves[0].request.folder, FOLDER);
  assert.equal(saves[0].request.session.mask[1], "XXX.......X");
  const errors = page.doc.querySelectorAll("#mask-errors li");
  assert.deepEqual(
    [...errors].map((li) => li.textContent),
    ["too <b>few</b>"],
  );
  assert.equal(AUTOSAVE_MS, 500);
});

test("a save the shell refuses, or one with no problems listed, changes no list", async () => {
  const failed = started({
    "save-session": () => ({ error: { kind: "backend", detail: "x" } }),
  });
  await openSample(failed);
  failed.app.commit({});
  failed.timers.run();
  await settle();
  assert.equal(status(failed.doc), "save-session failed (backend): x");

  const bare = started({ "save-session": () => envelope("save-session", {}) });
  await openSample(bare);
  bare.app.commit({});
  bare.timers.run();
  await settle();
  assert.equal(bare.doc.querySelectorAll("#mask-errors li").length, 0);
});

test("with no project open a scheduled save posts nothing", async () => {
  const page = started();
  page.app.commit({});
  page.timers.run();
  await settle();
  assert.deepEqual(actions(page.posted), []);
});

test("Add bank chooses a file, stores it relative, and looks the banks up again", async () => {
  const page = started();
  await openSample(page);
  mouse(page.win, page.doc.getElementById("bank-add"), "click");
  await settle();
  assert.deepEqual(actions(page.posted).slice(4), [
    "choose-file",
    "bank-answers",
  ]);
  assert.deepEqual(page.posted[4].request, { extensions: ["json"] });
  assert.deepEqual(page.posted[5].request.banks, [
    ...SAMPLE.banks,
    "banks/extra.json",
  ]);
  assert.deepEqual(page.app.state.session.banks, [
    ...SAMPLE.banks,
    "banks/extra.json",
  ]);
  assert.equal(page.timers.live.size, 1);
});

test("Add bank does nothing on a canceled choice or with no project", async () => {
  const none = started({ "choose-file": () => ({ path: null }) });
  await openSample(none);
  mouse(none.win, none.doc.getElementById("bank-add"), "click");
  await settle();
  assert.deepEqual(actions(none.posted).slice(4), ["choose-file"]);

  const failed = started({
    "choose-file": () => ({ error: { kind: "native", detail: "no" } }),
  });
  await openSample(failed);
  mouse(failed.win, failed.doc.getElementById("bank-add"), "click");
  await settle();
  assert.equal(status(failed.doc), "choose-file failed (native): no");

  const closed = started();
  mouse(closed.win, closed.doc.getElementById("bank-add"), "click");
  await settle();
  assert.deepEqual(actions(closed.posted), ["choose-file"]);
});

test("removing every bank clears the answers without asking the backend", async () => {
  const page = started({
    "bank-answers": () =>
      envelope("bank-answers", { themes: {}, bank_errors: [] }),
  });
  await openSample(page);
  const remove = page.doc.querySelector("#bank-list [aria-label^='Remove']");
  mouse(page.win, remove, "click");
  await settle();
  assert.deepEqual(page.app.state.session.banks, []);
  assert.deepEqual(actions(page.posted), [
    "choose-folder",
    "open-project",
    "open-recent",
    "bank-answers",
  ]);
  assert.equal(page.doc.querySelectorAll("#bank-list li").length, 0);
});

test("a failed bank lookup is reported and leaves the answers alone", async () => {
  const page = started({
    "bank-answers": () => ({ error: { kind: "timeout", detail: "slow" } }),
  });
  await openSample(page);
  assert.equal(status(page.doc), "bank-answers failed (timeout): slow");
});

test("a pin placed on the mask lands in the session and on the cells", async () => {
  const page = started();
  await openSample(page);
  page.doc.getElementById("pin-answer").value = "promise";
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Remove PROMISE"]'),
    "click",
  );
  mouse(page.win, page.doc.getElementById("pin-place"), "click");
  mouse(page.win, cellAt(page.doc, 2, 1), "click", { detail: 0 });
  const pins = page.app.state.session.pins;
  assert.deepEqual(pins.at(-1), {
    answer: "PROMISE",
    row: 2,
    col: 1,
    dir: "across",
  });
  assert.equal(cellAt(page.doc, 2, 1).textContent, "P");
});

test("Escape cancels a pending placement; other keys reach the mask's shortcuts", async () => {
  const page = started();
  await openSample(page);
  page.doc.getElementById("pin-answer").value = "PROMISE";
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Remove PROMISE"]'),
    "click",
  );
  mouse(page.win, page.doc.getElementById("pin-place"), "click");
  key(page.win, page.doc.body, "Escape");
  assert.equal(
    page.doc.getElementById("pin-message").textContent,
    "Placement canceled.",
  );
  assert.equal(
    page.doc.getElementById("mask-grid").classList.contains("picking"),
    false,
  );
  key(page.win, page.doc.body, "Escape");
  mouse(page.win, cellAt(page.doc, 1, 1), "click", { detail: 0 });
  key(page.win, page.doc.body, "z", { metaKey: true });
  assert.equal(page.app.state.session.mask[1], SAMPLE.mask[1]);
});

test("menu items open, create, and close projects; a missing recent is reported", async () => {
  const page = started();
  page.win.pageApp.receive({ event: "menu", item: "open" });
  await settle();
  assert.equal(page.app.state.folder, FOLDER);
  mouse(page.win, cellAt(page.doc, 1, 1), "click", { detail: 0 });
  page.win.pageApp.receive({ event: "menu", item: "close" });
  await settle();
  assert.equal(page.app.state.folder, null);
  assert.equal(page.posted.at(-1).action, "save-session");
  assert.equal(
    page.doc.getElementById("workspace").hasAttribute("inert"),
    true,
  );
  assert.equal(
    page.doc.getElementById("project-name").textContent,
    "No project open",
  );
  page.win.pageApp.receive({ event: "menu", item: "new" });
  await settle();
  assert.deepEqual(actions(page.posted).slice(-2), [
    "new-project",
    "open-recent",
  ]);
  page.win.pageApp.receive({ event: "menu", item: "export-svg" });
  page.win.pageApp.receive({ event: "recent-missing", path: "/gone/<b>x</b>" });
  assert.equal(
    status(page.doc),
    "The project /gone/<b>x</b> is no longer there.",
  );
});

test("leaving the page saves a pending burst at once", async () => {
  const page = started();
  await openSample(page);
  page.app.commit({});
  page.win.dispatchEvent(new page.win.Event("pagehide"));
  await settle();
  assert.equal(page.posted.at(-1).action, "save-session");
});

test("by default the debounce runs on the window's own timers", async () => {
  const win = loadPage();
  const posted = fakeShell(win, sampleAnswers());
  const app = startApp(win.document, win);
  app.commit({});
  assert.equal(app.saver.pending(), true);
  app.saver.cancel();
  app.commit({});
  app.saver.flush();
  await settle();
  assert.deepEqual(actions(posted), []);
});

test("a pick armed before a project switch is dropped with the old project", async () => {
  const sonnet = { answer: "SONNET", theme: null, written: "SONNET" };
  const page = started({
    "bank-answers": () =>
      envelope("bank-answers", { answers: [...ANSWERS, sonnet], themes: {} }),
  });
  await openSample(page);
  page.doc.getElementById("pin-answer").value = "SONNET";
  mouse(page.win, page.doc.getElementById("pin-place"), "click");
  page.win.pageApp.receive({ event: "menu", item: "close" });
  page.win.pageApp.receive({ event: "menu", item: "open" });
  await settle();
  const grid = page.doc.getElementById("mask-grid");
  assert.equal(grid.classList.contains("picking"), false);
  mouse(page.win, cellAt(page.doc, 1, 1), "click", { detail: 0 });
  assert.deepEqual(page.app.state.session.pins, SAMPLE.pins);
  assert.equal(page.app.state.session.mask[1][1], "X");
});

// A queued cancel would never settle, so a regression fails on the timeout.
test(
  "a native action posts at once while a backend call is unanswered",
  {
    timeout: 2000,
  },
  async () => {
    const page = started();
    const fill = page.app.ask("fill", {}); // no answer: it stays in flight
    await settle();
    const canceled = await page.app.ask("cancel", {});
    assert.deepEqual(canceled, {});
    assert.deepEqual(actions(page.posted), ["fill", "cancel"]);
    page.app.ask("save-session", {}); // a second backend call waits its turn
    await settle();
    assert.deepEqual(actions(page.posted), ["fill", "cancel"]);
    assert.equal(typeof fill.then, "function");
  },
);

test("a bank lookup answered after the project closed shows nothing", async () => {
  const held = deferred();
  const page = started({ "bank-answers": () => held.promise });
  await openSample(page);
  page.win.pageApp.receive({ event: "menu", item: "close" });
  held.resolve(
    envelope("bank-answers", { answers: ANSWERS, themes: {}, bank_errors: [] }),
  );
  await settle();
  assert.equal(page.doc.querySelectorAll("#answer-list li").length, 0);
  assert.equal(page.doc.querySelectorAll("#pin-choices option").length, 0);
});

test("a save answered after the project closed lists no problems", async () => {
  const held = deferred();
  const page = started({ "save-session": () => held.promise });
  await openSample(page);
  page.app.commit({});
  page.timers.run();
  await settle();
  page.win.pageApp.receive({ event: "menu", item: "close" });
  held.resolve(
    envelope("save-session", {
      mask_errors: [{ line: null, reason: "stale" }],
    }),
  );
  await settle();
  assert.equal(page.doc.querySelectorAll("#mask-errors li").length, 0);
});

test("a bank chosen while the project changed is dropped", async () => {
  const held = deferred();
  const page = started({ "choose-file": () => held.promise });
  await openSample(page);
  mouse(page.win, page.doc.getElementById("bank-add"), "click");
  await settle();
  page.win.pageApp.receive({ event: "menu", item: "close" });
  page.win.pageApp.receive({ event: "menu", item: "open" });
  await settle();
  const reopened = page.posted.length;
  held.resolve({ path: `${FOLDER}/banks/extra.json` });
  await settle();
  page.timers.run();
  await settle();
  assert.deepEqual(page.app.state.session.banks, SAMPLE.banks);
  assert.deepEqual(actions(page.posted.slice(reopened)), []);
});
