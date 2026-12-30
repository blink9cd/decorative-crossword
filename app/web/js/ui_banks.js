// ui_banks.js: the banks panel, the ordered list of bank files and what they hold.
//
// Banks outside the project folder are read-only; banks inside the project
// folder can be edited in place with Save/Revert (validated before writing).
// The panel lists the chosen files in merge order, lets the operator add,
// reorder, edit, and remove them, and shows the merged answers and themes the
// backend's `bank-answers` reports. Every string here came from a bank file or
// a path, so each reaches the DOM through textContent only.

import { normalizeRelPath } from "./paths.js";

/** Maximum answer list items rendered at once so huge banks never freeze the DOM. */
export const ANSWER_PAGE_SIZE = 200;

/**
 * @typedef {{answer: string, theme: string | null, written: string,
 *   clue?: string | null, rating?: number | null}} BankAnswer
 * @typedef {{label: string, summary: string}} ThemeInfo
 * @typedef {{answers?: BankAnswer[], themes?: Record<string, ThemeInfo>,
 *   bank_errors?: string[], warnings?: string[], offset?: number,
 *   total_answers?: number, next_offset?: number, has_more?: boolean}} BankResult
 * @typedef {{list: HTMLElement, add: HTMLButtonElement, errors: HTMLElement,
 *   warnings?: HTMLElement,
 *   themes: HTMLElement, answers: HTMLElement, answerPager: HTMLElement,
 *   answerCount: HTMLElement, answerPrev: HTMLButtonElement,
 *   answerNext: HTMLButtonElement, editor: HTMLElement,
 *   editorLabel: HTMLElement, editorText: HTMLTextAreaElement,
 *   editorError: HTMLElement, save: HTMLButtonElement,
 *   revert: HTMLButtonElement, close: HTMLButtonElement}} BankElements
 * @typedef {{canEdit: (path: string) => boolean, onAdd: () => void,
 *   onChange: (banks: string[]) => void, onEdit: (path: string) => void,
 *   onCopy?: (path: string) => void,
 *   onSave: (path: string, text: string, token?: number) => void,
 *   onClose?: () => void,
 *   onAnswerPage: (offset: number) => void,
 *   normalizePath?: (path: string) => string}} BankHandlers
 */

/**
 * Detect uniform line-ending style (`"\r\n"`, `"\r"`, or `"\n"`).
 * Mixed files normalize to `"\n"`.
 * @param {string} text
 * @returns {"\r\n" | "\r" | "\n"}
 */
function detectLineEnding(text) {
  if (text.includes("\r\n")) {
    const rest = text.replaceAll("\r\n", "");
    return !rest.includes("\n") && !rest.includes("\r") ? "\r\n" : "\n";
  }
  if (text.includes("\r")) {
    return !text.includes("\n") ? "\r" : "\n";
  }
  return "\n";
}

/**
 * Convert LF-normalized textarea text back to `eol`.
 * @param {string} text
 * @param {"\r\n" | "\r" | "\n"} eol
 */
