// The page controller's runs, rounds, and results, in jsdom against a fake
// shell holding the sample project.
import assert from "node:assert/strict";
import test from "node:test";

import { startApp } from "../js/app.js";
import { runSummary } from "../js/app_runs.js";
import {
  deferred,
  fakeShell,
  fakeTimers,
  loadPage,
  settle,
} from "./dom_helpers.mjs";
import {
  FOLDER,
  SAMPLE,
  actionsAfter,
  answers,
  byId,
  click,
  clock,
  envelope,
  filled,
  fixture,
  last,
  opened,
  status,
} from "./run_page.mjs";

test("before a project opens every run and round control is off", () => {
  const win = loadPage();
  fakeShell(win, answers());
  startApp(win.document, win, { timers: fakeTimers(), clock });
  for (const id of [
    "run-fill",
    "run-fill-again",
    "run-gaps",
    "run-shade",
    "run-stop",
    "round-back",
    "round-show",
  ]) {
    assert.equal(win.document.getElementById(id).disabled, true, id);
  }
});

test("an opened project lists its rounds and fills its settings", async () => {
  const page = await opened();
  assert.equal(
    byId(page, "round-label").textContent,
    "No round shown (2 rounds)",
  );
  assert.equal(byId(page, "run-fill").disabled, false);
  assert.equal(byId(page, "run-fill-again").disabled, true);
  assert.equal(byId(page, "setting-fill-seed").value, "1");
});

test("a settings change lands in the session and is saved", async () => {
  const page = await opened();
  const seed = byId(page, "setting-fill-seed");
  seed.value = "12";
  seed.dispatchEvent(new page.win.Event("change", { bubbles: true }));
  assert.equal(page.app.state.session.fill.seed, 12);
  page.timers.run();
  await settle();
  assert.equal(last(page, "save-session").request.session.fill.seed, 12);
});

test("Fill runs the session, then shows and selects the new round", async () => {
  const page = await opened();
  await click(page, "run-fill");
  assert.deepEqual(last(page, "fill").request, {
    folder: FOLDER,
    session: SAMPLE,
  });
  assert.deepEqual(page.app.state.rounds, [1, 2, 3]);
  assert.equal(page.app.state.session.current_round, 3);
  assert.equal(status(page), "Round 3 saved.");
  assert.equal(byId(page, "round-label").textContent, "Round 3 (3 of 3)");
  const img = page.doc.querySelector("#result-picture img");
  assert.match(img.getAttribute("src"), /^data:image\/svg\+xml;charset=utf-8,/);
  assert.equal(byId(page, "run-fill-again").disabled, false);
  assert.equal(page.timers.live.size, 1);
});

test("Fill again sends the current round as source_round", async () => {
  const page = await opened({ fill: () => filled(4, "fill-exit1.json") });
  await click(page, "run-fill");
  await click(page, "run-fill-again");
  assert.equal(last(page, "fill").request.source_round, 4);
  assert.equal(
    status(page),
    "Round 4 saved, not conforming: the report lists what missed.",
  );
  assert.equal(
    page.doc.querySelectorAll("#overlay-grid .mark-missed").length,
    1,
  );
});

test("a refusal shows beside the setting, pin, or mask it names", async () => {
  const refusal = (report) => () => envelope("fill", {}, 2, `${report}\n`);
  const field = await opened({
    fill: refusal("decorative_crossword: --max-two-letter must be at least 0"),
  });
  await click(field, "run-fill");
  assert.equal(
    byId(field, "setting-fill-max_two_letter-error").textContent,
    "decorative_crossword: --max-two-letter must be at least 0",
  );
  assert.equal(status(field), "Fill refused: see the marked setting.");
  assert.deepEqual(field.app.state.rounds, [1, 2]);

  const pin = await opened({ fill: () => fixture("refusal.json") });
  await click(pin, "run-fill");
  assert.match(byId(pin, "pin-message").textContent, /--feature PROMISE/);
  assert.equal(status(pin), "Fill refused: see the pins.");

  const mask = await opened({
    fill: refusal("decorative_crossword: --mask holds no free cell"),
  });
  await click(mask, "run-fill");
  assert.match(byId(mask, "mask-errors").textContent, /--mask holds/);
  assert.equal(status(mask), "Fill refused: see the mask.");

  const other = await opened({
    fill: refusal("the folder already holds round 999"),
  });
  await click(other, "run-fill");
  assert.equal(
    status(other),
    "Fill refused: the folder already holds round 999",
  );
  assert.match(byId(other, "result-report").textContent, /round 999/);
});

test("a stopped or timed-out fill re-lists the rounds", async () => {
  for (const [kind, detail, said] of [
    ["canceled", "stopped", "Stopped."],
    [
      "timeout",
      "stopped after its 900-second timeout",
      "fill stopped after its 900-second timeout.",
    ],
  ]) {
    let listed = [1, 2];
    const page = await opened({
      fill: () => {
        listed = [1, 2, 3];
        return { error: { kind, detail } };
      },
      "open-project": () =>
        envelope("open-project", { session: SAMPLE, rounds: listed }),
    });
    const before = page.posted.length;
    await click(page, "run-fill");
    assert.deepEqual(actionsAfter(page, before), ["fill", "open-project"]);
    assert.deepEqual(page.app.state.rounds, [1, 2, 3]);
    assert.equal(page.app.state.session.current_round, 0);
    assert.equal(status(page), said);
    assert.equal(byId(page, "run-fill").disabled, false);
  }
});

