// The run toolbar and its runner: requests, busy state, elapsed time, Stop.
import assert from "node:assert/strict";
import test from "node:test";

import { BridgeError, NOT_STARTED } from "../js/bridge.js";
import {
  RUN_KINDS,
  formatElapsed,
  mountRuns,
  refusalOption,
  runRequest,
} from "../js/ui_run.js";
import { deferred, loadPage, mouse, settle } from "./dom_helpers.mjs";

const FOLDER = "/work/Sample";
const SESSION = { schema: 1, current_round: 2 };

/** A fake clock: `tick(ms)` advances it and fires the interval. */
function fakeClock() {
  let now = 1000;
  let ticker = null;
  return {
    now: () => now,
    setInterval(fn) {
      ticker = fn;
      return 7;
    },
    clearInterval(handle) {
      assert.equal(handle, 7);
      ticker = null;
    },
    tick(ms) {
      now += ms;
      ticker?.();
    },
    get live() {
      return ticker !== null;
    },
  };
}

/** A mounted toolbar whose `call` answers from `answer(action, request)`. */
function toolbar(answer, overrides = {}) {
  const win = loadPage();
  const doc = win.document;
  const byId = (id) => doc.getElementById(id);
  const els = {
    fill: byId("run-fill"),
    fillAgain: byId("run-fill-again"),
    gaps: byId("run-gaps"),
    shade: byId("run-shade"),
    stop: byId("run-stop"),
    elapsed: byId("run-elapsed"),
  };
  const log = [];
  const clock = fakeClock();
  let epoch = 1;
  const deps = {
    // As the controller's queue: a withdrawn run is never made, and a run
    // is marked started as it is posted. `overrides.queuedBehind` holds the
    // run back in the queue until that promise settles.
    call: async (action, request, options = {}) => {
      await overrides.queuedBehind;
      if (options.signal?.aborted) {
        throw new BridgeError("canceled", NOT_STARTED);
      }
      options.onPost?.();
      log.push(["call", action, request]);
      return answer(action, request);
    },
    ask: async (action, request) => {
      log.push(["ask", action, request]);
      return overrides.cancelReply === undefined ? {} : overrides.cancelReply;
    },
    context: () =>
      overrides.noProject
        ? null
        : { folder: FOLDER, session: SESSION, round: 2, epoch },
    isCurrent: (made) => made === epoch,
    check: (kind) => {
      log.push(["check", kind]);
      return overrides.checkFails !== kind;
    },
    onReply: (kind, reply) => log.push(["reply", kind, reply]),
    onFailure: (kind, failure) => log.push(["failure", kind, failure.kind]),
    onBusy: (busy) => log.push(["busy", busy]),
    clock,
  };
  const runs = mountRuns(doc, els, deps);
  runs.setReady({ project: true, round: true });
  return {
    win,
    doc,
    els,
    runs,
    log,
    clock,
    nextEpoch: () => (epoch += 1),
  };
}

const disabled = (els) =>
  Object.fromEntries(
    ["fill", "fillAgain", "gaps", "shade", "stop"].map((name) => [
      name,
      els[name].disabled,
    ]),
  );

test("RUN_KINDS are the toolbar's runs plus preview", () => {
  assert.deepEqual(RUN_KINDS, [
    "fill",
    "fill-again",
    "gaps",
    "shade",
    "preview",
  ]);
});

test("formatElapsed shows minutes and two-digit seconds", () => {
  assert.equal(formatElapsed(0), "0:00");
  assert.equal(formatElapsed(5_400), "0:05");
  assert.equal(formatElapsed(125_000), "2:05");
  assert.equal(formatElapsed(-3), "0:00");
});

test("runRequest builds each run's action and request", () => {
  assert.deepEqual(runRequest("fill", FOLDER, SESSION, 2), {
    action: "fill",
    request: { folder: FOLDER, session: SESSION },
  });
  assert.deepEqual(runRequest("fill-again", FOLDER, SESSION, 2), {
    action: "fill",
    request: { folder: FOLDER, session: SESSION, source_round: 2 },
  });
  for (const kind of ["gaps", "shade", "preview"]) {
    assert.deepEqual(runRequest(kind, FOLDER, SESSION, 3), {
      action: kind,
      request: { folder: FOLDER, session: SESSION, round: 3 },
    });
  }
  assert.throws(() => runRequest("nope", FOLDER, SESSION, 1), /not a run/);
});

