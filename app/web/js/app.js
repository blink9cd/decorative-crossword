// app.js: the page's controller, wiring the panels to the session and the bridge.
//
// The page runs in the app's WKWebView, whose Swift shell injects
// `window.webkit.messageHandlers.pageApp` and answers through
// `window.pageApp.receive(json)` (the `page_app_kit` bridge contract). Without that handler there
// is nobody to answer, so the page says so and stays inert: the dev mock
// (`dev/mock_bridge.js`) is never referenced from here; a staged copy of the
// page installs it ahead of this module instead (`dev/stage.mjs`).
//
// State is one project at a time: its folder, its session (the schema-1 object
// `session.json` holds), and its round numbers. Every edit replaces the session
// and schedules a save; a burst of edits ends in one `save-session` 500 ms
// after the last. Backend actions go through one
// serial queue, because the shell answers a second backend action `busy`; the
// shell's own actions (`NATIVE_ACTIONS`) skip it, so Stop's `cancel` reaches
// the shell during a run. The run panels (settings, runs, rounds, results)
// are `app_runs.js`'s, mounted here against the same state and bridge.
import { mountBankWorkflow } from "./app_banks.js";
import { mountRunPanels } from "./app_runs.js";
import { BridgeError, createBridge } from "./bridge.js";
import { debounce } from "./debounce.js";
import { folderName } from "./paths.js";
import { serial } from "./serial.js";
import { mountConfirmDialog } from "./ui_confirm.js";
import { mountMaskEditor } from "./ui_mask.js";
import { mountPins } from "./ui_pins.js";

/** How long the session waits after the last change before saving. */
export const AUTOSAVE_MS = 500;

/**
 * The shell's own native actions (`page_app_kit` bridge). They never start a backend
 * process, so they skip the backend queue: Stop's `cancel` above all must
 * reach the shell while a run is in flight, or a run could never be stopped.
 */
export const NATIVE_ACTIONS = Object.freeze([
  "choose-folder",
  "choose-file",
  "save-file",
  "reveal",
  "open-recent",
  "cancel",
]);

const NO_BRIDGE =
  "This page runs inside the Decorative Crossword app, which was not found.";

/**
 * @typedef {import("./debounce.js").Timers} Timers
 * @typedef {{schema: number, banks: string[], mask: string[],
 *   pins: import("./pins.js").Pin[], [key: string]: unknown}} Session
 * @typedef {{schema: number, action: string, exit: number, report: string,
 *   warnings: string[], result: Record<string, any>}} Reply
 */

/**
 * The window's own timers, bound so a debouncer can call them bare.
 * @param {Window} win
 * @returns {Timers}
 */
function windowTimers(win) {
  return {
    setTimeout: (fn, ms) => win.setTimeout(fn, ms),
    clearTimeout: (handle) => win.clearTimeout(handle),
  };
}

/**
 * The page's elements, looked up once by id.
 * @param {Document} doc
 */