test("a failed run says why and lists nothing again; a refused re-list changes nothing", async () => {
  const page = await opened({
    fill: () => ({ error: { kind: "backend", detail: "Traceback" } }),
  });
  const before = page.posted.length;
  await click(page, "run-fill");
  assert.deepEqual(actionsAfter(page, before), ["fill"]);
  assert.equal(status(page), "fill failed (backend): Traceback");

  let calls = 0;
  const gone = await opened({
    fill: () => ({ error: { kind: "canceled", detail: "stopped" } }),
    "open-project": () => {
      calls += 1;
      return calls === 1
        ? envelope("open-project", { session: SAMPLE, rounds: [1, 2] })
        : envelope("open-project", {}, 2, "gone\n");
    },
  });
  await click(gone, "run-fill");
  assert.deepEqual(gone.app.state.rounds, [1, 2]);
});

test("Gaps and Shade run on the current round and draw their overlays", async () => {
  const page = await opened();
  await click(page, "run-fill");
  await click(page, "run-gaps");
  assert.deepEqual(last(page, "gaps").request, {
    folder: FOLDER,
    session: page.app.state.session,
    round: 3,
  });
  assert.ok(page.doc.querySelectorAll("#overlay-grid .mark-gap").length > 0);
  assert.equal(status(page), "Gaps on round 3: 18 groups listed.");
  const word = byId(page, "setting-shade-word");
  word.value = "ROSE";
  word.dispatchEvent(new page.win.Event("change", { bubbles: true }));
  await click(page, "run-shade");
  assert.equal(last(page, "shade").request.round, 3);
  assert.equal(
    page.doc.querySelectorAll("#overlay-grid .mark-shade").length,
    4,
  );
  assert.equal(status(page), "Shade on round 3.");
});

test("a word-list shade says it drew no picture", async () => {
  const listed = fixture("shade-word.json");
  const page = await opened({
    shade: () => ({ ...listed, result: { ...listed.result, svg: null } }),
  });
  await click(page, "run-fill");
  const words = byId(page, "setting-shade-words");
  words.value = "lists/words.txt";
  words.dispatchEvent(new page.win.Event("change", { bubbles: true }));
  await click(page, "run-shade");
  assert.equal(status(page), "Shade on round 3: a word list draws no picture.");
});

test("a word-list shade carrying an unrelated warning still reports a word list draws no picture", async () => {
  const listed = fixture("shade-word.json");
  const page = await opened({
    shade: () => ({
      ...listed,
      result: { ...listed.result, svg: null },
      warnings: ["cell 3,9 (Q) belongs to no entry"],
    }),
  });
  await click(page, "run-fill");
  const words = byId(page, "setting-shade-words");
  words.value = "lists/words.txt";
  words.dispatchEvent(new page.win.Event("change", { bubbles: true }));
  await click(page, "run-shade");
  assert.equal(status(page), "Shade on round 3: a word list draws no picture.");
  assert.match(byId(page, "result-note").textContent, /word list/);
});

test("a grid shade whose SVG was omitted reports omission instead of claiming a word list", async () => {
  const shaded = fixture("shade-word.json");
  const page = await opened({
    shade: () => ({
      ...shaded,
      result: { ...shaded.result, svg: null, svg_omitted: true },
      warnings: ["SVG omitted: reply size limit"],
    }),
  });
  await click(page, "run-fill");
  const word = byId(page, "setting-shade-word");
  word.value = "ROSE";
  word.dispatchEvent(new page.win.Event("change", { bubbles: true }));
  await click(page, "run-shade");
  assert.equal(
    status(page),
    "Shade on round 3: picture omitted (see warnings).",
  );
  assert.doesNotMatch(byId(page, "result-note").textContent, /word list/);
  assert.match(byId(page, "result-note").textContent, /warnings/i);
});

test("settings with a problem stop a run before it starts", async () => {
  const page = await opened();
  await click(page, "run-fill");
  const before = page.posted.length;
  await click(page, "run-shade");
  assert.deepEqual(actionsAfter(page, before), []);
  assert.equal(status(page), "Fix the marked settings first.");
});

test("stepping a round selects it and draws it with preview", async () => {
  const page = await opened();
  await click(page, "round-back");
  assert.equal(page.app.state.session.current_round, 2);
  assert.deepEqual(last(page, "preview").request, {
    folder: FOLDER,
    session: page.app.state.session,
    round: 2,
  });
  assert.equal(status(page), "Showing round 2.");
  await click(page, "round-back");
  assert.equal(last(page, "preview").request.round, 1);
  await click(page, "round-forward");
  assert.equal(last(page, "preview").request.round, 2);
  await click(page, "round-show");
  assert.equal(last(page, "preview").request.round, 2);
});

