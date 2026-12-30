// app_banks.js: bank list, chunked inline editor, and word-list importer workflow.
//
// Owns add-bank, chunked read/save of project-local banks, and the in-app
// word-list and dictionary importer.

import { readBankChunked, saveBankChunked } from "./bank_io.js";
import {
  WINDOWS_PATH_RE,
  WORD_LIST_EXTENSIONS,
  canonicalBankPath,
  isInsideProject,
  pathKey,
  projectRelative,
} from "./paths.js";
import { ANSWER_PAGE_SIZE, mountBanks } from "./ui_banks.js";
import { formatImportSummary, mountWordImporter } from "./ui_import.js";

/** The bank files the native chooser offers. */
const BANK_EXTENSIONS = Object.freeze(["json"]);

/**
 * @typedef {{folder: string | null, session: import("./app.js").Session | null}} BankState
 * @typedef {{state: BankState,
 *   ask: (action: string, request: object) => Promise<any>,
 *   commit: (changes: Partial<import("./app.js").Session>) => void,
 *   say: (text: string) => void,
 *   epoch: () => number,
 *   setPinAnswers: (answers: any[], truncated?: boolean) => void,
 *   confirmDiscard: (message: string, acceptLabel?: string) => Promise<boolean>}} BankWorkflowContext
 */

/**
 * Mount the banks panel, inline bank editor, and word-list importer.
 * @param {Document} doc
 * @param {BankWorkflowContext} ctx
 */
