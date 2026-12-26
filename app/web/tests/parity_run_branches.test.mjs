// Branch-coverage tests for parity editors, extras, pins, and run controls.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { startApp } from "../js/app.js";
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

function start(overrides = {}, sessionOverrides = {}, rounds = [1, 2]) {
  const win = loadPage();
  const posted = fakeShell(win, {
    "choose-folder": () => ({ path: FOLDER }),
    "open-project": () =>
      envelope("open-project", {
        session: {
          ...SAMPLE,
          banks: [LOCAL_BANK, EXT_BANK],
          current_round: rounds[0] ?? 0,
          ...sessionOverrides,
        },
        rounds,
        adopted: false,
      }),
    "bank-answers": () =>
      envelope("bank-answers", { answers: [], themes: {}, bank_errors: [] }),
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

test("app_run_extras and app_runs cover list edit, grid edit, report viewer, export, delete, and source clear", async () => {
  const page = start(
    {
      "choose-file": () => ({ path: null }),
      "read-list": () =>
        envelope("read-list", { path: "lists/a.txt", text: "A\n" }),
      "save-list": () => envelope("save-list", { path: "lists/a.txt" }),
      "read-grid": () => envelope("read-grid", {}, 2, "grid gone\n"),
      "save-grid": () => envelope("save-grid", {}, 2, "bad grid\n"),
      "read-report": () => envelope("read-report", {}, 2, "no report\n"),
      "delete-round": () => envelope("delete-round", {}, 2, "cannot delete\n"),
      "save-file": () => ({ path: null }),
    },
    {
      gaps: { ...SAMPLE.gaps, words: ["lists/a.txt"] },
      shade: { ...SAMPLE.shade, words: "lists/b.txt" },
    },
  );
  await open(page);
  mouse(page.win, page.doc.getElementById("source-file-choose"), "click");
  await settle();
  mouse(page.win, page.doc.getElementById("source-file-clear"), "click");
  mouse(
    page.win,
    page.doc.getElementById("setting-fill-excluded_terms-edit-list"),
    "click",
  );
  await settle();
  assert.match(page.doc.getElementById("status").textContent, /New list/);
  mouse(
    page.win,
    page.doc.getElementById("setting-gaps-words-edit-list"),
    "click",
  );
  await settle();
  mouse(page.win, page.doc.getElementById("list-editor-save"), "click");
  await settle();
  assert.deepEqual(page.app.state.session.gaps.words, ["lists/a.txt"]);

  const page2 = start(
    {
      "save-list": () => envelope("save-list", { path: "lists/c.txt" }),
      "read-list": () => envelope("read-list", {}, 2, "unreadable\n"),
      "read-grid": () =>
        envelope("read-grid", {
          round: 1,
          rows: ["CAT"],
          strays: [],
          sha256: "c".repeat(64),
        }),
      "save-grid": () => envelope("save-grid", {}, 2, "stale\n"),
    },
    { gaps: { ...SAMPLE.gaps, words: ["lists/a.txt"] } },
  );
  await open(page2);
  mouse(
    page2.win,
    page2.doc.getElementById("setting-gaps-words-new-list"),
    "click",
  );
  page2.doc.getElementById("list-editor-path").value = "lists/c.txt";
  mouse(page2.win, page2.doc.getElementById("list-editor-save"), "click");
  await settle();
  assert.deepEqual(page2.app.state.session.gaps.words, [
    "lists/a.txt",
    "lists/c.txt",
  ]);
  mouse(
    page2.win,
    page2.doc.getElementById("setting-gaps-words-edit-list"),
    "click",
  );
  await settle();
  assert.equal(page2.doc.getElementById("status").textContent, "unreadable");

  mouse(page.win, page.doc.getElementById("round-edit-grid"), "click");
  await settle();
  assert.equal(page.doc.getElementById("status").textContent, "grid gone");
  mouse(page2.win, page2.doc.getElementById("round-edit-grid"), "click");
  await settle();
  mouse(page2.win, page2.doc.getElementById("grid-editor-save"), "click");
  await settle();
  assert.equal(
    page2.doc.getElementById("grid-editor-error").textContent,
    "stale",
  );

  mouse(page.win, page.doc.getElementById("round-delete"), "click");
  mouse(page.win, page.doc.getElementById("confirm-cancel"), "click");
  await settle();
  mouse(page.win, page.doc.getElementById("round-delete"), "click");
  mouse(page.win, page.doc.getElementById("confirm-accept"), "click");
  await settle();
  assert.equal(page.doc.getElementById("status").textContent, "cannot delete");

  const noSvgPage = start(
    {
      shade: () =>
        envelope("shade", {
          svg: null,
          svg_path: null,
          report_path: ".reports/last-shade.txt",
          report_truncated: false,
          found: [],
        }),
      "read-report": () =>
        envelope("read-report", {
          text: "shade report",
          next_offset: 12,
          total_chars: 12,
          done: true,
          sha256: "e".repeat(64),
          path: ".reports/last-shade.txt",
        }),
    },
    { shade: { ...SAMPLE.shade, words: "lists/w.txt" } },
  );
  await open(noSvgPage);
  mouse(noSvgPage.win, noSvgPage.doc.getElementById("run-shade"), "click");
  await settle();
  noSvgPage.win.pageApp.receive(
    JSON.stringify({ event: "menu", item: "export-svg" }),
  );
  await settle();
  assert.equal(
    noSvgPage.doc.getElementById("status").textContent,
    "The current view has no SVG to export.",
  );
  mouse(
    noSvgPage.win,
    noSvgPage.doc.getElementById("report-view-full"),
    "click",
  );
  await settle();
  assert.equal(
    noSvgPage.doc.getElementById("report-full-text").textContent,
    "shade report",
  );
  mouse(
    noSvgPage.win,
    noSvgPage.doc.getElementById("report-full-close"),
    "click",
  );
});

test("app_run_extras and app_runs cover empty-round, closed, null-reply, and mode guards", async () => {
  const noRound = start({}, {}, []);
  await open(noRound);
  for (const id of [
    "round-export-json",
    "round-reveal",
    "round-delete",
    "round-edit-grid",
  ]) {
    noRound.doc.getElementById(id).disabled = false;
    mouse(noRound.win, noRound.doc.getElementById(id), "click");
  }
  mouse(noRound.win, noRound.doc.getElementById("report-view-full"), "click");
  noRound.doc.getElementById("command-mode").value = "fill-again";
  mouse(noRound.win, noRound.doc.getElementById("copy-command"), "click");
  await settle();
  assert.match(
    noRound.doc.getElementById("status").textContent,
    /Fill or pick/,
  );

  const closed = start();
  mouse(closed.win, closed.doc.getElementById("mask-import"), "click");
  mouse(
    closed.win,
    closed.doc.getElementById("setting-gaps-words-edit-list"),
    "click",
  );
  await settle();

  const nulls = start(
    {
      "bank-answers": () => ({
        schema: 1,
        action: "bank-answers",
        exit: 0,
        report: "",
        result: { answers: [], themes: {}, bank_errors: [] },
      }),
      "choose-file": () => ({ path: `${FOLDER}/mask.txt` }),
      "read-mask": () => envelope("read-mask", { rows: ["X.", ".."] }),
      "read-list": () => ({ error: { kind: "backend", detail: "no list" } }),
      "save-list": () => ({ error: { kind: "backend", detail: "no save" } }),
      "read-grid": () => ({ error: { kind: "backend", detail: "no grid" } }),
      "read-report": () => ({ error: { kind: "backend", detail: "no rep" } }),
      "delete-round": () => ({ error: { kind: "backend", detail: "no del" } }),
      "command-line": () =>
        envelope("command-line", { argv: ["fill"], text: "cw fill" }),
    },
    {
      gaps: { ...SAMPLE.gaps, words: ["/outside/words.txt"] },
      shade: { ...SAMPLE.shade, words: "lists/single.txt" },
    },
  );
  await open(nulls);
  mouse(nulls.win, nulls.doc.getElementById("mask-import"), "click");
  await settle();
  mouse(
    nulls.win,
    nulls.doc.getElementById("setting-gaps-words-edit-list"),
    "click",
  );
  await settle();
  mouse(
    nulls.win,
    nulls.doc.getElementById("setting-shade-words-edit-list"),
    "click",
  );
  await settle();
  mouse(
    nulls.win,
    nulls.doc.getElementById("setting-gaps-words-new-list"),
    "click",
  );
  nulls.doc.getElementById("list-editor-path").value = "lists/n.txt";
  mouse(nulls.win, nulls.doc.getElementById("list-editor-save"), "click");
  await settle();
  mouse(nulls.win, nulls.doc.getElementById("round-edit-grid"), "click");
  await settle();
  mouse(nulls.win, nulls.doc.getElementById("report-view-full"), "click");
  await settle();
  mouse(nulls.win, nulls.doc.getElementById("round-delete"), "click");
  mouse(nulls.win, nulls.doc.getElementById("confirm-accept"), "click");
  await settle();
  mouse(nulls.win, nulls.doc.getElementById("source-file-choose"), "click");
  await settle();
  nulls.doc.getElementById("command-mode").value = "fill";
  mouse(nulls.win, nulls.doc.getElementById("copy-command"), "click");
  await settle();
  assert.equal(
    nulls.posted.find((m) => m.action === "command-line").request.source_path,
    "mask.txt",
  );
  nulls.doc.getElementById("command-mode").value = "fill-again";
  mouse(nulls.win, nulls.doc.getElementById("copy-command"), "click");
  await settle();

  const gridNull = start({
    "read-grid": () =>
      envelope("read-grid", {
        round: 1,
        rows: ["A"],
        strays: [],
        sha256: "f".repeat(64),
      }),
    "save-grid": () => ({ error: { kind: "backend", detail: "lost" } }),
    gaps: () => ({
      schema: 1,
      action: "gaps",
      exit: 0,
      report: "",
      warnings: [],
    }),
  });
  await open(gridNull);
  mouse(gridNull.win, gridNull.doc.getElementById("round-edit-grid"), "click");
  await settle();
  mouse(gridNull.win, gridNull.doc.getElementById("grid-editor-save"), "click");
  await settle();
  mouse(gridNull.win, gridNull.doc.getElementById("run-gaps"), "click");
  await settle();

  const gridNoSvg = start({
    "read-grid": () =>
      envelope("read-grid", {
        round: 1,
        rows: ["A"],
        strays: [],
        sha256: "f".repeat(64),
      }),
    "save-grid": () =>
      envelope("save-grid", {
        round: 3,
        rows: ["A"],
        strays: [],
        svg: null,
        report_path: "rounds/003/report.txt",
      }),
  });
  await open(gridNoSvg);
  mouse(
    gridNoSvg.win,
    gridNoSvg.doc.getElementById("round-edit-grid"),
    "click",
  );
  await settle();
  mouse(
    gridNoSvg.win,
    gridNoSvg.doc.getElementById("grid-editor-save"),
    "click",
  );
  await settle();
  assert.equal(gridNoSvg.doc.getElementById("round-export").disabled, true);

  const errExtras = start({
    "save-list": () => envelope("save-list", {}, 2, "bad list\n"),
    "read-report": () => envelope("read-report", {}, 2, "report missing\n"),
  });
  await open(errExtras);
  mouse(
    errExtras.win,
    errExtras.doc.getElementById("setting-gaps-words-new-list"),
    "click",
  );
  errExtras.doc.getElementById("list-editor-path").value = "lists/bad.txt";
  mouse(
    errExtras.win,
    errExtras.doc.getElementById("list-editor-save"),
    "click",
  );
  await settle();
  assert.equal(
    errExtras.doc.getElementById("list-editor-error").textContent,
    "bad list",
  );
  mouse(
    errExtras.win,
    errExtras.doc.getElementById("report-view-full"),
    "click",
  );
  await settle();
  assert.equal(
    errExtras.doc.getElementById("status").textContent,
    "report missing",
  );
});

test("deleteRound bails when project changes during confirm, and pickRound/delete close editors", async () => {
  const page = start({
    "read-report": () =>
      envelope("read-report", {
        text: "full report",
        next_offset: 11,
        total_chars: 11,
        done: true,
        sha256: "a".repeat(64),
        path: "rounds/001/report.txt",
      }),
    "read-grid": () =>
      envelope("read-grid", {
        round: 1,
        rows: ["CAT"],
        strays: [],
        sha256: "b".repeat(64),
      }),
    preview: () =>
      envelope("preview", {
        svg: "<svg/>",
        svg_path: "rounds/002/preview.svg",
        report_path: ".reports/last-preview.txt",
        report_truncated: false,
      }),
    "delete-round": () =>
      envelope("delete-round", { rounds: [1], current_round: 1 }),
  });
  await open(page);
  mouse(page.win, page.doc.getElementById("report-view-full"), "click");
  await settle();
  mouse(page.win, page.doc.getElementById("round-edit-grid"), "click");
  await settle();
  assert.equal(page.doc.getElementById("report-full-viewer").hidden, false);
  assert.equal(page.doc.getElementById("grid-editor").hidden, false);

  // pickRound closes both reportViewer and gridEditor.
  mouse(page.win, page.doc.getElementById("round-forward"), "click");
  await settle();
  assert.equal(page.doc.getElementById("report-full-viewer").hidden, true);
  assert.equal(page.doc.getElementById("grid-editor").hidden, true);

  // Reopen both and verify delete closes them.
  mouse(page.win, page.doc.getElementById("report-view-full"), "click");
  await settle();
  mouse(page.win, page.doc.getElementById("round-edit-grid"), "click");
  await settle();
  mouse(page.win, page.doc.getElementById("round-delete"), "click");
  mouse(page.win, page.doc.getElementById("confirm-accept"), "click");
  await settle();
  assert.equal(page.doc.getElementById("report-full-viewer").hidden, true);
  assert.equal(page.doc.getElementById("grid-editor").hidden, true);

  // Project closing/changing while delete confirm is open skips delete-round.
  const race = start({
    "delete-round": () =>
      envelope("delete-round", { rounds: [], current_round: 0 }),
  });
  await open(race);
  mouse(race.win, race.doc.getElementById("round-delete"), "click");
  assert.equal(race.doc.getElementById("confirm-dialog").hidden, false);
  race.app.state.folder = null;
  mouse(race.win, race.doc.getElementById("confirm-accept"), "click");
  await settle();
  assert.equal(
    race.posted.filter((m) => m.action === "delete-round").length,
    0,
  );
});
