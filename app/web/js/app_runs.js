// app_runs.js: the controller's half for runs: the Settings panel, the run
// toolbar, the rounds bar, and the Results panel, wired to the project.
//
// `app.js` owns the project (its folder, session, and rounds in `state`) and
// the bridge; this module reads that state, changes it only through the
// controller's `commit` (the session) and `state.rounds` (the round list),
// and reports in the status line through `say`. Replies are kept only while
// the opening of the project they were made for is still current
// (`epoch()`), the guard every reply in the controller passes.
//
// A fill that ended stopped or timed out lists the rounds again, because
// the kill may land just after the backend published the round, so the page
// cannot know from the failure alone whether one was made.

import { NOT_STARTED } from "./bridge.js";
import { folderName, projectRelative } from "./paths.js";
import { addRound, roundFolder, roundNumbers } from "./rounds.js";
import { mountResults } from "./ui_results.js";
import { mountRounds } from "./ui_rounds.js";
import { mountRuns, refusalOption } from "./ui_run.js";
import { mountSettings } from "./ui_settings.js";

/** Each run's backend action, and the session section its settings live in. */
const RUNS = Object.freeze({
  fill: { action: "fill", section: "fill", name: "Fill" },
  "fill-again": { action: "fill", section: "fill", name: "Fill" },
  gaps: { action: "gaps", section: "gaps", name: "Gaps" },
  shade: { action: "shade", section: "shade", name: "Shade" },
  preview: { action: "preview", section: "preview", name: "Preview" },
});

/** The files a setting's chooser offers: word, phrase, and term lists. */
const LIST_EXTENSIONS = Object.freeze(["json", "txt"]);

/** The SVG a round keeps, the one Export copies. */
const ROUND_PICTURE = "preview.svg";

/**
 * @typedef {import("./app.js").Session} Session
 * @typedef {{folder: string | null, session: Session | null,
 *   rounds: number[]}} ProjectState
 * @typedef {{state: ProjectState,
 *   call: (action: string, request: object) => Promise<any>,
 *   ask: (action: string, request: object) => Promise<any>,
 *   commit: (changes: Partial<Session>) => void,
 *   say: (text: string) => void, epoch: () => number,
 *   mask: {setErrors: (problems: Array<{line: number | null, reason: string}>) => void},
 *   pinMessage: HTMLElement,
 *   clock?: import("./ui_run.js").Clock,
 *   clipboard: import("./ui_results.js").ClipboardEnv}} RunContext
 */

/**
 * The status line after a run that answered (exit 0 or 1).
 * @param {string} kind
 * @param {any} reply
 * @param {number} round
 */
export function runSummary(kind, reply, round) {
  const result = reply.result ?? {};
  if (RUNS[kind].action === "fill") {
    return reply.exit === 0
      ? `Round ${round} saved.`
      : `Round ${round} saved, not conforming: the report lists what missed.`;
  }
  if (kind === "gaps") {
    const count = (result.gaps ?? []).length;
    return `Gaps on round ${round}: ${count} group${count === 1 ? "" : "s"} listed.`;
  }
  if (kind === "shade") {
    return result.svg === null
      ? `Shade on round ${round}: a word list draws no picture.`
      : `Shade on round ${round}.`;
  }
  return `Showing round ${round}.`;
}

/**
 * The run panels' elements, looked up once by id.
 * @param {Document} doc
 */
function findRunElements(doc) {
  const byId = (id) => /** @type {any} */ (doc.getElementById(id));
  return {
    settings: byId("settings-body"),
    run: {
      fill: byId("run-fill"),
      fillAgain: byId("run-fill-again"),
      gaps: byId("run-gaps"),
      shade: byId("run-shade"),
      stop: byId("run-stop"),
      elapsed: byId("run-elapsed"),
    },
    rounds: {
      back: byId("round-back"),
      forward: byId("round-forward"),
      label: byId("round-label"),
      show: byId("round-show"),
      exportSvg: byId("round-export"),
    },
    results: {
      picture: byId("result-picture"),
      note: byId("result-note"),
      overlay: byId("overlay-grid"),
      report: byId("result-report"),
      warnings: byId("result-warnings"),
      copy: byId("copy-command"),
      command: byId("command-text"),
      section: byId("results"),
    },
  };
}

/**
 * Mount the run panels against the controller's context.
 * @param {Document} doc
 * @param {RunContext} ctx
 */
