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
 *   text: string, create: boolean}) => Promise<boolean>}} handlers
 */
export function mountListEditor(_doc, els, handlers) {
  /** @type {{section: string, key: string, create: boolean} | null} */
  let active = null;
  let savedText = "";

  function close() {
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
  els.close.addEventListener("click", close);
  els.save.addEventListener("click", async () => {
    if (active === null) {
      return;
    }
    const targetPath = els.path.value.trim();
    if (!targetPath) {
      els.error.textContent =
        "Enter a list filename (.txt, .lst, .dict, .words, or .csv).";
      return;
    }
    els.error.textContent = "";
    const ok = await handlers.onSave({
      section: active.section,
      key: active.key,
      path: targetPath,
      text: els.text.value,
      create: active.create,
    });
    if (ok) {
      close();
    }
  });

  return {
    /** Open for creating a new project-local list file. */
    openNew(section, key, suggestedPath) {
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
      active = { section, key, create: false };
      els.label.textContent = `Editing ${path}`;
      els.path.value = path;
      els.path.disabled = true;
      els.text.value = text;
      savedText = els.text.value;
      els.error.textContent = "";
      els.panel.hidden = false;
    },
    /** Display an error message inside the list editor. */
    showError(message) {
      els.error.textContent = message;
    },
    close,
  };
}

/**
 * Mount the interactive round `grid_source.json` cell editor (highlights strays).
 * @param {Document} doc
 * @param {{panel: HTMLElement, label: HTMLElement, cells: HTMLElement,
 *   error: HTMLElement, save: HTMLButtonElement, close: HTMLButtonElement}} els
 * @param {{onSave: (round: number, rows: string[], sha256: string) => Promise<boolean>}} handlers
 */
export function mountGridEditor(doc, els, handlers) {
  /** @type {{round: number, rows: string[], sha256: string} | null} */
  let state = null;

  function close() {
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
    const ch = raw.trim().toUpperCase().slice(-1) || ".";
    const chars = [...state.rows[row]];
    chars[col] = ch;
    state.rows[row] = chars.join("");
  }

  els.close.addEventListener("click", close);
  els.save.addEventListener("click", async () => {
    if (state === null) {
      return;
    }
    els.error.textContent = "";
    const ok = await handlers.onSave(state.round, state.rows, state.sha256);
    if (ok) {
      close();
    }
  });

  return {
    /** Populate and display the editor for `round`. */
    open(round, rows, strays, sha256) {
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
    showError(message) {
      els.error.textContent = message;
    },
    close,
  };
}

/**
 * Mount the chunked full-report viewer panel.
 * @param {Document} _doc
 * @param {{panel: HTMLElement, info: HTMLElement, prev: HTMLButtonElement,
 *   next: HTMLButtonElement, close: HTMLButtonElement, text: HTMLElement}} els
 * @param {{loadChunk: (offset: number, sha256: string | undefined) => Promise<any>}} handlers
 */
export function mountReportViewer(_doc, els, handlers) {
  /** @type {number[]} */
  let history = [0];
  let nextOffset = 0;
  /** @type {string | undefined} */
  let sha256;

  function close() {
    els.panel.hidden = true;
    els.text.textContent = "";
    els.info.textContent = "";
    history = [0];
    nextOffset = 0;
    sha256 = undefined;
  }

  async function load(offset) {
    const reply = await handlers.loadChunk(
      offset,
      offset === 0 ? undefined : sha256,
    );
    if (reply === null) {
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
