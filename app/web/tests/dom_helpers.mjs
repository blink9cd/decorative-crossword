// Shared scaffolding for the DOM suites: the real index.html in jsdom, event
// helpers, fake timers, and a fake shell. Named without `.test.mjs`, so
// `node --test` does not collect it as a suite.
import { readFileSync } from "node:fs";

import { JSDOM } from "jsdom";

const indexHtml = readFileSync(
  new URL("../index.html", import.meta.url),
  "utf8",
);

/** The shipped index.html, parsed (its module script is not run). */
export function loadPage() {
  return new JSDOM(indexHtml).window;
}

/** Dispatch a bubbling mouse-shaped event of `type` (pointer events included). */
export function mouse(win, target, type, init = {}) {
  const event = new win.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

/** Dispatch a bubbling keydown of `key`. */
export function key(win, target, name, init = {}) {
  const event = new win.KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: name,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

/** Fake timers: `run()` fires every live timer. */
export function fakeTimers() {
  const live = new Map();
  let next = 0;
  return {
    setTimeout(fn) {
      next += 1;
      live.set(next, fn);
      return next;
    },
    clearTimeout(handle) {
      live.delete(handle);
    },
    run() {
      const due = [...live.values()];
      live.clear();
      due.forEach((fn) => fn());
    },
    live,
  };
}

/** The mask editor's elements in `doc`. */
export function maskElements(doc) {
  const byId = (id) => doc.getElementById(id);
  return {
    grid: byId("mask-grid"),
    rows: byId("mask-rows"),
    cols: byId("mask-cols"),
    undo: byId("mask-undo"),
    redo: byId("mask-redo"),
    hint: byId("mask-hint"),
    errors: byId("mask-errors"),
  };
}

/** The cell button at 0-based (row, col). */
export function cellAt(doc, row, col) {
  return doc.querySelector(`#mask-grid [data-row="${row}"][data-col="${col}"]`);
}

/** Every cell's label, row by row. */
export function labels(doc) {
  return [...doc.querySelectorAll("#mask-grid button")].map((cell) =>
    cell.getAttribute("aria-label"),
  );
}

/** Let every pending promise callback and microtask run. */
export function settle() {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * A fake Swift shell on `win`: every posted message is recorded in `posted`,
 * and answered from `answers[action](request)`, which returns the reply, or
 * `{error: {kind, detail}}` for a failure, or a promise of either, to hold the
 * reply back until the test settles it. An action with no answer stays
 * pending.
 */
export function fakeShell(win, answers) {
  const posted = [];
  win.webkit = {
    messageHandlers: {
      pageApp: {
        postMessage(message) {
          posted.push(message);
          const answer = answers[message.action];
          if (answer === undefined) {
            return;
          }
          // An answer may be a promise, so a test can hold a reply back.
          Promise.resolve(answer(message.request)).then((reply) =>
            win.pageApp.receive(
              reply.error
                ? { id: message.id, ok: false, error: reply.error }
                : { id: message.id, ok: true, reply },
            ),
          );
        },
      },
    },
  };
  return posted;
}

/** A promise with its resolve exposed, for holding a shell reply back. */
export function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}
