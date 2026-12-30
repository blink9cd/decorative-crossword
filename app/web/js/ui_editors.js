// ui_editors.js: inline plain-text list editor, source grid editor, and
// chunked full-report viewer. All dynamic text enters the DOM via textContent
// or input values only.

/**
 * Mount the inline plain-text list editor inside Settings.
 * @param {Document} _doc
 * @param {{panel: HTMLElement, label: HTMLElement, path: HTMLInputElement,
 *   text: HTMLTextAreaElement, error: HTMLElement, save: HTMLButtonElement,
 *   revert: HTMLButtonElement, close: HTMLButtonElement}} els
 * @param {{onSave: (req: {section: string, key: string, path: string,
 *   text: string, create: boolean}, token: number) => Promise<boolean>,
 *   onClose?: () => void}} handlers
 */
export function mountListEditor(_doc, els, handlers) {
  /** @type {{section: string, key: string, create: boolean} | null} */
  let active = null;
  let savedText = "";
  let token = 0;
  let saving = false;

  function close() {
    token += 1;
    saving = false;
    els.save.disabled = false;
    active = null;
    savedText = "";
    els.panel.hidden = true;
    els.label.textContent = "Edit list";
    els.path.value = "";
    els.path.disabled = false;
    els.text.value = "";
    els.error.textContent = "";
  }

  els.revert.addEventListener("click", () => {
    els.text.value = savedText;
    els.error.textContent = "";
  });
  els.close.addEventListener("click", () => {
    if (handlers.onClose !== undefined) {
      handlers.onClose();
    } else {
      close();
    }
  });
  els.save.addEventListener("click", async () => {
    if (active === null || saving) {
      return;
    }
    const targetPath = els.path.value.trim();
    if (!targetPath) {
      els.error.textContent =
        "Enter a list filename (.txt, .lst, .dict, .words, or .csv).";
      return;
    }
    const startToken = token;
    saving = true;
    els.save.disabled = true;
    els.error.textContent = "";
    let ok;
    try {
      ok = await handlers.onSave(
        {
          section: active.section,
          key: active.key,
          path: targetPath,
          text: els.text.value,
          create: active.create,
        },
        startToken,
      );
    } finally {
      if (startToken === token) {
        saving = false;
        els.save.disabled = false;
      }
    }
    if (ok && startToken === token) {
      close();
    }
  });

  return {
    /** Whether the editor is open with unsaved edits. */
    isDirty() {
      return active !== null && els.text.value !== savedText;
    },
    /** Open for creating a new project-local list file. */
    openNew(section, key, suggestedPath) {
      token += 1;
      saving = false;
      els.save.disabled = false;
      active = { section, key, create: true };
      savedText = "";
      els.label.textContent = "New plain-text list";
      els.path.value = suggestedPath;
      els.path.disabled = false;
      els.text.value = "";
      els.error.textContent = "";
      els.panel.hidden = false;
    },
    /** Open for editing an existing project-local list file. */
    openExisting(section, key, path, text) {
      token += 1;
      saving = false;
      els.save.disabled = false;
      active = { section, key, create: false };
      els.label.textContent = `Editing ${path}`;
      els.path.value = path;
      els.path.disabled = true;
      els.text.value = text;
      savedText = els.text.value;
      els.error.textContent = "";
      els.panel.hidden = false;
    },
    /**
     * Display an error message inside the list editor unless `expectedToken`
     * is stale (no longer matches the open session).
     * @param {string} message
     * @param {number} expectedToken
     */
    showError(message, expectedToken) {
      if (expectedToken !== token) {
        return;
      }
      els.error.textContent = message;
    },
    /**
     * Whether `expectedToken` still matches the open list-editor session.
     * @param {number} expectedToken
     */
    isCurrent(expectedToken) {
      return expectedToken === token;
    },
    close,
  };
}

/**
 * Mount the interactive round `grid_source.json` cell editor (highlights strays).
 * @param {Document} doc
 * @param {{panel: HTMLElement, label: HTMLElement, cells: HTMLElement,
 *   error: HTMLElement, save: HTMLButtonElement, close: HTMLButtonElement}} els
 * @param {{onSave: (round: number, rows: string[], sha256: string, token: number) => Promise<boolean>,
 *   onClose?: () => void}} handlers
 */
