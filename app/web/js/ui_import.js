// ui_import.js: the in-app word-list / dictionary importer panel.
//
// Lets the operator import a plain-text word list or dictionary (either from a
// chosen file on disk or pasted text) into a new or existing project-local
// bank, showing clear counts for imported, duplicate, and invalid lines. Every
// string reaches the DOM through textContent only.

const DEFAULT_FILENAME = "imported-words.json";
const NO_FILE_LABEL = "No file chosen";

/**
 * @typedef {{line: number, text: string, reason: string}} InvalidSample
 * @typedef {{bank: string, created?: boolean, imported: number,
 *   duplicates: number, invalid: number, invalid_samples?: InvalidSample[],
 *   total_entries: number}} ImportResult
 * @typedef {{toggle: HTMLButtonElement, panel: HTMLElement,
 *   target: HTMLSelectElement, filenameWrap: HTMLElement,
 *   filename: HTMLInputElement, chooseFile: HTMLButtonElement,
 *   fileLabel: HTMLElement, clearFile: HTMLButtonElement,
 *   text: HTMLTextAreaElement, run: HTMLButtonElement,
 *   close: HTMLButtonElement, error: HTMLElement, summary: HTMLElement,
 *   invalidList: HTMLElement}} ImportElements
 * @typedef {{bank: string, create: boolean, sourcePath: string | null,
 *   wordsText: string | null}} ImportRequest
 * @typedef {{onChooseFile: () => void,
 *   onImport: (request: ImportRequest) => void}} ImportHandlers
 */

/**
 * One-line summary of an `import-words` result.
 * @param {ImportResult} result
 * @returns {string}
 */
export function formatImportSummary(result) {
  const words = result.imported === 1 ? "word" : "words";
  const dups = result.duplicates === 1 ? "duplicate" : "duplicates";
  return (
    `Imported ${result.imported} ${words} into ${result.bank} ` +
    `(${result.duplicates} ${dups}, ${result.invalid} invalid; ` +
    `${result.total_entries} total).`
  );
}

/**
 * Wire the word-list importer panel into `els`.
 * @param {Document} doc
 * @param {ImportElements} els
 * @param {ImportHandlers} handlers
 */
export function mountWordImporter(doc, els, handlers) {
  /** @type {string | null} */
  let chosenFile = null;
  let busy = false;

  function syncTargetVisibility() {
    els.filenameWrap.hidden = els.target.value !== "";
  }

  function syncFileUi() {
    els.fileLabel.textContent = chosenFile ?? NO_FILE_LABEL;
    els.clearFile.hidden = chosenFile === null;
  }

  function clearFeedback() {
    els.error.textContent = "";
    els.summary.textContent = "";
    els.invalidList.replaceChildren();
  }

  /** @param {InvalidSample[] | undefined} samples */
  function renderInvalidSamples(samples) {
    els.invalidList.replaceChildren(
      ...(samples ?? []).map((sample) => {
        const item = doc.createElement("li");
        item.textContent = `Line ${sample.line} ("${sample.text}"): ${sample.reason}`;
        return item;
      }),
    );
  }

  /** @param {boolean} open */
  function setOpen(open) {
    els.panel.hidden = !open;
    els.toggle.setAttribute("aria-expanded", String(open));
  }

  els.toggle.addEventListener("click", () =>
    setOpen(Boolean(els.panel.hidden)),
  );
  els.close.addEventListener("click", () => setOpen(false));
  els.target.addEventListener("change", () => {
    clearFeedback();
    syncTargetVisibility();
  });
  els.chooseFile.addEventListener("click", () => handlers.onChooseFile());
  els.clearFile.addEventListener("click", () => {
    chosenFile = null;
    syncFileUi();
  });
  els.text.addEventListener("input", () => {
    if (chosenFile !== null) {
      chosenFile = null;
      syncFileUi();
    }
    els.error.textContent = "";
  });
  els.run.addEventListener("click", () => {
    if (busy) {
      return;
    }
    clearFeedback();
    const create = els.target.value === "";
    const bank = create ? els.filename.value.trim() : els.target.value;
    if (create && !bank) {
      els.error.textContent = "Enter a bank filename ending in .json.";
      return;
    }
    if (chosenFile === null && els.text.value.trim() === "") {
      els.error.textContent =
        "Choose a word list file or paste words to import.";
      return;
    }
    handlers.onImport({
      bank,
      create,
      sourcePath: chosenFile,
      wordsText: chosenFile === null ? els.text.value : null,
    });
  });

  syncTargetVisibility();
  syncFileUi();

  return {
    /**
     * Refresh the target selector with editable project-local banks.
     * @param {readonly string[]} editableBanks
     */
    setBanks(editableBanks) {
      const previous = els.target.value;
      const createOpt = doc.createElement("option");
      createOpt.value = "";
      createOpt.textContent = "Create new bank file";
      const bankOpts = editableBanks.map((path) => {
        const option = doc.createElement("option");
        option.value = path;
        option.textContent = `Merge into ${path}`;
        return option;
      });
      els.target.replaceChildren(createOpt, ...bankOpts);
      els.target.value = editableBanks.includes(previous) ? previous : "";
      syncTargetVisibility();
    },
    /** Record a chosen word-list file path. @param {string} path */
    setChosenFile(path) {
      chosenFile = path;
      els.text.value = "";
      clearFeedback();
      syncFileUi();
    },
    /** Show a successful import summary and any invalid-line samples. @param {ImportResult} result */
    showResult(result) {
      els.error.textContent = "";
      els.summary.textContent = formatImportSummary(result);
      renderInvalidSamples(result.invalid_samples);
    },
    /**
     * Show an import refusal and any invalid-line samples it returned.
     * @param {string} message
     * @param {ImportResult | undefined} result
     */
    showError(message, result) {
      els.summary.textContent = "";
      els.error.textContent = message;
      renderInvalidSamples(result?.invalid_samples);
    },
    /** Disable or re-enable Import while an import request is in flight. @param {boolean} active */
    setBusy(active) {
      busy = active;
      els.run.disabled = active;
    },
    /** Close and clear the importer when switching or closing projects. */
    reset() {
      busy = false;
      els.run.disabled = false;
      chosenFile = null;
      els.target.value = "";
      els.filename.value = DEFAULT_FILENAME;
      els.text.value = "";
      clearFeedback();
      syncTargetVisibility();
      syncFileUi();
      setOpen(false);
    },
  };
}