export function mountBankWorkflow(doc, ctx) {
  const byId = (id) => /** @type {any} */ (doc.getElementById(id));
  const { state, ask, commit, say, epoch, setPinAnswers, confirmDiscard } = ctx;
  const canEdit = (path) =>
    state.folder !== null && isInsideProject(state.folder, path);
  const normalizeBank = (path) =>
    pathKey(
      canonicalBankPath(state.folder, path),
      WINDOWS_PATH_RE.test(String(state.folder)),
    );
  const confirmDiscardEdits = (dirtyPath) =>
    confirmDiscard(`Discard unsaved edits to ${dirtyPath}?`);

  let editRequest = 0;
  let lookupRequest = 0;

  /** @param {number} [offset] */
  async function lookUpBanks(offset = 0) {
    lookupRequest += 1;
    const request = lookupRequest;
    const chosen = /** @type {import("./app.js").Session} */ (state.session)
      .banks;
    if (chosen.length === 0) {
      banks.showContents({});
      setPinAnswers([], false);
      return;
    }
    const startEpoch = epoch();
    const payload =
      offset === 0
        ? { folder: state.folder, banks: chosen }
        : { folder: state.folder, banks: chosen, offset };
    const reply = await ask("bank-answers", payload);
    if (reply !== null && startEpoch === epoch() && request === lookupRequest) {
      if (reply.exit !== 0 && !Array.isArray(reply.result.bank_errors)) {
        say(reply.report.trim());
        return;
      }
      const warnings = Array.isArray(reply.warnings) ? reply.warnings : [];
      banks.showContents({ ...reply.result, warnings });
      if (warnings.length > 0) {
        say(warnings.join(" "));
      }
      const answers = reply.result.answers ?? [];
      const truncated =
        Boolean(reply.result.has_more) ||
        (reply.result.offset ?? 0) > 0 ||
        answers.length > ANSWER_PAGE_SIZE;
      setPinAnswers(answers, truncated);
    }
  }

  /** @param {readonly string[]} list */
  function syncBanks(list) {
    banks.showBanks(list);
    importer.setBanks(list.filter(canEdit));
  }

  /** @param {string} path */
  async function editBank(path) {
    const startEpoch = epoch();
    const dirty = banks.dirtyBank();
    if (dirty !== null && !(await confirmDiscardEdits(dirty))) {
      return;
    }
    if (startEpoch !== epoch() || state.folder === null) {
      return;
    }
    editRequest += 1;
    const request = editRequest;
    const outcome = await readBankChunked(
      ask,
      /** @type {string} */ (state.folder),
      path,
      () => startEpoch !== epoch() || request !== editRequest,
    );
    if (outcome === null) {
      return;
    }
    if (!outcome.ok) {
      if (outcome.repairable === "bom" || outcome.repairable === "utf8") {
        let mode =
          outcome.repairable === "bom" ? "strip-bom" : "replace-invalid-utf8";
        let prompt =
          outcome.repairable === "bom"
            ? `${path} begins with a UTF-8 byte-order mark (BOM). Strip the BOM and open it in the editor?`
            : `${path} contains invalid UTF-8 bytes. Replace undecodable bytes with U+FFFD and open it for review?`;
        for (;;) {
          if (!(await confirmDiscard(prompt, "Repair"))) {
            return;
          }
          if (
            startEpoch !== epoch() ||
            request !== editRequest ||
            state.folder === null ||
            !(
              /** @type {import("./app.js").Session} */ (
                state.session
              ).banks.includes(path)
            )
          ) {
            return;
          }
          const repaired = await ask("repair-bank", {
            folder: state.folder,
            bank: path,
            mode,
          });
          if (
            repaired === null ||
            startEpoch !== epoch() ||
            request !== editRequest
          ) {
            return;
          }
          if (repaired.exit !== 0) {
            if (
              mode === "strip-bom" &&
              repaired.result?.repairable === "utf8"
            ) {
              mode = "replace-invalid-utf8";
              prompt = `${path} begins with a UTF-8 BOM and also contains invalid UTF-8 bytes. Strip the BOM, replace undecodable bytes with U+FFFD, and open it for review?`;
              continue;
            }
            say(repaired.report.trim());
            return;
          }
          break;
        }
        const retried = await readBankChunked(
          ask,
          /** @type {string} */ (state.folder),
          path,
          () => startEpoch !== epoch() || request !== editRequest,
        );
        if (retried === null) {
          return;
        }
        if (!retried.ok) {
          say(retried.report);
          return;
        }
        if (
          !(
            /** @type {import("./app.js").Session} */ (
              state.session
            ).banks.includes(path)
          )
        ) {
          return;
        }
        banks.openEditor(path, retried.text);
        say(`Repaired and opened ${path}.`);
        return;
      }
      say(outcome.report);
      return;
    }
    if (
      !(
        /** @type {import("./app.js").Session} */ (
          state.session
        ).banks.includes(path)
      )
    ) {
      return;
    }
    banks.openEditor(path, outcome.text);
  }

  /** @param {string} path @param {string} text @param {number} [token] */
  async function saveBank(path, text, token) {
    const startEpoch = epoch();
    const outcome = await saveBankChunked(
      ask,
      /** @type {string} */ (state.folder),
      path,
      text,
      () => startEpoch !== epoch() || !banks.isCurrentSave(token),
      undefined,
      /** @type {import("./app.js").Session} */ (state.session).banks,
    );
    if (outcome === null) {
      banks.cancelSave(token);
      return;
    }
    if (!outcome.ok) {
      banks.showEditError(path, text, outcome.report, token);
      return;
    }
    banks.markSaved(path, text, token);
    say(`Saved ${path}.`);
    await lookUpBanks();
  }

  /** @param {string} path */
  async function copyIntoProject(path) {
    const startEpoch = epoch();
    const reply = await ask("copy-bank", { folder: state.folder, bank: path });
    if (reply === null || startEpoch !== epoch()) {
      return;
    }
    if (reply.exit !== 0) {
      say(reply.report.trim());
      return;
    }
    const copied = reply.result.bank;
    const current = /** @type {import("./app.js").Session} */ (state.session)
      .banks;
    const next = current.map((entry) => (entry === path ? copied : entry));
    syncBanks(next);
    commit({ banks: next });
    say(`Copied ${path} to ${copied}.`);
    await lookUpBanks();
  }

  async function addBank() {
    const startEpoch = epoch();
    const chosen = await ask("choose-file", { extensions: BANK_EXTENSIONS });
    if (
      chosen === null ||
      chosen.path === null ||
      state.folder === null ||
      startEpoch !== epoch()
    ) {
      return;
    }
    const rel = projectRelative(state.folder, chosen.path);
    const current = /** @type {import("./app.js").Session} */ (state.session)
      .banks;
    if (current.some((entry) => normalizeBank(entry) === normalizeBank(rel))) {
      say(`${rel} is already in the bank list.`);
      return;
    }
    const next = [...current, rel];
    syncBanks(next);
    commit({ banks: next });
    await lookUpBanks();
  }

  async function chooseImportFile() {
    const startEpoch = epoch();
    const chosen = await ask("choose-file", {
      extensions: WORD_LIST_EXTENSIONS,
    });
    if (chosen === null || chosen.path === null || startEpoch !== epoch()) {
      return;
    }
    importer.setChosenFile(chosen.path);
  }

  /** @param {import("./ui_import.js").ImportRequest} req */
  async function runWordImport(req) {
    if (banks.isDirty(req.bank)) {
      const warning =
        `${req.bank} has unsaved edits in the bank editor. ` +
        "Save or revert them before importing into it.";
      importer.showError(warning, undefined);
      say(warning);
      return;
    }
    const startEpoch = epoch();
    const payload = {
      folder: state.folder,
      bank: req.bank,
      create: req.create,
      banks: /** @type {import("./app.js").Session} */ (state.session).banks,
      ...(req.sourcePath !== null
        ? { source_path: req.sourcePath }
        : { words_text: req.wordsText }),
    };
    importer.setBusy(true);
    let reply;
    try {
      reply = await ask("import-words", payload);
    } finally {
      if (startEpoch === epoch()) {
        importer.setBusy(false);
      }
    }
    if (reply === null || startEpoch !== epoch()) {
      return;
    }
    if (reply.exit !== 0) {
      importer.showError(reply.report.trim(), reply.result);
      return;
    }
    importer.showResult(reply.result);
    const current = /** @type {import("./app.js").Session} */ (state.session)
      .banks;
    const importedBank = reply.result.bank;
    if (banks.isDirty(importedBank)) {
      const warning =
        `Imported words into ${importedBank}, which still has unsaved edits ` +
        "in the editor; save to overwrite or revert/close to reload.";
      banks.showDirtyNotice(warning);
      say(warning);
    } else {
      say(formatImportSummary(reply.result));
      banks.closeEditorIf(importedBank);
    }
    if (
      !current.some(
        (entry) => normalizeBank(entry) === normalizeBank(importedBank),
      )
    ) {
      const next = [...current, importedBank];
      syncBanks(next);
      commit({ banks: next });
    }
    await lookUpBanks();
  }

  const banks = mountBanks(
    doc,
    {
      list: byId("bank-list"),
      add: byId("bank-add"),
      errors: byId("bank-errors"),
      warnings: byId("bank-warnings"),
      themes: byId("theme-list"),
      answers: byId("answer-list"),
      answerPager: byId("answer-pager"),
      answerCount: byId("answer-count"),
      answerPrev: byId("answer-prev"),
      answerNext: byId("answer-next"),
      editor: byId("bank-editor"),
      editorLabel: byId("bank-editor-label"),
      editorText: byId("bank-editor-text"),
      editorError: byId("bank-editor-error"),
      save: byId("bank-save"),
      revert: byId("bank-revert"),
      close: byId("bank-close"),
    },
    {
      canEdit,
      normalizePath: normalizeBank,
      onAdd: addBank,
      onChange: async (next) => {
        const dirty = banks.dirtyBank();
        if (dirty !== null && !next.includes(dirty)) {
          const startEpoch = epoch();
          if (!(await confirmDiscardEdits(dirty)) || startEpoch !== epoch()) {
            return;
          }
        }
        syncBanks(next);
        commit({ banks: next });
        lookUpBanks();
      },
      onEdit: editBank,
      onCopy: copyIntoProject,
      onSave: saveBank,
      onClose: async () => {
        const startEpoch = epoch();
        const dirty = banks.dirtyBank();
        if (dirty !== null && !(await confirmDiscardEdits(dirty))) {
          return;
        }
        if (startEpoch !== epoch() || state.folder === null) {
          return;
        }
        editRequest += 1;
        banks.closeEditor();
      },
      onAnswerPage: (offset) => lookUpBanks(offset),
    },
  );

  const importer = mountWordImporter(
    doc,
    {
      toggle: byId("bank-import-toggle"),
      panel: byId("bank-importer"),
      target: byId("import-target"),
      filenameWrap: byId("import-filename-wrap"),
      filename: byId("import-filename"),
      chooseFile: byId("import-choose-file"),
      fileLabel: byId("import-file-label"),
      clearFile: byId("import-clear-file"),
      text: byId("import-text"),
      run: byId("import-run"),
      close: byId("import-close"),
      error: byId("import-error"),
      summary: byId("import-summary"),
      invalidList: byId("import-invalid-list"),
    },
    {
      onChooseFile: chooseImportFile,
      onImport: runWordImport,
    },
  );

  return {
    dirtyBank: () => banks.dirtyBank(),
    async confirmLeave() {
      const dirty = banks.dirtyBank();
      return dirty === null || (await confirmDiscardEdits(dirty));
    },
    showProject(bankList) {
      banks.closeEditor();
      importer.reset();
      syncBanks(bankList);
      lookUpBanks();
    },
    closeProject() {
      banks.closeEditor();
      importer.reset();
      syncBanks([]);
      banks.showContents({});
    },
  };
}