function applyLineEnding(text, eol) {
  return eol === "\n" ? text : text.replaceAll("\n", eol);
}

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
  let saving = false;
  let saveToken = 0;
  /** @type {"\r\n" | "\r" | "\n"} */
  let lineEnding = "\n";
  /** @type {number[]} */
  let pageHistory = [0];
  let nextOffset = 0;
  const normalize = handlers.normalizePath ?? normalizeRelPath;
  const isCurrentSave = (token) => token === undefined || token === saveToken;

  function syncDirty() {
    const dirty = els.editorText.value !== savedText;
    els.save.disabled = saving || !dirty;
    els.revert.disabled = !dirty;
  }

  function closeEditor() {
    saveToken += 1;
    saving = false;
    activePath = null;
    savedText = "";
    lineEnding = "\n";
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
    if (activePath !== null && !saving) {
      saveToken += 1;
      saving = true;
      syncDirty();
      handlers.onSave(
        activePath,
        applyLineEnding(els.editorText.value, lineEnding),
        saveToken,
      );
    }
  });
  els.revert.addEventListener("click", () => {
    els.editorText.value = savedText;
    els.editorError.textContent = "";
    syncDirty();
  });
  els.close.addEventListener("click", () => {
    if (handlers.onClose !== undefined) {
      handlers.onClose();
    } else {
      closeEditor();
    }
  });
  els.answerPrev.addEventListener("click", () => {
    if (pageHistory.length > 1) {
      handlers.onAnswerPage(pageHistory[pageHistory.length - 2]);
    }
  });
  els.answerNext.addEventListener("click", () => {
    handlers.onAnswerPage(nextOffset);
  });

  /** @param {string} path @param {number} index */
  function bankRow(path, index) {
    const item = doc.createElement("li");
    const name = doc.createElement("span");
    name.className = "bank-path";
    name.textContent = path;
    const editable = handlers.canEdit(path);
    const edit = rowButton(doc, "Edit", `Edit ${path}`, () =>
      handlers.onEdit(path),
    );
    if (!editable) {
      edit.disabled = true;
      edit.title = "Only banks inside the project folder can be edited.";
    }
    const extraButtons = [];
    if (!editable && handlers.onCopy !== undefined) {
      const onCopy = handlers.onCopy;
      extraButtons.push(
        rowButton(doc, "Copy into project", `Copy ${path} into project`, () =>
          onCopy(path),
        ),
      );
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
    item.append(name, edit, ...extraButtons, up, down, remove);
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
      saveToken += 1;
      saving = false;
      activePath = path;
      lineEnding = detectLineEnding(text);
      els.editorLabel.textContent = `Editing ${path}`;
      els.editorText.value = text;
      // Read back the textarea's own LF-normalized value so CRLF/CR files start clean.
      savedText = els.editorText.value;
      els.editorError.textContent = "";
      els.editor.hidden = false;
      syncDirty();
    },
    /**
     * Record `text` as the newly saved copy of `path` when it is still open.
     * @param {string} path
     * @param {string} text
     * @param {number} [token]
     */
    markSaved(path, text, token) {
      if (!isCurrentSave(token)) {
        return;
      }
      saving = false;
      if (activePath !== path) {
        syncDirty();
        return;
      }
      const normalized = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
      savedText = normalized;
      if (els.editorText.value === normalized) {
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
     * @param {number} [token]
     */
    showEditError(path, text, message, token) {
      if (!isCurrentSave(token)) {
        return;
      }
      saving = false;
      syncDirty();
      if (
        activePath !== path ||
        applyLineEnding(els.editorText.value, lineEnding) !== text
      ) {
        return;
      }
      els.editorError.textContent = message;
    },
    /** Clear the in-flight save guard when a save finishes without a reply. @param {number} [token] */
    cancelSave(token) {
      if (isCurrentSave(token)) {
        saving = false;
        syncDirty();
      }
    },
    /** Whether `token` still matches the editor's active save session. @param {number} [token] */
    isCurrentSave,
    closeEditor,
    /** Close the inline editor only when it is currently showing `path`. @param {string} path */
    closeEditorIf(path) {
      if (activePath !== null && normalize(activePath) === normalize(path)) {
        closeEditor();
      }
    },
    /** Whether `path` is currently open in the editor with unsaved edits. @param {string} path */
    isDirty(path) {
      return (
        activePath !== null &&
        normalize(activePath) === normalize(path) &&
        els.editorText.value !== savedText
      );
    },
    /** The open bank path when it has unsaved edits, else null. */
    dirtyBank() {
      return activePath !== null && els.editorText.value !== savedText
        ? activePath
        : null;
    },
    /** Show a warning beside the open bank editor. @param {string} message */
    showDirtyNotice(message) {
      els.editorError.textContent = message;
    },
    /** Show what the banks hold, or their errors. @param {BankResult} result */
    showContents(result) {
      const themes = result.themes ?? {};
      const incoming = result.answers ?? [];
      const rendered = incoming.slice(0, ANSWER_PAGE_SIZE);
      const offset = result.offset ?? 0;
      const total = result.total_answers ?? offset + incoming.length;
      const clipped = rendered.length < incoming.length;
      const end = offset + rendered.length;
      const hasMore = Boolean(result.has_more) || clipped;
      nextOffset = clipped ? end : (result.next_offset ?? end);
      if (offset === 0) {
        pageHistory = [0];
      } else {
        const priorIndex = pageHistory.lastIndexOf(offset);
        if (priorIndex !== -1) {
          pageHistory = pageHistory.slice(0, priorIndex + 1);
        } else {
          pageHistory.push(offset);
        }
      }
      const paged = total > rendered.length || offset > 0 || hasMore;
      els.answerPager.hidden = !paged;
      if (paged) {
        els.answerCount.textContent =
          rendered.length > 0
            ? `Showing ${offset + 1}-${end} of ${total}`
            : `0 of ${total}`;
        els.answerPrev.disabled = offset === 0;
        els.answerNext.disabled = !hasMore;
      }
      els.themes.replaceChildren(
        ...Object.values(themes).map((info) =>
          textItem(doc, `${info.label}: ${info.summary}`),
        ),
      );
      els.answers.replaceChildren(
        ...rendered.map((entry) => {
          // hasOwn, so a theme key such as "constructor" never reads the prototype.
          const known =
            entry.theme !== null && Object.hasOwn(themes, entry.theme);
          const themePart = known
            ? ` (${themes[/** @type {string} */ (entry.theme)].label})`
            : "";
          const ratingPart =
            typeof entry.rating === "number"
              ? ` [rating ${entry.rating}/5]`
              : "";
          const cluePart =
            typeof entry.clue === "string" && entry.clue
              ? ` - ${entry.clue}`
              : "";
          return textItem(
            doc,
            `${entry.written}${themePart}${ratingPart}${cluePart}`,
          );
        }),
      );
      els.errors.replaceChildren(
        ...(result.bank_errors ?? []).map((error) => textItem(doc, error)),
      );
      if (els.warnings !== undefined) {
        els.warnings.replaceChildren(
          ...(result.warnings ?? []).map((warning) => textItem(doc, warning)),
        );
      }
    },
  };
}