test("a run answered after the project closed changes nothing", async () => {
  const held = deferred();
  const page = await opened({ fill: () => held.promise });
  await click(page, "run-fill");
  page.win.pageApp.receive({ event: "menu", item: "close" });
  held.resolve(filled(3));
  await settle();
  assert.deepEqual(page.app.state.rounds, []);
  assert.equal(page.doc.querySelector("#result-picture img").hidden, true);
  assert.equal(byId(page, "run-fill").disabled, true);
});

test("a re-list answered after the project changed is dropped", async () => {
  const held = deferred();
  let opens = 0;
  const page = await opened({
    fill: () => ({ error: { kind: "canceled", detail: "stopped" } }),
    "open-project": () => {
      opens += 1;
      return opens === 2
        ? held.promise
        : envelope("open-project", { session: SAMPLE, rounds: [1, 2] });
    },
  });
  await click(page, "run-fill");
  page.win.pageApp.receive({ event: "menu", item: "open" });
  await settle();
  held.resolve(envelope("open-project", { session: SAMPLE, rounds: [9] }));
  await settle();
  assert.deepEqual(page.app.state.rounds, [1, 2]);
});

test("Stop posts cancel at once, past the backend queue", async () => {
  const held = deferred();
  const page = await opened({ fill: () => held.promise });
  await click(page, "run-fill");
  await click(page, "run-stop");
  assert.equal(page.posted.at(-1).action, "cancel");
  held.resolve({ error: { kind: "canceled", detail: "stopped" } });
  await settle();
  assert.equal(byId(page, "run-stop").disabled, true);
  assert.equal(byId(page, "run-fill").disabled, false);
});

test("runSummary reads a reply missing its fields", () => {
  assert.equal(
    runSummary("gaps", { action: "gaps", exit: 0 }, 2),
    "Gaps on round 2: 0 groups listed.",
  );
  assert.equal(
    runSummary("gaps", { action: "gaps", exit: 0, result: { gaps: [{}] } }, 2),
    "Gaps on round 2: 1 group listed.",
  );
  assert.equal(
    runSummary("shade", { action: "shade", exit: 0, result: { svg: null } }, 2),
    "Shade on round 2: a word list draws no picture.",
  );
});

test("a run with no project open starts nothing; a bare refusal still reads", async () => {
  const win = loadPage();
  const posted = fakeShell(win, answers());
  const app = startApp(win.document, win, { timers: fakeTimers(), clock });
  await app.runs.run("fill");
  assert.deepEqual(posted, []);
  const page = await opened({
    fill: () => ({ action: "fill", exit: 2, result: {} }),
  });
  await click(page, "run-fill");
  assert.equal(status(page), "Fill refused.");
});

test("Stop while the fill waits behind a save withdraws it", async () => {
  const save = deferred();
  const page = await opened({ "save-session": () => save.promise });
  page.app.commit({});
  page.timers.run();
  await settle();
  await click(page, "run-fill");
  await click(page, "run-stop");
  assert.equal(status(page), "Stopped.");
  assert.equal(byId(page, "run-fill").disabled, false);
  assert.equal(byId(page, "run-stop").disabled, true);
  save.resolve(envelope("save-session", { mask_errors: [] }));
  await settle();
  const posted = page.posted.map((message) => message.action);
  assert.equal(posted.includes("fill"), false);
  assert.equal(posted.includes("cancel"), false);
  assert.equal(posted.filter((action) => action === "open-project").length, 1);
});

test("a save the backend refuses says so in the status line", async () => {
  const page = await opened({
    "save-session": () =>
      envelope(
        "save-session",
        {},
        2,
        "session fill.time_budget must be a number\n",
      ),
  });
  page.app.commit({});
  page.timers.run();
  await settle();
  assert.equal(
    status(page),
    "The session was not saved: session fill.time_budget must be a number",
  );
});

test("deleteRound surfaces reply.warnings and tolerates omitted warnings", async () => {
  const warned = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, current_round: 1 },
        rounds: [1, 2],
      }),
    "delete-round": () => ({
      ...envelope("delete-round", { rounds: [2], current_round: 2 }),
      warnings: ["session.json had a warning"],
    }),
  });
  await click(warned, "round-delete");
  await click(warned, "confirm-accept");
  assert.equal(status(warned), "Deleted round 1. session.json had a warning");

  const bare = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, current_round: 1 },
        rounds: [1, 2],
      }),
    "delete-round": () => ({
      schema: 1,
      action: "delete-round",
      exit: 0,
      report: "",
      result: { rounds: [2], current_round: 2 },
    }),
  });
  await click(bare, "round-delete");
  await click(bare, "confirm-accept");
  assert.equal(status(bare), "Deleted round 1.");
});

test("commandText refuses gaps, shade, preview, and fill-again when no round exists yet", async () => {
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, current_round: 0 },
        rounds: [],
      }),
  });
  const before = page.posted.length;
  for (const mode of ["gaps", "shade", "preview", "fill-again"]) {
    byId(page, "command-mode").value = mode;
    await click(page, "copy-command");
    assert.equal(status(page), "Fill or pick a round first.", mode);
  }
  assert.deepEqual(actionsAfter(page, before), []);
});
