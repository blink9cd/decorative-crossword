// The small helpers: debounce, serial, and the project path names.
import assert from "node:assert/strict";
import test from "node:test";

import { debounce } from "../js/debounce.js";
import {
  canonicalBankPath,
  folderName,
  isInsideProject,
  normalizeRelPath,
  projectRelative,
} from "../js/paths.js";
import { BridgeError, NOT_STARTED } from "../js/bridge.js";
import { serial } from "../js/serial.js";

/** Fake timers: `run()` fires every live timer. */
function fakeTimers() {
  const live = new Map();
  let next = 0;
  return {
    setTimeout(fn, ms) {
      next += 1;
      live.set(next, { fn, ms });
      return next;
    },
    clearTimeout(handle) {
      live.delete(handle);
    },
    run() {
      const due = [...live.values()];
      live.clear();
      for (const timer of due) {
        timer.fn();
      }
    },
    live,
  };
}

test("a burst of schedules runs the action once, after the delay", () => {
  const timers = fakeTimers();
  let runs = 0;
  const saver = debounce(() => (runs += 1), 500, timers);
  saver.schedule();
  saver.schedule();
  saver.schedule();
  assert.equal(timers.live.size, 1);
  assert.equal([...timers.live.values()][0].ms, 500);
  assert.equal(saver.pending(), true);
  timers.run();
  assert.equal(runs, 1);
  assert.equal(saver.pending(), false);
});

test("flush runs a pending action now and nothing when none waits", () => {
  const timers = fakeTimers();
  let runs = 0;
  const saver = debounce(() => (runs += 1), 500, timers);
  saver.flush();
  assert.equal(runs, 0);
  saver.schedule();
  saver.flush();
  assert.equal(runs, 1);
  assert.equal(timers.live.size, 0);
});

test("cancel drops a pending action", () => {
  const timers = fakeTimers();
  let runs = 0;
  const saver = debounce(() => (runs += 1), 500, timers);
  saver.cancel();
  saver.schedule();
  saver.cancel();
  timers.run();
  assert.equal(runs, 0);
  assert.equal(saver.pending(), false);
});

test("serial calls start one at a time, in order, past a failure", async () => {
  const log = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const call = serial(async (name) => {
    log.push(`start ${name}`);
    if (name === "a") {
      await gate;
      throw new Error("a failed");
    }
    log.push(`end ${name}`);
    return name;
  });
  const first = call("a");
  const second = call("b");
  await Promise.resolve();
  assert.deepEqual(log, ["start a"]);
  release();
  await assert.rejects(first, /a failed/);
  assert.equal(await second, "b");
  assert.deepEqual(log, ["start a", "start b", "end b"]);
});

test("a path inside the folder is stored relative, one outside stays", () => {
  assert.equal(
    projectRelative("/p/My Crossword", "/p/My Crossword/banks/a.json"),
    "banks/a.json",
  );
  assert.equal(
    projectRelative("/p/My Crossword/", "/p/My Crossword/a.json"),
    "a.json",
  );
  assert.equal(
    projectRelative("/p/My Crossword", "/p/My Crosswords/a.json"),
    "/p/My Crosswords/a.json",
  );
});

test("folderName is the folder's last name", () => {
  assert.equal(folderName("/p/My Crossword"), "My Crossword");
  assert.equal(folderName("/p/My Crossword/"), "My Crossword");
  assert.equal(folderName("/"), "/");
});

test("isInsideProject accepts files inside the project folder and rejects external ones", () => {
  assert.equal(isInsideProject("/p/proj", "bank.json"), true);
  assert.equal(isInsideProject("/p/proj", "banks/./a.json"), true);
  assert.equal(isInsideProject("/p/proj", "sub/../bank.json"), true);
  assert.equal(isInsideProject("/p/proj", "/p/proj/bank.json"), true);
  assert.equal(isInsideProject("/p/proj", "../shared.json"), false);
  assert.equal(isInsideProject("/p/proj", "sub/../../shared.json"), false);
  assert.equal(isInsideProject("/p/proj", "/other/bank.json"), false);
  assert.equal(isInsideProject("/p/proj", "/p/proj2/bank.json"), false);
  assert.equal(isInsideProject("/p/proj", ""), false);
  assert.equal(isInsideProject("/p/proj", "."), false);
});

test("normalizeRelPath collapses dot segments and duplicate slashes", () => {
  assert.equal(normalizeRelPath("local.json"), "local.json");
  assert.equal(normalizeRelPath("./local.json"), "local.json");
  assert.equal(normalizeRelPath("././local.json"), "local.json");
  assert.equal(normalizeRelPath("sub/../local.json"), "local.json");
  assert.equal(normalizeRelPath("a//b/./c/../d.json"), "a/b/d.json");
  assert.equal(normalizeRelPath("../shared.json"), "../shared.json");
  assert.equal(normalizeRelPath("../../shared.json"), "../../shared.json");
  assert.equal(normalizeRelPath("/a/b/../c.json"), "/a/c.json");
  assert.equal(normalizeRelPath("/../a.json"), "/a.json");
  assert.equal(normalizeRelPath("/"), "/");
  assert.equal(normalizeRelPath("."), "");
  assert.equal(normalizeRelPath(""), "");
});

test("a withdrawn call is never made; its turn rejects as canceled", async () => {
  const log = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const call = serial(async (name) => {
    log.push(name);
    if (name === "save") {
      await gate;
    }
    return name;
  });
  const save = call("save");
  const signal = { aborted: false };
  let posted = false;
  const fill = call.guarded({ signal, onPost: () => (posted = true) }, "fill");
  const after = call.guarded({ signal: { aborted: false } }, "gaps");
  signal.aborted = true;
  release();
  assert.equal(await save, "save");
  await assert.rejects(fill, (error) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.kind, "canceled");
    assert.equal(error.detail, NOT_STARTED);
    return true;
  });
  assert.equal(await after, "gaps");
  assert.equal(posted, false);
  assert.deepEqual(log, ["save", "gaps"]);
});

test("a guarded call marks itself started as it is made", async () => {
  const order = [];
  const call = serial(async (name) => order.push(`call ${name}`));
  await call.guarded({ onPost: () => order.push("posted") }, "fill");
  await call.guarded({}, "gaps");
  assert.deepEqual(order, ["posted", "call fill", "call gaps"]);
});

test("canonicalBankPath normalizes with and without a project folder", () => {
  assert.equal(canonicalBankPath(null, "./sub/../local.json"), "local.json");
  assert.equal(
    canonicalBankPath("/proj/", "/proj/sub/../local.json"),
    "local.json",
  );
});