test("refusalOption finds the first option a refusal names", () => {
  assert.equal(
    refusalOption(
      "decorative_crossword: --feature X@0,0,across pins a letter, which --mask forbids",
    ),
    "--feature",
  );
  assert.equal(refusalOption("the folder already holds round 999"), null);
  assert.equal(refusalOption(""), null);
});

test("with no project every run button is off; a round enables the rest", () => {
  const page = toolbar(() => ({}));
  page.runs.setReady({ project: false, round: false });
  assert.deepEqual(disabled(page.els), {
    fill: true,
    fillAgain: true,
    gaps: true,
    shade: true,
    stop: true,
  });
  page.runs.setReady({ project: true, round: false });
  assert.deepEqual(disabled(page.els), {
    fill: false,
    fillAgain: true,
    gaps: true,
    shade: true,
    stop: true,
  });
  page.runs.setReady({ project: true, round: true });
  assert.equal(page.els.gaps.disabled, false);
});

test("a run disables the run buttons, shows elapsed time, and hands over its reply", async () => {
  const held = deferred();
  const page = toolbar(() => held.promise);
  mouse(page.win, page.els.fill, "click");
  await settle();
  assert.equal(page.runs.busy(), true);
  assert.deepEqual(disabled(page.els), {
    fill: true,
    fillAgain: true,
    gaps: true,
    shade: true,
    stop: false,
  });
  assert.equal(page.els.elapsed.textContent, "Running 0:00");
  page.clock.tick(3_200);
  assert.equal(page.els.elapsed.textContent, "Running 0:03");
  // A second click while busy starts nothing.
  page.runs.run("gaps");
  held.resolve({ action: "fill", exit: 0 });
  await settle();
  assert.equal(page.runs.busy(), false);
  assert.equal(page.clock.live, false);
  assert.equal(page.els.elapsed.textContent, "Took 0:03");
  assert.deepEqual(page.log, [
    ["check", "fill"],
    ["busy", true],
    ["call", "fill", { folder: FOLDER, session: SESSION }],
    ["reply", "fill", { action: "fill", exit: 0 }],
    ["busy", false],
  ]);
  assert.equal(page.els.stop.disabled, true);
  assert.equal(page.els.fill.disabled, false);
});

test("each button runs its own kind", async () => {
  const page = toolbar((action) => ({ action }));
  for (const [name, kind] of [
    ["fillAgain", "fill-again"],
    ["gaps", "gaps"],
    ["shade", "shade"],
  ]) {
    mouse(page.win, page.els[name], "click");
    await settle();
    assert.equal(page.log.at(-2)[1], kind);
  }
  const again = page.log.find((entry) => entry[0] === "call");
  assert.equal(again[2].source_round, 2);
});

test("Stop asks the shell to cancel and the failed run ends idle", async () => {
  const held = deferred();
  const page = toolbar(() => held.promise);
  page.runs.run("fill");
  await settle();
  mouse(page.win, page.els.stop, "click");
  assert.equal(page.els.stop.disabled, true);
  assert.equal(page.els.elapsed.textContent, "Stopping 0:00");
  await settle();
  assert.deepEqual(page.log.at(-1), ["ask", "cancel", {}]);
  held.resolve(Promise.reject(new BridgeError("canceled", "stopped")));
  await settle();
  assert.deepEqual(page.log.slice(-2), [
    ["failure", "fill", "canceled"],
    ["busy", false],
  ]);
  assert.equal(page.runs.busy(), false);
  assert.equal(page.els.fill.disabled, false);
});

test("a cancel the shell refuses leaves Stop pressable", async () => {
  const held = deferred();
  const page = toolbar(() => held.promise, { cancelReply: null });
  page.runs.run("fill");
  await settle();
  page.runs.stop();
  await settle();
  assert.equal(page.els.stop.disabled, false);
  assert.match(page.els.elapsed.textContent, /^Running /);
  held.resolve({});
  await settle();
  // With nothing running, Stop does nothing.
  page.runs.stop();
  await settle();
  assert.equal(page.log.filter((entry) => entry[1] === "cancel").length, 1);
});

