// ui_run.js: the run toolbar (Fill, Fill again, Gaps, Shade, Stop) and the
// one run it lets live at a time.
//
// A run asks the controller for the open project (`context`), lets it check
// the run's settings (`check`), then makes one backend call and hands the
// reply, or the bridge failure, back (`onReply`, `onFailure`). While it is
// live the other run buttons are off and the elapsed time counts up, because
// the CLI reports no progress. Stop posts the shell's
// `cancel`, which skips the backend queue (`NATIVE_ACTIONS`), so it reaches
// the shell while the run holds the queue; the shell then answers the run
// `canceled`, and the run ends as any run ends, when its answer arrives. A
// run still waiting in the queue behind another action is withdrawn instead,
// so one press of Stop is enough: the shell never sees it, so nothing is
// posted to stop it.
//
// A run made for one opening of a project hands nothing back once another is
// open (`isCurrent`), the same guard the controller's own replies pass.

import { BridgeError, NOT_STARTED } from "./bridge.js";

/** Every run: the toolbar's four, and preview, which the rounds bar starts. */
export const RUN_KINDS = Object.freeze([
  "fill",
  "fill-again",
  "gaps",
  "shade",
  "preview",
]);

/** How often the elapsed time is redrawn, in milliseconds. */
const TICK_MS = 1000;

const SECONDS_PER_MINUTE = 60;

/**
 * @typedef {{now: () => number, setInterval: (fn: () => void, ms: number) => any,
 *   clearInterval: (handle: any) => void}} Clock
 * @typedef {{folder: string, session: object, round: number, epoch: number,
 *   sourcePath?: string | null}} RunContext
 * @typedef {{fill: HTMLButtonElement, fillAgain: HTMLButtonElement,
 *   gaps: HTMLButtonElement, shade: HTMLButtonElement, stop: HTMLButtonElement,
 *   elapsed: HTMLElement}} RunElements
 * @typedef {{call: (action: string, request: object,
 *   options: import("./serial.js").QueueOptions) => Promise<any>,
 *   ask: (action: string, request: object) => Promise<any>,
 *   context: () => RunContext | null, isCurrent: (epoch: number) => boolean,
 *   check: (kind: string) => boolean,
 *   onReply: (kind: string, reply: any, round: number) => void,
 *   onFailure: (kind: string, failure: BridgeError) => void,
 *   onBusy: (busy: boolean) => void, clock?: Clock}} RunDeps
 */

/**
 * `ms` as minutes and two-digit seconds ("2:05").
 * @param {number} ms
 */
export function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / TICK_MS));
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  const rest = String(seconds % SECONDS_PER_MINUTE).padStart(2, "0");
  return `${minutes}:${rest}`;
}

/**
 * The backend action and request for one run on the current round `round`.
 * @param {string} kind one of RUN_KINDS
 * @param {string} folder
 * @param {object} session
 * @param {number} round
 * @param {string | null} [sourcePath]
 */
export function runRequest(kind, folder, session, round, sourcePath = null) {
  if (kind === "fill") {
    return {
      action: "fill",
      request:
        sourcePath !== null
          ? { folder, session, source_path: sourcePath }
          : { folder, session },
    };
  }
  if (kind === "fill-again") {
    return {
      action: "fill",
      request: { folder, session, source_round: round },
    };
  }
  if (!RUN_KINDS.includes(kind)) {
    throw new RangeError(`${kind} is not a run`);
  }
  return { action: kind, request: { folder, session, round } };
}

/**
 * The most actionable CLI option a refusal names ("--feature", "--mask", or a
 * setting flag), skipping "--source" when another target is also named and
 * recognizing known flag-less refusals.
 * @param {string} report
 */
export function refusalOption(report) {
  const matches = [...report.matchAll(/(?:^|\s)(--[a-z][a-z-]*)/g)].map(
    (match) => match[1],
  );
  const nonSource = matches.find((flag) => flag !== "--source");
  if (nonSource !== undefined) {
    return nonSource;
  }
  if (/\bfeatured answer\b/i.test(report)) {
    return "--feature";
  }
  if (/\bpreferred answer\b/i.test(report)) {
    return "--prefer";
  }
  if (/^mask file\b/i.test(report.trim())) {
    return "--mask";
  }
  return matches[0] ?? null;
}

/**
 * The window's own clock.
 * @param {Window} win
 * @returns {Clock}
 */
