// ui_mask.js: the mask editor, a grid of cell buttons over the mask model.
//
// Each cell is a <button> labeled for a screen reader ("row 3, column 5,
// free"; 1-based in labels, 0-based in data attributes and the session). The
// grid keeps one cell in the tab order and moves it with the arrow keys
// (a roving tabindex), so Tab leaves the grid in one step.
//
// Pointer: pressing a cell switches it, and dragging paints every cell the
// pointer crosses with the value the first cell took; one drag is one undo
// step (mask.js `beginDrag`/`endDrag`). Keyboard: Space or Enter on the
// focused cell switches it. A button's activation from the keyboard or an
// assistive tool arrives as a click with `detail` 0; a mouse click arrives
// with `detail` 1 after the pointerdown that already acted, so only the
// former is acted on.
//
// When a pin is being placed, `armPick` turns the next cell activation into
// a choice of start cell instead of an edit.
//
// A mask past MAX_SIDE on either side (a session.json edited by hand, or a
// shared folder's) is kept but not drawn: it builds no cells, so a huge one
// cannot freeze the page, and its problem list says why. A ragged mask, whose
// rows are not all one width, is kept undrawn the same way, since a grid of
// cells would put a short row's cells in the wrong columns. The size fields
// still show its size (the widest row for Columns), and setting them, or
// pressing Enter in either, cuts or squares it to one that draws.
import {
  FREE,
  MASKED,
  MAX_SIDE,
  oversizeReason,
  paintCells,
  raggedReason,
  resize,
  toggleCell,
  undoStack,
} from "./mask.js";
import { gridForm, pinCells } from "./pins.js";

/** Arrow keys as [row step, column step]. */
const ARROWS = Object.freeze({
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
});

/** Elements whose own Cmd-Z (text undo) the editor must not take over. */
const TEXT_FIELDS = new Set(["INPUT", "SELECT", "TEXTAREA"]);

/**
 * @typedef {import("./pins.js").Pin} Pin
 * @typedef {{grid: HTMLElement, rows: HTMLInputElement,
 *   cols: HTMLInputElement, undo: HTMLButtonElement,
 *   redo: HTMLButtonElement, clear?: HTMLButtonElement,
 *   importMask?: HTMLButtonElement, hint: HTMLElement,
 *   errors: HTMLElement}} MaskElements
 * @typedef {{line: number | null, reason: string}} MaskProblem
 */

/**
 * A cell's accessible name, 1-based as people count.
 * @param {number} row
 * @param {number} col
 * @param {string} value FREE or MASKED
 * @param {string} letter the pinned letter on the cell, or ""
 */
export function cellLabel(row, col, value, letter) {
  const state = value === MASKED ? "forbidden" : "free";
  const pinned = letter ? `, pinned ${letter}` : "";
  return `row ${row + 1}, column ${col + 1}, ${state}${pinned}`;
}

/**
 * The letter each placed pin puts on each cell, keyed "row,col"; where two
 * pins cross, the first one listed shows.
 * @param {readonly Pin[]} pins
 * @returns {Map<string, string>}
 */
export function pinLetters(pins) {
  const letters = new Map();
  for (const pin of pins) {
    const text = [...gridForm(pin.answer)];
    pinCells(pin).forEach(([row, col], step) => {
      const key = `${row},${col}`;
      if (!letters.has(key)) {
        letters.set(key, text[step]);
      }
    });
  }
  return letters;
}

/**
 * The 0-based [row, col] of a cell button, or null for anything else.
 * @param {EventTarget | null} target
 * @returns {[number, number] | null}
 */
function cellOf(target) {
  // Every event here comes from the grid or one of its cell buttons.
  const element = /** @type {HTMLElement} */ (target);
  if (element.dataset.row === undefined) {
    return null;
  }
  return [Number(element.dataset.row), Number(element.dataset.col)];
}

/**
 * A whole side from a size field, or null when it is not 1 to MAX_SIDE.
 * @param {HTMLInputElement} field
 */
function sideFrom(field) {
  const value = Number(field.value);
  const whole = field.value !== "" && Number.isInteger(value);
  return whole && value >= 1 && value <= MAX_SIDE ? value : null;
}

/**
 * The widest row's length; a loop, since a huge mask would overflow the
 * argument list of a spread into Math.max.
 * @param {readonly string[]} mask
 */
function widestRow(mask) {
  let widest = 0;
  for (const row of mask) {
    widest = Math.max(widest, row.length);
  }
  return widest;
}

/**
 * Wire the mask editor into `els`; `onChange(mask)` hears every edit.
 * @param {Document} doc
 * @param {MaskElements} els
 * @param {(mask: string[]) => void} onChange
 * @param {{onImport?: () => void}} [options]
 */