export function mountRunPanels(doc, ctx) {
  const els = findRunElements(doc);
  const { state, say } = ctx;
  const session = () => /** @type {Session} */ (state.session);

  /** The session's current round, or 0 when it is not one of the project's. */
  function currentRound() {
    const round = state.session?.current_round;
    return typeof round === "number" && state.rounds.includes(round)
      ? round
      : 0;
  }

  function refresh() {
    rounds.show(state.rounds, currentRound());
    runs.setReady({
      project: state.folder !== null,
      round: currentRound() > 0,
    });
  }

  /** @param {number} round */
  const contextFor = (round) => ({
    pins: session().pins,
    mask: session().mask,
    round,
  });

  async function chooseListFile() {
    const epoch = ctx.epoch();
    const chosen = await ctx.ask("choose-file", {
      extensions: LIST_EXTENSIONS,
    });
    if (
      chosen === null ||
      chosen.path === null ||
      state.folder === null ||
      epoch !== ctx.epoch()
    ) {
      return null;
    }
    return projectRelative(state.folder, chosen.path);
  }

  /** Show a refusal beside what it names, else in the status line. */
  function markRefusal(kind, report) {
    const { section, name } = RUNS[kind];
    const text = report.trim();
    const option = refusalOption(text);
    if (section === "fill" && option === "--feature") {
      ctx.pinMessage.textContent = text;
      say(`${name} refused: see the pins.`);
    } else if (option === "--mask") {
      ctx.mask.setErrors([{ line: null, reason: text }]);
      say(`${name} refused: see the mask.`);
    } else if (settings.markRefusal(section, option, text)) {
      say(`${name} refused: see the marked setting.`);
    } else {
      say(
        text ? `${name} refused: ${text.split("\n")[0]}` : `${name} refused.`,
      );
    }
  }

  /** @param {string} kind @param {any} reply */
  function onReply(kind, reply) {
    if (reply.exit === 2) {
      results.showReply(reply, contextFor(currentRound()));
      markRefusal(kind, reply.report ?? "");
      return;
    }
    let round = currentRound();
    if (RUNS[kind].action === "fill") {
      round = reply.result.round;
      state.rounds = addRound(state.rounds, round);
      ctx.commit({ current_round: round });
    }
    results.showReply(reply, contextFor(round));
    refresh();
    say(runSummary(kind, reply, round));
  }

  async function relistRounds() {
    const epoch = ctx.epoch();
    const reply = await ctx.ask("open-project", { folder: state.folder });
    if (reply !== null && reply.exit === 0 && epoch === ctx.epoch()) {
      state.rounds = roundNumbers(reply.result.rounds);
      refresh();
    }
  }

  /** @param {string} kind @param {import("./bridge.js").BridgeError} failure */
  function onFailure(kind, failure) {
    const { action } = RUNS[kind];
    const ended = failure.kind === "canceled" || failure.kind === "timeout";
    if (failure.kind === "canceled") {
      say("Stopped.");
    } else if (failure.kind === "timeout") {
      say(`${action} ${failure.detail}.`);
    } else {
      say(`${action} failed (${failure.kind}): ${failure.detail}`);
    }
    // A withdrawn fill never reached the shell, so it published nothing.
    if (ended && action === "fill" && failure.detail !== NOT_STARTED) {
      relistRounds();
    }
  }

  /** @param {number} round */
  function pickRound(round) {
    ctx.commit({ current_round: round });
    refresh();
    runs.run("preview");
  }

  async function exportSvg() {
    const round = currentRound();
    if (state.folder === null || round === 0) {
      say("Fill or pick a round before exporting.");
      return;
    }
    const reply = await ctx.ask("save-file", {
      source: `${state.folder}/${roundFolder(round)}/${ROUND_PICTURE}`,
      suggested_name: `${folderName(state.folder)} round ${round}.svg`,
    });
    if (reply !== null && reply.path !== null) {
      say(`Saved a copy as ${folderName(reply.path)}.`);
    }
  }

  async function commandText() {
    const epoch = ctx.epoch();
    const reply = await ctx.ask("command-line", {
      folder: state.folder,
      session: state.session,
    });
    // A line for a project no longer open is neither shown nor copied.
    if (reply === null || epoch !== ctx.epoch()) {
      return null;
    }
    if (reply.exit !== 0) {
      say(reply.report.trim());
      return null;
    }
    return reply.result.text;
  }

  const settings = mountSettings(doc, els.settings, {
    onChange: (section, values) => ctx.commit({ [section]: values }),
    chooseFile: chooseListFile,
  });
  const results = mountResults(doc, els.results, {
    commandText,
    copied: (ok, text) => {
      if (ok) {
        say("Copied the command line.");
      } else if (text !== null) {
        say("Could not copy: select the line below and copy it.");
      }
    },
    clipboard: ctx.clipboard,
  });
  const rounds = mountRounds(doc, els.rounds, {
    onPick: pickRound,
    onShow: () => runs.run("preview"),
    onExport: exportSvg,
  });
  const runs = mountRuns(doc, els.run, {
    call: ctx.call,
    ask: ctx.ask,
    context: () =>
      state.folder === null
        ? null
        : {
            folder: state.folder,
            session: session(),
            round: currentRound(),
            epoch: ctx.epoch(),
          },
    isCurrent: (epoch) => epoch === ctx.epoch(),
    check: (kind) => {
      const passes = settings.check(RUNS[kind].section);
      if (!passes) {
        say("Fix the marked settings first.");
      }
      return passes;
    },
    onReply,
    onFailure,
    onBusy: (busy) => {
      rounds.setBusy(busy);
      results.setBusy(busy);
    },
    clock: ctx.clock,
  });
  refresh();

  return {
    /** Show the project now in `state`, its results empty. */
    showProject() {
      settings.show(state.session);
      results.clear();
      refresh();
    },
    exportSvg,
    runs,
  };
}