test("a run whose project changed drops its reply or failure", async () => {
  const held = deferred();
  const page = toolbar(() => held.promise);
  page.runs.run("gaps");
  await settle();
  page.nextEpoch();
  held.resolve({ action: "gaps" });
  await settle();
  const failed = deferred();
  const second = toolbar(() => failed.promise);
  second.runs.run("gaps");
  await settle();
  second.nextEpoch();
  failed.resolve(Promise.reject(new BridgeError("timeout", "300 s")));
  await settle();
  for (const { log } of [page, second]) {
    assert.equal(
      log.some((entry) => entry[0] === "reply" || entry[0] === "failure"),
      false,
    );
    assert.deepEqual(log.at(-1), ["busy", false]);
  }
});

test("a run with no project, or one its settings stop, never starts", async () => {
  const none = toolbar(() => ({}), { noProject: true });
  none.runs.run("fill");
  const checked = toolbar(() => ({}), { checkFails: "shade" });
  checked.runs.run("shade");
  await settle();
  assert.deepEqual(none.log, []);
  assert.deepEqual(checked.log, [["check", "shade"]]);
  assert.equal(checked.runs.busy(), false);
});

test("a programming error in a run is not swallowed, and the bar goes idle", async () => {
  const page = toolbar(() => {
    throw new TypeError("broken");
  });
  await assert.rejects(page.runs.run("fill"), TypeError);
  assert.equal(page.runs.busy(), false);
});

test("by default the elapsed clock is the window's own", async () => {
  const win = loadPage();
  const doc = win.document;
  const byId = (id) => doc.getElementById(id);
  const held = deferred();
  const runs = mountRuns(
    doc,
    {
      fill: byId("run-fill"),
      fillAgain: byId("run-fill-again"),
      gaps: byId("run-gaps"),
      shade: byId("run-shade"),
      stop: byId("run-stop"),
      elapsed: byId("run-elapsed"),
    },
    {
      call: () => held.promise,
      ask: async () => ({}),
      context: () => ({ folder: FOLDER, session: SESSION, round: 0, epoch: 0 }),
      isCurrent: () => true,
      check: () => true,
      onReply: () => {},
      onFailure: () => {},
      onBusy: () => {},
    },
  );
  const done = runs.run("fill");
  assert.match(byId("run-elapsed").textContent, /^Running 0:00$/);
  held.resolve({});
  await done;
  assert.match(byId("run-elapsed").textContent, /^Took 0:0\d$/);
});

test("Stop before the run is posted withdraws it: no cancel, idle at once", async () => {
  const queue = deferred();
  const page = toolbar(() => ({ action: "fill" }), {
    queuedBehind: queue.promise,
  });
  const done = page.runs.run("fill");
  await settle();
  assert.equal(page.runs.busy(), true);
  mouse(page.win, page.els.stop, "click");
  await settle();
  assert.equal(page.runs.busy(), false);
  assert.equal(page.els.fill.disabled, false);
  assert.equal(page.els.stop.disabled, true);
  assert.deepEqual(page.log.slice(-2), [
    ["failure", "fill", "canceled"],
    ["busy", false],
  ]);
  // A new run may start while the withdrawn one still waits in the queue.
  queue.resolve();
  await done;
  await settle();
  assert.equal(
    page.log.some((entry) => entry[0] === "call" || entry[1] === "cancel"),
    false,
  );
  assert.equal(page.log.filter((entry) => entry[0] === "busy").length, 2);
});

test("a withdrawn run's project changed: the stop says nothing", async () => {
  const queue = deferred();
  const page = toolbar(() => ({}), { queuedBehind: queue.promise });
  page.runs.run("gaps");
  await settle();
  page.nextEpoch();
  page.runs.stop();
  queue.resolve();
  await settle();
  assert.equal(
    page.log.some((entry) => entry[0] === "failure"),
    false,
  );
  assert.equal(page.runs.busy(), false);
});

test("a run started after a withdrawn one keeps its own busy state", async () => {
  const queue = deferred();
  const held = deferred();
  let calls = 0;
  const page = toolbar(
    () => {
      calls += 1;
      return held.promise;
    },
    { queuedBehind: queue.promise },
  );
  const first = page.runs.run("fill");
  await settle();
  page.runs.stop();
  const second = page.runs.run("gaps");
  queue.resolve();
  await first;
  await settle();
  // The withdrawn fill's turn ended; the gaps run is still live.
  assert.equal(page.runs.busy(), true);
  assert.equal(calls, 1);
  held.resolve({ action: "gaps" });
  await second;
  assert.equal(page.runs.busy(), false);
});
