// Parity tests for reports, remedies, SVG/JSON export, grid editor, masks, pins, commands, and session reset (DCW-P02, P03, P04, P07, P08, P11, P12, P14).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { startApp } from "../js/app.js";
import {
  MAX_CELL,
  MIN_RUN,
  fillProblems,
  validateField,
} from "../js/settings.js";
import { mountPins } from "../js/ui_pins.js";
import { refusalOption } from "../js/ui_run.js";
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

test("DCW-P02 & P03 & P04: full report viewer, remedies, active SVG export, grid JSON export, reveal round", async () => {
  const page = startWith({
    fill: () =>
      envelope(
        "fill",
        {
          round: 3,
          svg: "<svg/>",
          svg_path: "rounds/003/preview.svg",
          report_path: "rounds/003/report.txt",
          report_truncated: true,
          rows: ["CAT"],
          conforming: false,
          missed: [],
          strays: [],
          featured: [],
          remedies: ["raise Maximum blocked % to 50.0 or higher"],
        },
        1,
        "truncated report\n",
      ),
    "read-report": (req) =>
      req.offset
        ? envelope("read-report", {
            text: "part2",
            next_offset: 10,
            total_chars: 10,
            done: true,
            sha256: "a".repeat(64),
            path: "rounds/003/report.txt",
          })
        : envelope("read-report", {
            text: "part1 ",
            next_offset: 5,
            total_chars: 10,
            done: false,
            sha256: "a".repeat(64),
            path: "rounds/003/report.txt",
          }),
    gaps: () =>
      envelope("gaps", {
        svg: "<svg/>",
        svg_path: ".reports/last-gaps.svg",
        report_path: ".reports/last-gaps.txt",
        report_truncated: false,
        gaps: [],
      }),
  });
  await open(page);
  mouse(page.win, page.doc.getElementById("run-fill"), "click");
  await settle();

  assert.deepEqual(
    [...page.doc.querySelectorAll("#result-remedies li")].map(
      (li) => li.textContent,
    ),
    ["raise Maximum blocked % to 50.0 or higher"],
  );

  mouse(page.win, page.doc.getElementById("report-view-full"), "click");
  await settle();
  assert.equal(page.doc.getElementById("report-full-viewer").hidden, false);
  assert.equal(
    page.doc.getElementById("report-full-text").textContent,
    "part1 ",
  );
  mouse(page.win, page.doc.getElementById("report-full-next"), "click");
  await settle();
  assert.equal(
    page.doc.getElementById("report-full-text").textContent,
    "part2",
  );

  mouse(page.win, page.doc.getElementById("report-reveal"), "click");
  await settle();
  assert.equal(
    page.posted.find((m) => m.action === "reveal").request.path,
    `${FOLDER}/rounds/003/report.txt`,
  );

  mouse(page.win, page.doc.getElementById("run-gaps"), "click");
  await settle();
  mouse(page.win, page.doc.getElementById("round-export"), "click");
  await settle();
  assert.equal(
    page.posted.find((m) => m.action === "save-file").request.source,
    `${FOLDER}/.reports/last-gaps.svg`,
  );

  mouse(page.win, page.doc.getElementById("round-export-json"), "click");
  await settle();
  const jsonSave = page.posted.filter((m) => m.action === "save-file").at(-1);
  assert.equal(
    jsonSave.request.source,
    `${FOLDER}/rounds/003/grid_source.json`,
  );

  mouse(page.win, page.doc.getElementById("round-reveal"), "click");
  await settle();
  assert.equal(
    page.posted.filter((m) => m.action === "reveal").at(-1).request.path,
    `${FOLDER}/rounds/003`,
  );
});

test("DCW-P03: source grid editor clears stray into a new round and external source picker passes source_path", async () => {
  const page = startWith({
    "read-grid": () =>
      envelope("read-grid", {
        round: 1,
        rows: ["CAT", "O.Q"],
        strays: [[1, 2, "Q"]],
        sha256: "b".repeat(64),
      }),
    "save-grid": () =>
      envelope("save-grid", {
        round: 3,
        rows: ["CAT", "O.."],
        strays: [],
        svg: "<svg/>",
        svg_path: "rounds/003/preview.svg",
        report_path: "rounds/003/report.txt",
      }),
    "choose-file": () => ({ path: "/ext/source.json" }),
    fill: () =>
      envelope("fill", {
        round: 4,
        svg: "<svg/>",
        svg_path: "rounds/004/preview.svg",
        report_path: "rounds/004/report.txt",
        rows: ["CAT"],
        conforming: true,
        missed: [],
        strays: [],
        featured: [],
        remedies: [],
      }),
  });
  await open(page);
  mouse(page.win, page.doc.getElementById("round-edit-grid"), "click");
  await settle();
  const strayCell = page.doc.querySelector(
    '#grid-editor-cells [data-row="1"][data-col="2"]',
  );
  assert.equal(strayCell.classList.contains("stray"), true);
  strayCell.value = ".";
  strayCell.dispatchEvent(new page.win.Event("input", { bubbles: true }));
  mouse(page.win, page.doc.getElementById("grid-editor-save"), "click");
  await settle();
  const saved = page.posted.find((m) => m.action === "save-grid");
  assert.deepEqual(saved.request.rows, ["CAT", "O.."]);
  assert.equal(page.app.state.session.current_round, 3);

  mouse(page.win, page.doc.getElementById("source-file-choose"), "click");
  await settle();
  mouse(page.win, page.doc.getElementById("run-fill"), "click");
  await settle();
  assert.equal(
    page.posted.find((m) => m.action === "fill").request.source_path,
    "/ext/source.json",
  );
});

