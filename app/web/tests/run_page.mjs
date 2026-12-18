// Shared steps for the controller's run suites: the sample project opened
// against a fake shell answering from the reply fixtures. Named without
// `.test.mjs`, so `node --test` does not collect it.
import { readFileSync } from "node:fs";

import { startApp } from "../js/app.js";
import {
  fakeShell,
  fakeTimers,
  loadPage,
  mouse,
  settle,
} from "./dom_helpers.mjs";

export const read = (path) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
export const SAMPLE = read("../../samples/session.json");
export const fixture = (name) => read(`../../samples/replies/${name}`).reply;
export const FOLDER = "/work/Sample";

export const envelope = (action, result, exit = 0, report = "") => ({
  schema: 1,
  action,
  exit,
  report,
  warnings: [],
  result,
});

/** A fill reply that made round `round`, from a reply fixture. */
export function filled(round, name = "fill-exit0.json") {
  const reply = fixture(name);
  return { ...reply, result: { ...reply.result, round } };
}

export function answers(overrides) {
  return {
    "choose-folder": () => ({ path: FOLDER }),
    "choose-file": () => ({ path: `${FOLDER}/lists/words.txt` }),
    "open-project": () =>
      envelope("open-project", {
        session: SAMPLE,
        rounds: [1, 2],
        adopted: false,
      }),
    "bank-answers": () =>
      envelope("bank-answers", { answers: [], themes: {}, bank_errors: [] }),
    "save-session": () => envelope("save-session", { mask_errors: [] }),
    "open-recent": () => ({}),
    cancel: () => ({}),
    "save-file": () => ({ path: "/work/out/heart.svg" }),
    "command-line": () =>
      envelope("command-line", {
        argv: ["fill"],
        text: "python3 decorative_crossword.py fill --seed 1",
      }),
    fill: () => filled(3),
    gaps: () => fixture("gaps.json"),
    shade: () => fixture("shade-word.json"),
    preview: () => envelope("preview", { svg: "<svg/>" }),
    ...overrides,
  };
}

export const clock = {
  now: () => 0,
  setInterval: () => 1,
  clearInterval: () => {},
};

/** The sample project, opened. */
export async function opened(overrides = {}, extra = {}) {
  const win = loadPage();
  const posted = fakeShell(win, answers(overrides));
  const timers = fakeTimers();
  const app = startApp(win.document, win, { timers, clock, ...extra });
  mouse(win, win.document.getElementById("project-open"), "click");
  await settle();
  const doc = win.document;
  return { win, doc, posted, timers, app };
}

export const byId = (page, id) => page.doc.getElementById(id);
export const status = (page) => byId(page, "status").textContent;
export const click = async (page, id) => {
  mouse(page.win, byId(page, id), "click");
  await settle();
};
export const last = (page, action) =>
  page.posted.filter((message) => message.action === action).at(-1);
export const actionsAfter = (page, start) =>
  page.posted.slice(start).map((message) => message.action);
