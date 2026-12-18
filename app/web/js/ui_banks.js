// ui_banks.js: the banks panel, the ordered list of bank files and what they hold.
//
// Banks outside the project folder are read-only; banks inside the project
// folder can be edited in place with Save/Revert (validated before writing).
// The panel lists the chosen files in merge order, lets the operator add,
// reorder, edit, and remove them, and shows the merged answers and themes the
// backend's `bank-answers` reports. Every string here came from a bank file or
// a path, so each reaches the DOM through textContent only.

/**
 * @typedef {{answer: string, theme: string | null, written: string}} BankAnswer
 * @typedef {{label: string, summary: string}} ThemeInfo
 * @typedef {{answers?: BankAnswer[], themes?: Record<string, ThemeInfo>,
 *   bank_errors?: string[]}} BankResult
 * @typedef {{list: HTMLElement, add: HTMLButtonElement, errors: HTMLElement,
 *   themes: HTMLElement, answers: HTMLElement, editor: HTMLElement,
 *   editorLabel: HTMLElement, editorText: HTMLTextAreaElement,
 *   editorError: HTMLElement, save: HTMLButtonElement,
 *   revert: HTMLButtonElement, close: HTMLButtonElement}} BankElements
 * @typedef {{canEdit: (path: string) => boolean, onAdd: () => void,
 *   onChange: (banks: string[]) => void, onEdit: (path: string) => void,
 *   onSave: (path: string, text: string) => void}} BankHandlers
 */

/**
 * `banks` with the bank at `index` moved by `delta` places, or unchanged when
 * that would leave the list.
 * @param {readonly string[]} banks
 * @param {number} index
 * @param {number} delta
 */
export function moveBank(banks, index, delta) {
  const target = index + delta;
  if (target < 0 || target >= banks.length) {
    return [...banks];
  }
  const next = [...banks];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/**
 * A list item holding `text`.
 * @param {Document} doc
 * @param {string} text
 */
function textItem(doc, text) {
  const item = doc.createElement("li");
  item.textContent = text;
  return item;
}

/**
 * A small button named `label` for a screen reader, showing `text`.
 * @param {Document} doc
 * @param {string} text
 * @param {string} label
 * @param {() => void} act
 */
function rowButton(doc, text, label, act) {
  const button = doc.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.setAttribute("aria-label", label);
  button.addEventListener("click", act);
  return button;
}

/**
 * Wire the banks panel into `els`.
 * @param {Document} doc
 * @param {BankElements} els
 * @param {BankHandlers} handlers
 */
export function mountBanks(doc, els, handlers) {
  /** @type {string[]} */
  let banks = [];
  /** @type {string | null} */
  let activePath = null;
  let savedText = "";

  function syncDirty() {
    const dirty = els.editorText.value !== savedText;
    els.save.disabled = !dirty;
    els.revert.disabled = !dirty;
  }

  function closeEditor() {
    activePath = null;
    savedText = "";
    els.editor.hidden = true;
    els.editorLabel.textContent = "Edit bank";
    els.editorText.value = "";
    els.editorError.textContent = "";
    syncDirty();
  }

  els.add.addEventListener("click", () => handlers.onAdd());
  els.editorText.addEventListener("input", () => {
    els.editorError.textContent = "";
    syncDirty();
  });
  els.save.addEventListener("click", () => {
    if (activePath !== null) {
      handlers.onSave(activePath, els.editorText.value);
    }
  });
  els.revert.addEventListener("click", () => {
    els.editorText.value = savedText;
    els.editorError.textContent = "";
    syncDirty();
  });
  els.close.addEventListener("click", closeEditor);

  /** @param {string} path @param {number} index */
  function bankRow(path, index) {
    const item = doc.createElement("li");
    const name = doc.createElement("span");
    name.className = "bank-path";
    name.textContent = path;
    const edit = rowButton(doc, "Edit", `Edit ${path}`, () =>
      handlers.onEdit(path),
    );
    if (!handlers.canEdit(path)) {
      edit.disabled = true;
      edit.title = "Only banks inside the project folder can be edited.";
    }
    const up = rowButton(doc, "Up", `Move ${path} up`, () =>
      handlers.onChange(moveBank(banks, index, -1)),
    );
    up.disabled = index === 0;
    const down = rowButton(doc, "Down", `Move ${path} down`, () =>
      handlers.onChange(moveBank(banks, index, 1)),
    );
    down.disabled = index === banks.length - 1;
    const remove = rowButton(doc, "Remove", `Remove ${path}`, () =>
      handlers.onChange(banks.filter((_, i) => i !== index)),
    );
    item.append(name, edit, up, down, remove);
    return item;
  }

  return {
    /** Show the chosen bank files in merge order. @param {readonly string[]} next */
    showBanks(next) {
      banks = [...next];
      els.list.replaceChildren(...banks.map(bankRow));
      if (activePath !== null && !banks.includes(activePath)) {
        closeEditor();
      }
    },
    /** Open the inline editor on `path` holding `text`. @param {string} path @param {string} text */
    openEditor(path, text) {
      activePath = path;
      savedText = text;
      els.editorLabel.textContent = `Editing ${path}`;
      els.editorText.value = text;
      els.editorError.textContent = "";
      els.editor.hidden = false;
      syncDirty();
    },
    /**
     * Record `text` as the newly saved copy of `path` when it is still open.
     * @param {string} path
     * @param {string} text
     */
    markSaved(path, text) {
      if (activePath !== path) {
        return;
      }
      savedText = text;
      if (els.editorText.value === text) {
        els.editorError.textContent = "";
      }
      syncDirty();
    },
    /**
     * Show a validation or write error beside the editor when `path` is still
     * open and still holds the submitted `text`.
     * @param {string} path
     * @param {string} text
     * @param {string} message
     */
    showEditError(path, text, message) {
      if (activePath !== path || els.editorText.value !== text) {
        return;
      }
      els.editorError.textContent = message;
    },
    closeEditor,
    /** Show what the banks hold, or their errors. @param {BankResult} result */
    showContents(result) {
      const themes = result.themes ?? {};
      els.themes.replaceChildren(
        ...Object.values(themes).map((info) =>
          textItem(doc, `${info.label}: ${info.summary}`),
        ),
      );
      els.answers.replaceChildren(
        ...(result.answers ?? []).map((entry) => {
          // hasOwn, so a theme key such as "constructor" never reads the prototype.
          const known =
            entry.theme !== null && Object.hasOwn(themes, entry.theme);
          const text = known
            ? `${entry.written} (${themes[/** @type {string} */ (entry.theme)].label})`
            : entry.written;
          return textItem(doc, text);
        }),
      );
      els.errors.replaceChildren(
        ...(result.bank_errors ?? []).map((error) => textItem(doc, error)),
      );
    },
  };
}