function findElements(doc) {
  const byId = (id) => /** @type {any} */ (doc.getElementById(id));
  return {
    status: byId("status"),
    workspace: byId("workspace"),
    projectName: byId("project-name"),
    newProject: byId("project-new"),
    openProject: byId("project-open"),
    mask: {
      grid: byId("mask-grid"),
      rows: byId("mask-rows"),
      cols: byId("mask-cols"),
      undo: byId("mask-undo"),
      redo: byId("mask-redo"),
      clear: byId("mask-clear"),
      importMask: byId("mask-import"),
      hint: byId("mask-hint"),
      errors: byId("mask-errors"),
    },
    pins: {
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
    confirm: {
      overlay: byId("confirm-dialog"),
      message: byId("confirm-message"),
      cancel: byId("confirm-cancel"),
      accept: byId("confirm-accept"),
    },
  };
}

/**
 * Start the page against the shell's bridge. Returns the controller, or null
 * when the page is not inside the app. `options` replaces the window's own
 * timers, run clock, and clipboard, for tests.
 * @param {Document} doc
 * @param {Window & {webkit?: any, pageApp?: any, ClipboardItem?: any}} win
 * @param {{timers?: Timers, clock?: import("./ui_run.js").Clock,
 *   clipboard?: import("./ui_results.js").ClipboardEnv}} [options]
 */
export function startApp(doc, win, options = {}) {
  const els = findElements(doc);
  const handler = win.webkit?.messageHandlers?.pageApp;
  if (handler === undefined) {
    els.status.textContent = NO_BRIDGE;
    return null;
  }
  /** @type {{folder: string | null, session: Session | null, rounds: number[]}} */
  const state = { folder: null, session: null, rounds: [] };
  const say = (text) => {
    els.status.textContent = text;
  };

  const bridge = createBridge(
    (message) => handler.postMessage(message),
    onEvent,
  );
  win.pageApp = { receive: bridge.receive };
  const backendCall = serial(bridge.call);
  /**
   * One entry point: native actions go at once, backend actions in turn. A
   * run passes `options` so Stop can withdraw it while it waits (`serial`).
   * @param {string} action
   * @param {object} request
   * @param {import("./serial.js").QueueOptions} [options]
   */
  const call = (action, request, options = {}) =>
    NATIVE_ACTIONS.includes(action)
      ? bridge.call(action, request)
      : backendCall.guarded(options, action, request);
  // Bumped whenever the open project changes, so a reply to a request made
  // for an earlier project (or an earlier opening of this one) is dropped.
  let projectEpoch = 0;
  // True while an oversized mask was omitted by open-project and not yet replaced.
  let maskOmitted = false;

  /**
   * `call` with a bridge failure reported in the status line; null then.
   * A canceled call is the operator's own doing, so it says nothing.
   * @param {string} action
   * @param {object} request
   * @returns {Promise<any>}
   */
  async function ask(action, request) {
    try {
      return await call(action, request);
    } catch (error) {
      if (!(error instanceof BridgeError)) {
        throw error;
      }
      if (error.kind !== "canceled") {
        say(`${action} failed (${error.kind}): ${error.detail}`);
      }
      return null;
    }
  }

  async function save() {
    if (state.folder === null) {
      return;
    }
    const epoch = projectEpoch;
    const reply = await ask("save-session", {
      folder: state.folder,
      session: state.session,
      ...(maskOmitted ? { preserve_mask: true } : {}),
    });
    if (reply === null || epoch !== projectEpoch) {
      return;
    }
    if (reply.exit !== 0) {
      // A refused save wrote nothing; the mask's list stays as it was.
      say(`The session was not saved: ${reply.report.trim().split("\n")[0]}`);
      return;
    }
    mask.setErrors(reply.result.mask_errors ?? []);
  }
  const saver = debounce(
    save,
    AUTOSAVE_MS,
    options.timers ?? windowTimers(win),
  );

  /** Replace part of the session and schedule a save. @param {Partial<Session>} changes */
  function commit(changes) {
    state.session = /** @type {Session} */ ({ ...state.session, ...changes });
    saver.schedule();
  }

  async function importMaskFile() {
    if (state.folder === null) {
      return;
    }
    const epoch = projectEpoch;
    const chosen = await ask("choose-file", { extensions: ["txt"] });
    if (chosen === null || chosen.path === null || epoch !== projectEpoch) {
      return;
    }
    const reply = await ask("read-mask", {
      folder: state.folder,
      path: chosen.path,
    });
    if (reply === null || epoch !== projectEpoch) {
      return;
    }
    if (reply.exit !== 0) {
      say(reply.report.trim());
      return;
    }
    mask.importMask(reply.result.rows);
    mask.setErrors(reply.result.mask_errors ?? []);
    say(`Imported mask from ${folderName(chosen.path)}.`);
  }

  const mask = mountMaskEditor(
    doc,
    els.mask,
    (next) => {
      maskOmitted = false;
      commit({ mask: [...next] });
    },
    { onImport: importMaskFile },
  );
  const pins = mountPins(doc, els.pins, {
    armPick: (chosen) => mask.armPick(chosen),
    cancelPick: () => mask.cancelPick(),
    hasGrid: () => mask.hasGrid(),
    onChange: (next) => {
      mask.setPins(next);
      commit({ pins: next });
    },
  });
  const confirmDialog = mountConfirmDialog(doc, els.confirm);
  const banks = mountBankWorkflow(doc, {
    state,
    ask,
    commit,
    say,
    epoch: () => projectEpoch,
    setPinAnswers: (answers, truncated) => pins.setAnswers(answers, truncated),
    confirmDiscard: (message, acceptLabel) =>
      confirmDialog.ask(message, acceptLabel),
  });

  const panels = mountRunPanels(doc, {
    state,
    call,
    ask,
    commit,
    say,
    epoch: () => projectEpoch,
    isMaskOmitted: () => maskOmitted,
    mask,
    pinMessage: els.pins.message,
    confirm: (message, acceptLabel) => confirmDialog.ask(message, acceptLabel),
    clock: options.clock,
    clipboard: options.clipboard ?? {
      navigator: win.navigator,
      ClipboardItem: win.ClipboardItem,
    },
  });

  /**
   * Show a project the backend answered with.
   * @param {string} folder
   * @param {{session: Session, rounds?: number[], mask_omitted?: boolean,
   *   mask_errors?: Array<{line: number | null, reason: string}>}} result
   */
  function showProject(folder, result) {
    projectEpoch += 1;
    maskOmitted = Boolean(result.mask_omitted);
    state.folder = folder;
    state.session = result.session;
    state.rounds = result.rounds ?? [];
    els.projectName.textContent = folderName(folder);
    els.workspace.toggleAttribute("inert", false);
    mask.setMask(result.session.mask);
    mask.setPins(result.session.pins);
    mask.setErrors(result.mask_errors ?? []);
    pins.setPins(result.session.pins);
    banks.showProject(result.session.banks);
    panels.showProject();
  }

  let choosingProject = false;
  let openRequest = 0;

  /** Whether either inline editor has unsaved edits. */
  function hasUnsavedEdits() {
    return banks.dirtyBank() !== null || panels.dirtyList();
  }

  /** Confirm leaving any dirty bank or list editor, returning false if canceled or changed. */
  async function confirmLeaveUnchanged() {
    const epoch = projectEpoch;
    if (!(await banks.confirmLeave()) || epoch !== projectEpoch) {
      return false;
    }
    return (await panels.confirmLeave()) && epoch === projectEpoch;
  }

  /** Ask for a folder, then run `action` on it; "new-project" or "open-project". */
  async function chooseProject(action) {
    if (confirmDialog.isOpen() || choosingProject) {
      return;
    }
    choosingProject = true;
    /** @type {string} */
    let folder;
    try {
      saver.flush();
      const chosen = await ask("choose-folder", {});
      if (chosen === null || chosen.path === null) {
        return;
      }
      if (hasUnsavedEdits() && !(await confirmLeaveUnchanged())) {
        return;
      }
      folder = chosen.path;
    } finally {
      choosingProject = false;
    }
    // A run belongs to the project it was started in: leaving that project
    // stops it, so it writes no round behind the next one or holds it busy.
    // A chooser closed without a folder leaves the project, and its run, open.
    panels.runs.stop();
    await openFolder(action, folder);
  }

  /**
   * Run `action` ("new-project" or "open-project") on `folder` and show it.
   * @param {string} action
   * @param {string} folder
   */
  async function openFolder(action, folder) {
    openRequest += 1;
    const req = openRequest;
    const reply = await ask(action, { folder });
    if (reply === null || req !== openRequest) {
      return;
    }
    if (reply.exit !== 0) {
      if (
        action === "open-project" &&
        reply.result?.session_malformed === true
      ) {
        const epoch = projectEpoch;
        const confirmed = await confirmDialog.ask(
          `${reply.report.trim()}\n\nBack up session.json and reset it to defaults?`,
          "Reset session",
        );
        if (epoch !== projectEpoch || req !== openRequest) {
          return;
        }
        if (!confirmed) {
          say(reply.report.trim());
          return;
        }
        const resetReply = await ask("reset-session", { folder });
        if (
          resetReply === null ||
          epoch !== projectEpoch ||
          req !== openRequest
        ) {
          return;
        }
        if (resetReply.exit !== 0) {
          say(resetReply.report.trim());
          return;
        }
        showProject(folder, resetReply.result);
        ask("open-recent", { path: folder });
        const backups = [
          resetReply.result.backup,
          resetReply.result.shape_backup,
        ].filter(Boolean);
        say(
          `Reset session for ${folderName(folder)}` +
            (backups.length > 0 ? ` (backup: ${backups.join(", ")}).` : "."),
        );
        return;
      }
      say(reply.report.trim());
      return;
    }
    showProject(folder, reply.result);
    // The shell keeps Open Recent, so an opened project joins it; its answer
    // needs no wait.
    ask("open-recent", { path: folder });
    const verb =
      action === "new-project"
        ? "Created"
        : reply.result.adopted
          ? "Adopted"
          : "Opened";
    // An adopted folder's grid import can warn (a grid it could not draw).
    say([`${verb} ${folderName(folder)}.`, ...reply.warnings].join(" "));
  }

  async function closeProject() {
    if (hasUnsavedEdits() && !(await confirmLeaveUnchanged())) {
      return;
    }
    saver.flush();
    panels.runs.stop();
    openRequest += 1;
    projectEpoch += 1;
    maskOmitted = false;
    state.folder = null;
    state.session = null;
    state.rounds = [];
    els.projectName.textContent = "No project open";
    els.workspace.toggleAttribute("inert", true);
    mask.setMask([]);
    mask.setPins([]);
    mask.setErrors([]);
    pins.setPins([]);
    pins.setAnswers([]);
    banks.closeProject();
    panels.showProject();
  }

  /** What each menu item does; open-recent carries the folder chosen. */
  const MENU = {
    new: () => chooseProject("new-project"),
    open: () => chooseProject("open-project"),
    close: () => {
      if (confirmDialog.isOpen() || choosingProject) {
        return;
      }
      closeProject();
    },
    "export-svg": () => {
      if (confirmDialog.isOpen()) {
        return;
      }
      panels.exportSvg();
    },
    "open-recent": async (message) => {
      if (confirmDialog.isOpen() || choosingProject) {
        return;
      }
      if (hasUnsavedEdits() && !(await confirmLeaveUnchanged())) {
        return;
      }
      saver.flush();
      panels.runs.stop();
      await openFolder("open-project", String(message.path));
    },
  };

  /** The shell's menu items (`MENU`, Open Recent included) and its notices. */
  function onEvent(message) {
    if (message.event === "recent-missing") {
      say(`The project ${message.path} is no longer there.`);
    } else if (message.event === "menu" && Object.hasOwn(MENU, message.item)) {
      MENU[/** @type {keyof typeof MENU} */ (message.item)](message);
    }
  }

  els.newProject.addEventListener("click", () => chooseProject("new-project"));
  els.openProject.addEventListener("click", () =>
    chooseProject("open-project"),
  );
  doc.addEventListener("keydown", (event) => {
    if (confirmDialog.isOpen()) {
      return;
    }
    if (event.key === "Escape" && pins.cancelPlacement()) {
      mask.cancelPick();
    } else {
      mask.handleShortcut(event);
    }
  });
  // A window closing within the debounce still saves its last burst.
  win.addEventListener("pagehide", () => saver.flush());

  return { state, call, ask, commit, say, saver, runs: panels.runs };
}