function windowClock(win) {
  return {
    now: () => win.performance.now(),
    setInterval: (fn, ms) => win.setInterval(fn, ms),
    clearInterval: (handle) => win.clearInterval(handle),
  };
}

/**
 * Wire the run toolbar into `els`.
 * @param {Document} doc
 * @param {RunElements} els
 * @param {RunDeps} deps
 */
export function mountRuns(doc, els, deps) {
  const clock =
    deps.clock ?? windowClock(/** @type {Window} */ (doc.defaultView));
  let ready = { project: false, round: false };
  let live = false;
  let startedAt = 0;
  /** @type {any} */
  let ticker = null;
  let word = "Running";

  function render() {
    els.fill.disabled = live || !ready.project;
    for (const button of [els.fillAgain, els.gaps, els.shade]) {
      button.disabled = live || !ready.round;
    }
    if (!live) {
      els.stop.disabled = true;
    }
  }

  function showElapsed() {
    els.elapsed.textContent = `${word} ${formatElapsed(clock.now() - startedAt)}`;
  }

  /** @param {boolean} on */
  function setLive(on) {
    live = on;
    if (on) {
      startedAt = clock.now();
      word = "Running";
      els.stop.disabled = false;
      ticker = clock.setInterval(showElapsed, TICK_MS);
      showElapsed();
    } else {
      clock.clearInterval(ticker);
      word = "Took";
      showElapsed();
    }
    render();
    deps.onBusy(on);
  }

  /**
   * The live run, if any: its kind, the epoch it was made for, whether the
   * shell has it yet, and the signal that withdraws it while it waits.
   * @type {{kind: string, epoch: number, started: boolean,
   *   signal: {aborted: boolean}} | null}
   */
  let current = null;

  /** End `run` as the live run; nothing when another run has taken over. */
  function settle(run) {
    if (current === run) {
      current = null;
      setLive(false);
    }
  }

  /**
   * Make one run, unless one is live, no project is open, or its settings
   * have a problem.
   * @param {string} kind one of RUN_KINDS
   */
  async function run(kind) {
    const context = deps.context();
    if (live || context === null || !deps.check(kind)) {
      return;
    }
    const { action, request } = runRequest(
      kind,
      context.folder,
      context.session,
      context.round,
      context.sourcePath ?? null,
    );
    const made = {
      kind,
      epoch: context.epoch,
      started: false,
      signal: { aborted: false },
    };
    current = made;
    setLive(true);
    try {
      const reply = await deps.call(action, request, {
        signal: made.signal,
        onPost: () => {
          made.started = true;
        },
      });
      if (current === made && deps.isCurrent(made.epoch)) {
        deps.onReply(kind, reply, context.round);
      }
    } catch (error) {
      if (!(error instanceof BridgeError)) {
        throw error;
      }
      if (current === made && deps.isCurrent(made.epoch)) {
        deps.onFailure(kind, error);
      }
    } finally {
      settle(made);
    }
  }

  /**
   * Stop the live run with one press. A run still waiting in
   * the queue is withdrawn here and never posted, so the page is idle at
   * once; a posted one is stopped by the shell, whose `canceled` answer ends
   * it. A cancel the shell refuses leaves Stop pressable again.
   */
  async function stop() {
    const made = current;
    if (made === null) {
      return;
    }
    if (!made.started) {
      made.signal.aborted = true;
      if (deps.isCurrent(made.epoch)) {
        deps.onFailure(made.kind, new BridgeError("canceled", NOT_STARTED));
      }
      settle(made);
      return;
    }
    els.stop.disabled = true;
    word = "Stopping";
    showElapsed();
    const answer = await deps.ask("cancel", {});
    if (answer === null && current === made) {
      els.stop.disabled = false;
      word = "Running";
      showElapsed();
    }
  }

  els.fill.addEventListener("click", () => run("fill"));
  els.fillAgain.addEventListener("click", () => run("fill-again"));
  els.gaps.addEventListener("click", () => run("gaps"));
  els.shade.addEventListener("click", () => run("shade"));
  els.stop.addEventListener("click", () => stop());
  render();

  return {
    run,
    stop,
    /** Whether a run is live. */
    busy: () => live,
    /**
     * Say what the open project allows: any run, or the runs on a round.
     * @param {{project: boolean, round: boolean}} next
     */
    setReady(next) {
      ready = { ...next };
      render();
    },
  };
}