test("DCW-P07 & P08 & P11 & P12 & P14: mask clear/import, unmasked pin, refusalOption, command mode, validation, delete/reset", async () => {
  assert.equal(MAX_CELL, 1000);
  assert.equal(MIN_RUN, 2);
  assert.match(validateField("cell", 1001, "preview") ?? "", /at most 1000/);
  assert.match(validateField("min_length", 1, "shade") ?? "", /at least 2/);
  assert.match(
    fillProblems({ ...SAMPLE.fill, prefer: ["SWEET PEA", "sweetpea"] })[0]
      ?.message ?? "",
    /twice/,
  );
  assert.equal(
    refusalOption(
      "--source puts the letter Q in cell 0,0, which --mask forbids a letter",
    ),
    "--mask",
  );
  assert.equal(
    refusalOption("the featured answer 'ROSE' is not in the bank"),
    "--feature",
  );
  assert.equal(
    refusalOption("the preferred answer 'ROSE' is not in the bank"),
    "--prefer",
  );

  // DCW-P08: unmasked pin coordinates & clearing stale message on remove.
  const win = loadPage();
  const doc = win.document;
  const byId = (id) => doc.getElementById(id);
  const pinChanges = [];
  const pinsApi = mountPins(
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
    { armPick: () => {}, onChange: (next) => pinChanges.push(next) },
  );
  pinsApi.setAnswers([{ answer: "ROSE", theme: null, written: "ROSE" }]);
  byId("pin-answer").value = "ROSE";
  byId("pin-row").value = "2";
  byId("pin-col").value = "3";
  mouse(win, byId("pin-place-coords"), "click");
  assert.deepEqual(pinChanges.at(-1), [
    { answer: "ROSE", row: 1, col: 2, dir: "across" },
  ]);
  byId("pin-message").textContent = "stale refusal";
  mouse(win, doc.querySelector('[aria-label="Remove ROSE"]'), "click");
  assert.equal(byId("pin-message").textContent, "");

  // DCW-P07, P11, P12 (absorb_entries), P14 (delete round, reset session).
  const page = startWith({
    "choose-file": () => ({ path: `${FOLDER}/mask.txt` }),
    "read-mask": () =>
      envelope("read-mask", { rows: ["X.", ".."], mask_errors: [] }),
    "command-line": () =>
      envelope("command-line", { argv: ["gaps"], text: "cw gaps" }),
    "delete-round": () =>
      envelope("delete-round", { rounds: [2], current_round: 2 }),
  });
  await open(page);
  mouse(page.win, page.doc.getElementById("mask-clear"), "click");
  assert.deepEqual(page.app.state.session.mask, []);
  mouse(page.win, page.doc.getElementById("mask-import"), "click");
  await settle();
  assert.deepEqual(page.app.state.session.mask, ["X.", ".."]);

  page.doc.getElementById("command-mode").value = "gaps";
  mouse(page.win, page.doc.getElementById("copy-command"), "click");
  await settle();
  assert.equal(
    page.posted.find((m) => m.action === "command-line").request.mode,
    "gaps",
  );

  const absorb = page.doc.getElementById("setting-fill-absorb_entries");
  absorb.checked = true;
  absorb.dispatchEvent(new page.win.Event("change", { bubbles: true }));
  mouse(page.win, page.doc.getElementById("run-fill"), "click");
  await settle();
  assert.equal(page.posted.filter((m) => m.action === "fill").length, 0);
  assert.match(
    page.doc.getElementById("setting-fill-absorb_entries-error").textContent,
    /source/i,
  );

  mouse(page.win, page.doc.getElementById("round-delete"), "click");
  assert.equal(page.doc.getElementById("confirm-dialog").hidden, false);
  mouse(page.win, page.doc.getElementById("confirm-accept"), "click");
  await settle();
  assert.deepEqual(page.app.state.rounds, [2]);

  // Malformed session reset flow.
  const resetPage = startWith({
    "open-project": () =>
      envelope(
        "open-project",
        { session_malformed: true },
        2,
        "session.json: bad json\n",
      ),
    "reset-session": () =>
      envelope("reset-session", {
        session: { ...SAMPLE, banks: [], mask: [], current_round: 1 },
        rounds: [1],
        backup: "session.json.bak",
        mask_errors: [],
      }),
  });
  await open(resetPage);
  assert.equal(resetPage.doc.getElementById("confirm-dialog").hidden, false);
  mouse(resetPage.win, resetPage.doc.getElementById("confirm-accept"), "click");
  await settle();
  assert.equal(
    resetPage.posted.filter((m) => m.action === "reset-session").length,
    1,
  );
  assert.equal(resetPage.app.state.folder, FOLDER);
});