export function mountMaskEditor(doc, els, onChange, options = {}) {
  // The limit lives in mask.js alone, never restated in the markup.
  els.rows.max = String(MAX_SIDE);
  els.cols.max = String(MAX_SIDE);
  /** @type {string[]} */
  let mask = [];
  /** @type {Map<string, string>} */
  let letters = new Map();
  let history = undoStack();
  let focus = [0, 0];
  /** @type {{value: string} | null} */
  let stroke = null;
  /** @type {((row: number, col: number) => void) | null} */
  let picker = null;
  /** @type {string | null} why the mask cannot be drawn, or null when it draws */
  let undrawable = null;
  /** @type {string | null} inline error when Rows or Columns holds an invalid value */
  let sizeError = null;
  /** @type {readonly MaskProblem[]} the backend's last list */
  let reported = [];

  const width = () => (mask.length > 0 ? mask[0].length : 0);
  const button = ([row, col]) =>
    /** @type {HTMLButtonElement | null} */ (
      els.grid.querySelector(`[data-row="${row}"][data-col="${col}"]`)
    );

  function paint() {
    for (const cell of /** @type {HTMLCollectionOf<HTMLElement>} */ (
      els.grid.children
    )) {
      const [row, col] = /** @type {[number, number]} */ (cellOf(cell));
      const letter = letters.get(`${row},${col}`) ?? "";
      cell.classList.toggle("masked", mask[row][col] === MASKED);
      cell.textContent = letter;
      cell.setAttribute(
        "aria-label",
        cellLabel(row, col, mask[row][col], letter),
      );
      cell.tabIndex = row === focus[0] && col === focus[1] ? 0 : -1;
    }
    els.undo.disabled = !history.canUndo();
    els.redo.disabled = !history.canRedo();
    if (els.clear !== undefined) {
      els.clear.disabled = mask.length === 0;
    }
  }

  /**
   * The width the Columns field shows and a resize is judged against: the
   * widest row, since a ragged mask's first row may be narrower than the
   * rest, and a cut to the first row's width must still count as a change.
   */
  const sideCols = () => widestRow(mask);

  /** List the reason the mask is not drawn while there is one, else the backend's list. */
  function showErrors() {
    const problems =
      undrawable !== null
        ? [{ line: null, reason: undrawable }]
        : sizeError !== null
          ? [{ line: null, reason: sizeError }, ...reported]
          : reported;
    const items = problems.map((problem) => {
      const item = doc.createElement("li");
      item.textContent =
        problem.line === null
          ? problem.reason
          : `line ${problem.line}: ${problem.reason}`;
      return item;
    });
    els.errors.replaceChildren(...items);
  }

  function build() {
    undrawable =
      oversizeReason(mask.length, widestRow(mask)) ?? raggedReason(mask);
    const drawn = undrawable === null ? mask.length : 0;
    const cells = [];
    for (let row = 0; row < drawn; row += 1) {
      for (let col = 0; col < width(); col += 1) {
        const cell = doc.createElement("button");
        cell.type = "button";
        cell.className = "cell";
        cell.dataset.row = String(row);
        cell.dataset.col = String(col);
        cells.push(cell);
      }
    }
    els.grid.replaceChildren(...cells);
    els.grid.style.setProperty("--cols", String(drawn > 0 ? width() : 0));
    els.hint.hidden = mask.length > 0;
    els.rows.value = mask.length > 0 ? String(mask.length) : "";
    els.cols.value = mask.length > 0 ? String(sideCols()) : "";
    focus = [
      Math.min(focus[0], Math.max(mask.length - 1, 0)),
      Math.min(focus[1], Math.max(width() - 1, 0)),
    ];
    showErrors();
    paint();
  }

  /** Show `next` and report it; rebuild the cells when the size changed. */
  function show(next) {
    // Rebuild on any change of size, judged by the row count and every row's
    // width, so a ragged or too-big mask is re-judged both when it is left and
    // when undo or redo brings it back, even when squaring it kept its widest
    // row.
    const reshaped =
      next.length !== mask.length ||
      next.some((row, index) => row.length !== mask[index].length);
    mask = next;
    if (reshaped) {
      build();
    } else {
      paint();
    }
    onChange(mask);
  }

  /** A single undoable edit. */
  function edit(next) {
    history.record(mask, next);
    show(next);
  }

  function pick([row, col]) {
    const chosen = /** @type {(row: number, col: number) => void} */ (picker);
    picker = null;
    els.grid.classList.remove("picking");
    chosen(row, col);
  }

  function moveFocus(at) {
    focus = at;
    paint();
    /** @type {HTMLButtonElement} */ (button(at)).focus();
  }

  function paintStroke([row, col]) {
    const value = /** @type {{value: string}} */ (stroke).value;
    if (mask[row][col] !== value) {
      show(paintCells(mask, [[row, col]], value));
    }
  }

  function endStroke() {
    if (stroke !== null) {
      stroke = null;
      history.endDrag(mask);
      paint();
    }
  }

  els.grid.addEventListener("pointerdown", (event) => {
    const at = cellOf(event.target);
    if (at === null || event.button !== 0) {
      return;
    }
    // A touch pointer is captured by the cell it pressed; release it so the
    // cells it crosses hear pointerover, as a mouse's do.
    const target = /** @type {HTMLElement} */ (event.target);
    if (target.hasPointerCapture?.(event.pointerId)) {
      target.releasePointerCapture(event.pointerId);
    }
    event.preventDefault();
    moveFocus(at);
    if (picker !== null) {
      pick(at);
      return;
    }
    stroke = { value: mask[at[0]][at[1]] === MASKED ? FREE : MASKED };
    history.beginDrag(mask);
    paintStroke(at);
  });
  els.grid.addEventListener("pointerover", (event) => {
    const at = cellOf(event.target);
    if (stroke !== null && at !== null) {
      paintStroke(at);
    }
  });
  doc.addEventListener("pointerup", endStroke);
  doc.addEventListener("pointercancel", endStroke);

  els.grid.addEventListener("click", (event) => {
    const at = cellOf(event.target);
    if (event.detail !== 0 || at === null) {
      return;
    }
    focus = at;
    if (picker !== null) {
      pick(at);
    } else {
      edit(toggleCell(mask, at[0], at[1]));
    }
  });

  els.grid.addEventListener("keydown", (event) => {
    const step = ARROWS[event.key];
    const at = cellOf(event.target);
    if (step === undefined || at === null) {
      return;
    }
    event.preventDefault();
    const clamp = (n, size) => Math.min(Math.max(n, 0), size - 1);
    moveFocus([
      clamp(at[0] + step[0], mask.length),
      clamp(at[1] + step[1], width()),
    ]);
  });

  function resizeFromFields() {
    const rows = sideFrom(els.rows);
    const cols = sideFrom(els.cols);
    const badRows = els.rows.value !== "" && rows === null;
    const badCols = els.cols.value !== "" && cols === null;
    if (badRows || badCols) {
      sizeError = `Rows and columns must be whole numbers from 1 to ${MAX_SIDE}.`;
      showErrors();
      return;
    }
    if (sizeError !== null) {
      sizeError = null;
      showErrors();
    }
    // Judged against every row, not the widest one Columns shows, so the
    // value already shown still squares a ragged mask.
    if (
      rows !== null &&
      cols !== null &&
      (rows !== mask.length || mask.some((row) => row.length !== cols))
    ) {
      edit(resize(mask, rows, cols));
    }
  }
  for (const field of [els.rows, els.cols]) {
    field.addEventListener("change", resizeFromFields);
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        resizeFromFields();
      }
    });
  }

  function step(direction) {
    endStroke();
    const next = direction === "undo" ? history.undo(mask) : history.redo(mask);
    if (next !== null) {
      show(next);
    }
  }
  els.undo.addEventListener("click", () => step("undo"));
  els.redo.addEventListener("click", () => step("redo"));
  els.clear?.addEventListener("click", () => {
    if (mask.length > 0) {
      edit([]);
    }
  });
  els.importMask?.addEventListener("click", () => options.onImport?.());

  return {
    /** Show a loaded mask, with a fresh undo history. @param {readonly string[]} next */
    setMask(next) {
      history = undoStack();
      stroke = null;
      sizeError = null;
      // A pick armed for the old mask (another project's, perhaps) must not
      // land on this one.
      picker = null;
      els.grid.classList.remove("picking");
      focus = [0, 0];
      mask = [...next];
      build();
    },
    /** Replace the mask as an undoable edit (used by Import mask). @param {readonly string[]} next */
    importMask(next) {
      picker = null;
      sizeError = null;
      els.grid.classList.remove("picking");
      edit([...next]);
    },
    /** Whether a drawable mask grid is currently shown. */
    hasGrid() {
      return undrawable === null && mask.length > 0;
    },
    /** Put each placed pin's letters on its cells. @param {readonly Pin[]} pins */
    setPins(pins) {
      letters = pinLetters(pins);
      paint();
    },
    /** List the mask's problems as the backend found them. @param {readonly MaskProblem[]} problems */
    setErrors(problems) {
      reported = problems;
      showErrors();
    },
    /** Make the next cell activation a start-cell choice. @param {(row: number, col: number) => void} chosen */
    armPick(chosen) {
      picker = chosen;
      els.grid.classList.add("picking");
      // Put the keyboard on the grid, so arrows and Space choose the cell.
      /** @type {HTMLElement | null} */ (
        els.grid.querySelector('[tabindex="0"]')
      )?.focus();
    },
    /** Drop a pending start-cell choice; true when there was one. */
    cancelPick() {
      const armed = picker !== null;
      picker = null;
      els.grid.classList.remove("picking");
      return armed;
    },
    /**
     * Cmd-Z undoes and Shift-Cmd-Z redoes (Ctrl on other systems), except in a
     * text field, which keeps its own undo. True when the key was taken.
     * @param {KeyboardEvent} event
     */
    handleShortcut(event) {
      const target = /** @type {HTMLElement} */ (event.target);
      const chord = event.metaKey || event.ctrlKey;
      if (
        !chord ||
        event.key.toLowerCase() !== "z" ||
        TEXT_FIELDS.has(target.tagName)
      ) {
        return false;
      }
      event.preventDefault();
      step(event.shiftKey ? "redo" : "undo");
      return true;
    },
  };
}