export function mountGridEditor(doc, els, handlers) {
  /** @type {{round: number, rows: string[], sha256: string} | null} */
  let state = null;
  let token = 0;
  let saving = false;

  function close() {
    token += 1;
    saving = false;
    els.save.disabled = false;
    state = null;
    els.panel.hidden = true;
    els.cells.replaceChildren();
    els.error.textContent = "";
  }

  /** @param {number} row @param {number} col @param {string} raw */
  function updateCell(row, col, raw) {
    if (state === null) {
      return;
    }
    const ch = [...raw.trim().toUpperCase()].at(-1) || ".";
    const chars = [...state.rows[row]];
    chars[col] = ch;
    state.rows[row] = chars.join("");
  }

  els.close.addEventListener("click", () => {
    if (handlers.onClose !== undefined) {
      handlers.onClose();
    } else {
      close();
    }
  });
  els.save.addEventListener("click", async () => {
    if (state === null || saving) {
      return;
    }
    const startToken = token;
    saving = true;
    els.save.disabled = true;
    els.error.textContent = "";
    let ok;
    try {
      ok = await handlers.onSave(
        state.round,
        state.rows,
        state.sha256,
        startToken,
      );
    } finally {
      if (startToken === token) {
        saving = false;
        els.save.disabled = false;
      }
    }
    if (ok && startToken === token) {
      close();
    }
  });

  return {
    /** Populate and display the editor for `round`. */
    open(round, rows, strays, sha256) {
      token += 1;
      saving = false;
      els.save.disabled = false;
      state = { round, rows: [...rows], sha256 };
      const straySet = new Set(strays.map(([r, c]) => `${r},${c}`));
      const cols = rows[0]?.length ?? 0;
      els.label.textContent = `Editing source grid from Round ${round} (saves as a new round)`;
      els.cells.style.setProperty("--cols", String(cols));
      const inputs = [];
      for (let r = 0; r < rows.length; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          const input = doc.createElement("input");
          input.type = "text";
          input.maxLength = 1;
          input.className = "grid-cell-input";
          input.dataset.row = String(r);
          input.dataset.col = String(c);
          input.value = rows[r][c];
          input.setAttribute(
            "aria-label",
            `row ${r + 1}, column ${c + 1}${straySet.has(`${r},${c}`) ? ", stray letter" : ""}`,
          );
          if (straySet.has(`${r},${c}`)) {
            input.classList.add("stray");
          }
          input.addEventListener("input", () => updateCell(r, c, input.value));
          inputs.push(input);
        }
      }
      els.cells.replaceChildren(...inputs);
      els.error.textContent = "";
      els.panel.hidden = false;
    },
    /**
     * Display an error message inside the grid editor unless `expectedToken`
     * is stale (no longer matches the open session).
     * @param {string} message
     * @param {number} expectedToken
     */
    showError(message, expectedToken) {
      if (expectedToken !== token) {
        return;
      }
      els.error.textContent = message;
    },
    /**
     * Whether `expectedToken` still matches the open grid-editor session.
     * @param {number} expectedToken
     */
    isCurrent(expectedToken) {
      return expectedToken === token;
    },
    close,
  };
}

/**
 * Mount the chunked full-report viewer panel.
 * @param {Document} _doc
 * @param {{panel: HTMLElement, info: HTMLElement, prev: HTMLButtonElement,
 *   next: HTMLButtonElement, close: HTMLButtonElement, text: HTMLElement}} els
 * @param {{loadChunk: (offset: number, sha256: string | undefined) => Promise<any>,
 *   onError?: (message: string) => void}} handlers
 */
export function mountReportViewer(_doc, els, handlers) {
  /** @type {number[]} */
  let history = [0];
  let nextOffset = 0;
  /** @type {string | undefined} */
  let sha256;
  let requestToken = 0;

  function close() {
    requestToken += 1;
    els.panel.hidden = true;
    els.text.textContent = "";
    els.info.textContent = "";
    history = [0];
    nextOffset = 0;
    sha256 = undefined;
  }

  async function load(offset) {
    requestToken += 1;
    const token = requestToken;
    const reply = await handlers.loadChunk(
      offset,
      offset === 0 ? undefined : sha256,
    );
    if (reply === null || token !== requestToken) {
      return;
    }
    if (typeof reply.error === "string") {
      handlers.onError?.(reply.error);
      return;
    }
    const text = reply.text ?? "";
    sha256 = typeof reply.sha256 === "string" ? reply.sha256 : sha256;
    nextOffset = reply.next_offset ?? offset + text.length;
    if (offset === 0) {
      history = [0];
    } else {
      const idx = history.lastIndexOf(offset);
      history = idx >= 0 ? history.slice(0, idx + 1) : [...history, offset];
    }
    const total = reply.total_chars ?? offset + text.length;
    els.text.textContent = text;
    els.info.textContent =
      total === 0
        ? "Empty report"
        : `Showing characters ${offset + 1}-${nextOffset} of ${total}`;
    els.prev.disabled = offset === 0;
    els.next.disabled = reply.done !== false;
    els.panel.hidden = false;
  }

  els.prev.addEventListener("click", () => {
    if (history.length > 1) {
      load(history[history.length - 2]);
    }
  });
  els.next.addEventListener("click", () => load(nextOffset));
  els.close.addEventListener("click", close);

  return {
    open: () => load(0),
    close,
  };
}
