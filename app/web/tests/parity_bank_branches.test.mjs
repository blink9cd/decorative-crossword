// Branch-coverage tests for bank copy, repair, mask import, and session reset parity paths.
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

test("copy-bank handles null reply and exit 2 refusal", async () => {
  const refused = start({
    "copy-bank": () => envelope("copy-bank", {}, 2, "collision\n"),
  });
  await open(refused);
  mouse(
    refused.win,
    refused.doc.querySelector(`[aria-label="Copy ${EXT_BANK} into project"]`),
    "click",
  );
  await settle();
  assert.equal(refused.doc.getElementById("status").textContent, "collision");

  const failed = start({
    "copy-bank": () => ({ error: { kind: "backend", detail: "down" } }),
  });
  await open(failed);
  mouse(
    failed.win,
    failed.doc.querySelector(`[aria-label="Copy ${EXT_BANK} into project"]`),
    "click",
  );
  await settle();
  assert.match(failed.doc.getElementById("status").textContent, /down/);
});

test("read-bank repair handles utf8 mode, cancel, repair failure, and retry failure", async () => {
  const canceled = start({
    "read-bank": () =>
      envelope("read-bank", { repairable: "utf8" }, 2, "bad utf8\n"),
  });
  await open(canceled);
  mouse(
    canceled.win,
    canceled.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  assert.match(
    canceled.doc.getElementById("confirm-message").textContent,
    /U\+FFFD/,
  );
  mouse(canceled.win, canceled.doc.getElementById("confirm-cancel"), "click");
  await settle();
  assert.equal(canceled.doc.getElementById("bank-editor").hidden, true);

  const failRepair = start({
    "read-bank": () => envelope("read-bank", { repairable: "bom" }, 2, "bom\n"),
    "repair-bank": () => envelope("repair-bank", {}, 2, "cannot repair\n"),
  });
  await open(failRepair);
  mouse(
    failRepair.win,
    failRepair.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  mouse(
    failRepair.win,
    failRepair.doc.getElementById("confirm-accept"),
    "click",
  );
  await settle();
  assert.equal(
    failRepair.doc.getElementById("status").textContent,
    "cannot repair",
  );

  const nullRepair = start({
    "read-bank": () => envelope("read-bank", { repairable: "bom" }, 2, "bom\n"),
    "repair-bank": () => ({ error: { kind: "backend", detail: "lost" } }),
  });
  await open(nullRepair);
  mouse(
    nullRepair.win,
    nullRepair.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  mouse(
    nullRepair.win,
    nullRepair.doc.getElementById("confirm-accept"),
    "click",
  );
  await settle();
  assert.equal(nullRepair.doc.getElementById("bank-editor").hidden, true);

  let reads = 0;
  const failRetry = start({
    "read-bank": () => {
      reads += 1;
      return reads === 1
        ? envelope("read-bank", { repairable: "bom" }, 2, "bom\n")
        : envelope("read-bank", {}, 2, "still broken\n");
    },
    "repair-bank": () => envelope("repair-bank", { repaired: true }),
  });
  await open(failRetry);
  mouse(
    failRetry.win,
    failRetry.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  mouse(failRetry.win, failRetry.doc.getElementById("confirm-accept"), "click");
  await settle();
  assert.equal(
    failRetry.doc.getElementById("status").textContent,
    "still broken",
  );

  let readsNull = 0;
  const nullRetry = start({
    "read-bank": () => {
      readsNull += 1;
      return readsNull === 1
        ? envelope("read-bank", { repairable: "bom" }, 2, "bom\n")
        : { error: { kind: "backend", detail: "lost" } };
    },
    "repair-bank": () => envelope("repair-bank", { repaired: true }),
  });
  await open(nullRetry);
  mouse(
    nullRetry.win,
    nullRetry.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  mouse(nullRetry.win, nullRetry.doc.getElementById("confirm-accept"), "click");
  await settle();
  assert.equal(nullRetry.doc.getElementById("bank-editor").hidden, true);
});

test("importMaskFile handles canceled chooser, failed read, and refused read", async () => {
  const canceled = start({ "choose-file": () => ({ path: null }) });
  await open(canceled);
  mouse(canceled.win, canceled.doc.getElementById("mask-import"), "click");
  await settle();

  const refused = start({
    "choose-file": () => ({ path: `${FOLDER}/mask.txt` }),
    "read-mask": () => envelope("read-mask", {}, 2, "bad mask file\n"),
  });
  await open(refused);
  mouse(refused.win, refused.doc.getElementById("mask-import"), "click");
  await settle();
  assert.equal(
    refused.doc.getElementById("status").textContent,
    "bad mask file",
  );

  const failed = start({
    "choose-file": () => ({ path: `${FOLDER}/mask.txt` }),
    "read-mask": () => ({ error: { kind: "backend", detail: "io" } }),
  });
  await open(failed);
  mouse(failed.win, failed.doc.getElementById("mask-import"), "click");
  await settle();
  assert.match(failed.doc.getElementById("status").textContent, /io/);
});

test("reset-session handles cancel, bridge failure, refusal, and no backup name", async () => {
  const cancelReset = start({
    "open-project": () =>
      envelope("open-project", { session_malformed: true }, 2, "corrupt\n"),
  });
  await open(cancelReset);
  mouse(
    cancelReset.win,
    cancelReset.doc.getElementById("confirm-cancel"),
    "click",
  );
  await settle();
  assert.equal(cancelReset.doc.getElementById("status").textContent, "corrupt");

  const failReset = start({
    "open-project": () =>
      envelope("open-project", { session_malformed: true }, 2, "corrupt\n"),
    "reset-session": () => ({ error: { kind: "backend", detail: "boom" } }),
  });
  await open(failReset);
  mouse(failReset.win, failReset.doc.getElementById("confirm-accept"), "click");
  await settle();
  assert.equal(failReset.app.state.folder, null);

  const refuseReset = start({
    "open-project": () =>
      envelope("open-project", { session_malformed: true }, 2, "corrupt\n"),
    "reset-session": () => envelope("reset-session", {}, 2, "locked\n"),
  });
  await open(refuseReset);
  mouse(
    refuseReset.win,
    refuseReset.doc.getElementById("confirm-accept"),
    "click",
  );
  await settle();
  assert.equal(refuseReset.doc.getElementById("status").textContent, "locked");

  const noBackup = start({
    "open-project": () =>
      envelope("open-project", { session_malformed: true }, 2, "corrupt\n"),
    "reset-session": () =>
      envelope("reset-session", {
        session: { ...SAMPLE, banks: [], mask: [], current_round: 0 },
        rounds: [],
        backup: null,
        mask_errors: [],
      }),
  });
  await open(noBackup);
  mouse(noBackup.win, noBackup.doc.getElementById("confirm-accept"), "click");
  await settle();
  assert.equal(
    noBackup.doc.getElementById("status").textContent,
    "Reset session for Sample.",
  );
});

test("editBank handles BOM+invalid-UTF-8 follow-up repair and bails on project switch", async () => {
  let repairCalls = 0;
  let readCalls = 0;
  const both = start({
    "read-bank": () => {
      readCalls += 1;
      return readCalls === 1
        ? envelope("read-bank", { repairable: "bom" }, 2, "bom\n")
        : envelope("read-bank", { text: '{"themes":{},"entries":[]}' });
    },
    "repair-bank": () => {
      repairCalls += 1;
      return repairCalls === 1
        ? envelope(
            "repair-bank",
            { repairable: "utf8" },
            2,
            "also contains invalid UTF-8 bytes\n",
          )
        : envelope("repair-bank", {
            repaired: true,
            stripped_bom: true,
            replacements: 1,
          });
    },
  });
  await open(both);
  mouse(
    both.win,
    both.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  mouse(both.win, both.doc.getElementById("confirm-accept"), "click");
  await settle();
  assert.equal(both.doc.getElementById("confirm-dialog").hidden, false);
  assert.match(
    both.doc.getElementById("confirm-message").textContent,
    /U\+FFFD/,
  );
  mouse(both.win, both.doc.getElementById("confirm-accept"), "click");
  await settle();
  const modes = both.posted
    .filter((m) => m.action === "repair-bank")
    .map((m) => m.request.mode);
  assert.deepEqual(modes, ["strip-bom", "replace-invalid-utf8"]);
  assert.equal(both.doc.getElementById("bank-editor").hidden, false);

  // Project closing while the Repair confirm dialog is open drops the repair call.
  const race = start({
    "read-bank": () => envelope("read-bank", { repairable: "bom" }, 2, "bom\n"),
    "repair-bank": () => envelope("repair-bank", { repaired: true }),
  });
  await open(race);
  mouse(
    race.win,
    race.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  assert.equal(race.doc.getElementById("confirm-dialog").hidden, false);
  // Simulate project epoch advancing while confirm dialog stayed open (e.g. external state change).
  race.app.state.folder = null;
  race.app.state.session = { ...race.app.state.session, banks: [] };
  mouse(race.win, race.doc.getElementById("confirm-accept"), "click");
  await settle();
  assert.equal(race.posted.filter((m) => m.action === "repair-bank").length, 0);
});

test("openFolder bails before reset-session and showProject when projectEpoch changes", async () => {
  const { deferred } = await import("./dom_helpers.mjs");
  const heldFirst = deferred();
  const heldFolder = deferred();
  const heldSecond = deferred();
  let openCalls = 0;
  const raceOpen = start({
    "choose-folder": () => heldFolder.promise,
    "open-project": () => {
      openCalls += 1;
      return openCalls === 1 ? heldFirst.promise : heldSecond.promise;
    },
    "reset-session": () =>
      envelope("reset-session", {
        session: { ...SAMPLE, banks: [], current_round: 0 },
        rounds: [],
        backup: "session.json.bak",
        mask_errors: [],
      }),
  });
  // Start First via open-recent, and open choose-folder before First answers.
  raceOpen.win.pageApp.receive({
    event: "menu",
    item: "open-recent",
    path: "/work/First",
  });
  mouse(raceOpen.win, raceOpen.doc.getElementById("project-open"), "click");
  await settle();
  // First returns malformed -> opens confirm dialog capturing epoch 0.
  heldFirst.resolve(
    envelope("open-project", { session_malformed: true }, 2, "corrupt\n"),
  );
  await settle();
  assert.equal(raceOpen.doc.getElementById("confirm-dialog").hidden, false);
  // Folder chooser resolves Second and showProject bumps projectEpoch to 1.
  heldFolder.resolve({ path: "/work/Second" });
  heldSecond.resolve(
    envelope("open-project", {
      session: { ...SAMPLE, banks: [], current_round: 0 },
      rounds: [],
      adopted: false,
    }),
  );
  await settle();
  assert.equal(raceOpen.app.state.folder, "/work/Second");
  mouse(raceOpen.win, raceOpen.doc.getElementById("confirm-accept"), "click");
  await settle();
  assert.equal(
    raceOpen.posted.filter((m) => m.action === "reset-session").length,
    0,
  );
  assert.equal(raceOpen.app.state.folder, "/work/Second");

  // Also test projectEpoch changing while reset-session itself is in flight.
  const heldReset = deferred();
  const inFlight = start({
    "open-project": () =>
      envelope("open-project", { session_malformed: true }, 2, "corrupt\n"),
    "reset-session": () => heldReset.promise,
  });
  await open(inFlight);
  assert.equal(inFlight.doc.getElementById("confirm-dialog").hidden, false);
  mouse(inFlight.win, inFlight.doc.getElementById("confirm-accept"), "click");
  await settle();
  inFlight.win.pageApp.receive({ event: "menu", item: "close" });
  await settle();
  heldReset.resolve(
    envelope("reset-session", {
      session: { ...SAMPLE, banks: [], current_round: 0 },
      rounds: [],
      backup: "session.json.bak",
      mask_errors: [],
    }),
  );
  await settle();
  assert.equal(inFlight.app.state.folder, null);
});

test("editBank drops post-repair retry when bank was removed while retry was in flight", async () => {
  const { deferred } = await import("./dom_helpers.mjs");
  const retryGate = deferred();
  let reads = 0;
  const page = start({
    "read-bank": () => {
      reads += 1;
      return reads === 1
        ? envelope("read-bank", { repairable: "bom" }, 2, "bom\n")
        : retryGate.promise;
    },
    "repair-bank": () => envelope("repair-bank", { repaired: true }),
  });
  await open(page);
  mouse(
    page.win,
    page.doc.querySelector(`[aria-label="Edit ${LOCAL_BANK}"]`),
    "click",
  );
  await settle();
  mouse(page.win, page.doc.getElementById("confirm-accept"), "click");
  await settle();
  page.app.state.session = { ...page.app.state.session, banks: [] };
  retryGate.resolve(
    envelope("read-bank", { text: '{"themes":{},"entries":[]}' }),
  );
  await settle();
  assert.equal(page.doc.getElementById("bank-editor").hidden, true);
});
