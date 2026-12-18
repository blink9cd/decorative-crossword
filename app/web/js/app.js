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
import { mountRunPanels } from "./app_runs.js";
import { BridgeError, createBridge } from "./bridge.js";
import { debounce } from "./debounce.js";
import { folderName, isInsideProject, projectRelative } from "./paths.js";
import { serial } from "./serial.js";
import { mountBanks } from "./ui_banks.js";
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

/** The bank files the native chooser offers. */
const BANK_EXTENSIONS = Object.freeze(["json"]);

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
      hint: byId("mask-hint"),
      errors: byId("mask-errors"),
    },
    banks: {
      list: byId("bank-list"),
      add: byId("bank-add"),
      errors: byId("bank-errors"),
      themes: byId("theme-list"),
      answers: byId("answer-list"),
      editor: byId("bank-editor"),
      editorLabel: byId("bank-editor-label"),
      editorText: byId("bank-editor-text"),
      editorError: byId("bank-editor-error"),
      save: byId("bank-save"),
      revert: byId("bank-revert"),
      close: byId("bank-close"),
    },
    pins: {
      answer: byId("pin-answer"),
      choices: byId("pin-choices"),
      dir: byId("pin-dir"),
      place: byId("pin-place"),
      bare: byId("pin-bare"),
      message: byId("pin-message"),
      list: byId("pin-list"),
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

  async function lookUpBanks() {
    const chosen = /** @type {Session} */ (state.session).banks;
    if (chosen.length === 0) {
      banks.showContents({});
      pins.setAnswers([]);
      return;
    }
    const epoch = projectEpoch;
    const reply = await ask("bank-answers", {
      folder: state.folder,
      banks: chosen,
    });
    if (reply !== null && epoch === projectEpoch) {
      banks.showContents(reply.result);
      pins.setAnswers(reply.result.answers ?? []);
    }
  }

  const mask = mountMaskEditor(doc, els.mask, (next) =>
    commit({ mask: [...next] }),
  );
  const pins = mountPins(doc, els.pins, {
    armPick: (chosen) => mask.armPick(chosen),
    onChange: (next) => {
      mask.setPins(next);
      commit({ pins: next });
    },
  });
  const banks = mountBanks(doc, els.banks, {
    canEdit: (path) =>
      isInsideProject(/** @type {string} */ (state.folder), path),
    onAdd: addBank,
    onChange: (next) => {
      banks.showBanks(next);
      commit({ banks: next });
      lookUpBanks();
    },
    onEdit: editBank,
    onSave: saveBank,
  });

  // Bumped whenever a bank edit read is requested so superseded reads drop cleanly.
  let editRequest = 0;

  /** Load a project-local bank into the inline editor. @param {string} path */
  async function editBank(path) {
    const epoch = projectEpoch;
    editRequest += 1;
    const request = editRequest;
    const reply = await ask("read-bank", { folder: state.folder, bank: path });
    if (reply === null || epoch !== projectEpoch || request !== editRequest) {
      return;
    }
    if (reply.exit !== 0) {
      say(reply.report.trim());
      return;
    }
    if (!(/** @type {Session} */ (state.session).banks.includes(path))) {
      return;
    }
    banks.openEditor(path, reply.result.text);
  }

  /** Save `text` to a project-local bank and refresh answers on success. @param {string} path @param {string} text */
  async function saveBank(path, text) {
    const epoch = projectEpoch;
    const reply = await ask("save-bank", {
      folder: state.folder,
      bank: path,
      text,
    });
    if (reply === null || epoch !== projectEpoch) {
      return;
    }
    if (reply.exit !== 0) {
      banks.showEditError(path, text, reply.report.trim());
      return;
    }
    banks.markSaved(path, text);
    say(`Saved ${path}.`);
    await lookUpBanks();
  }

  async function addBank() {
    // The file panel stays open while the operator may switch projects; a
    // bank chosen for one project must not land in the next.
    const epoch = projectEpoch;
    const chosen = await ask("choose-file", { extensions: BANK_EXTENSIONS });
    if (
      chosen === null ||
      chosen.path === null ||
      state.folder === null ||
      epoch !== projectEpoch
    ) {
      return;
    }
    // A project is open, so its session is loaded.
    const next = [
      .../** @type {Session} */ (state.session).banks,
      projectRelative(state.folder, chosen.path),
    ];
    banks.showBanks(next);
    commit({ banks: next });
    await lookUpBanks();
  }

  const panels = mountRunPanels(doc, {
    state,
    call,
    ask,
    commit,
    say,
    epoch: () => projectEpoch,
    mask,
    pinMessage: els.pins.message,
    clock: options.clock,
    clipboard: options.clipboard ?? {
      navigator: win.navigator,
      ClipboardItem: win.ClipboardItem,
    },
  });

  /**
   * Show a project the backend answered with.
   * @param {string} folder
   * @param {{session: Session, rounds?: number[],
   *   mask_errors?: Array<{line: number | null, reason: string}>}} result
   */
  function showProject(folder, result) {
    projectEpoch += 1;
    state.folder = folder;
    state.session = result.session;
    state.rounds = result.rounds ?? [];
    els.projectName.textContent = folderName(folder);
    els.workspace.toggleAttribute("inert", false);
    mask.setMask(result.session.mask);
    mask.setPins(result.session.pins);
    mask.setErrors(result.mask_errors ?? []);
    pins.setPins(result.session.pins);
    banks.closeEditor();
    banks.showBanks(result.session.banks);
    panels.showProject();
    lookUpBanks();
  }

  /** Ask for a folder, then run `action` on it; "new-project" or "open-project". */
  async function chooseProject(action) {
    saver.flush();
    const chosen = await ask("choose-folder", {});
    if (chosen === null || chosen.path === null) {
      return;
    }
    // A run belongs to the project it was started in: leaving that project
    // stops it, so it writes no round behind the next one or holds it busy.
    // A chooser closed without a folder leaves the project, and its run, open.
    panels.runs.stop();
    await openFolder(action, chosen.path);
  }

  /**
   * Run `action` ("new-project" or "open-project") on `folder` and show it.
   * @param {string} action
   * @param {string} folder
   */
  async function openFolder(action, folder) {
    const reply = await ask(action, { folder });
    if (reply === null) {
      return;
    }
    if (reply.exit !== 0) {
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

  function closeProject() {
    saver.flush();
    panels.runs.stop();
    projectEpoch += 1;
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
    banks.closeEditor();
    banks.showBanks([]);
    banks.showContents({});
    panels.showProject();
  }

  /** What each menu item does; open-recent carries the folder chosen. */
  const MENU = {
    new: () => chooseProject("new-project"),
    open: () => chooseProject("open-project"),
    close: () => closeProject(),
    "export-svg": () => panels.exportSvg(),
    "open-recent": (message) => {
      saver.flush();
      panels.runs.stop();
      openFolder("open-project", String(message.path));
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
