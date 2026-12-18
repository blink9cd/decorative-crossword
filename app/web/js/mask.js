// mask.js: the mask editor's model, as the session stores it.
//
// A mask is an array of row strings in the CLI's shape.txt alphabet: "." is a
// free cell and "X" a cell that may never hold a letter. Every function here
// is pure and returns a new array, so the editor can keep the old one for
// undo; nothing mutates its input.
//
// The page never reads or writes shape.txt itself: the backend does, and its
// verdict on a mask (a ragged row, an unknown character, a wholly masked
// picture) reaches the page as `mask_errors`, in the replies to open-project
// and save-session. Only the
// two faults that stop the editor drawing a mask are judged here, by size
// (`oversizeReason`) and by row width (`raggedReason`).

/** A cell the grid may use as it likes. */
export const FREE = ".";

/** A cell that may never hold a letter. */
export const MASKED = "X";

/** The largest grid side the CLI accepts (cw_grid.MAX_SIDE). */
export const MAX_SIDE = 25;

/** How many steps the undo history keeps before dropping the oldest. */
const DEFAULT_UNDO_DEPTH = 200;

/**
 * Throw RangeError unless `size` is a whole number from 1 to MAX_SIDE.
 * @param {string} name
 * @param {number} size
 */
function checkSide(name, size) {
  if (!Number.isInteger(size) || size < 1 || size > MAX_SIDE) {
    throw new RangeError(
      `${name} must be a whole number from 1 to ${MAX_SIDE}`,
    );
  }
}

/**
 * Throw RangeError unless (row, col) is a cell of `mask`.
 * @param {readonly string[]} mask
 * @param {number} row
 * @param {number} col
 */
function checkCell(mask, row, col) {
  const inRows = Number.isInteger(row) && row >= 0 && row < mask.length;
  if (!inRows || !Number.isInteger(col) || col < 0 || col >= mask[0].length) {
    throw new RangeError(`cell ${row},${col} is off the mask`);
  }
}

/**
 * `mask` with each of `cells` set to `value` (FREE or MASKED).
 * @param {readonly string[]} mask
 * @param {ReadonlyArray<readonly [number, number]>} cells
 * @param {string} value
 * @returns {string[]}
 */
export function paintCells(mask, cells, value) {
  if (value !== FREE && value !== MASKED) {
    throw new TypeError(`a mask cell is "${FREE}" or "${MASKED}"`);
  }
  const grid = mask.map((row) => [...row]);
  for (const [row, col] of cells) {
    checkCell(mask, row, col);
    grid[row][col] = value;
  }
  return grid.map((row) => row.join(""));
}

/**
 * `mask` with the cell at (row, col) flipped between free and masked.
 * @param {readonly string[]} mask
 * @param {number} row
 * @param {number} col
 * @returns {string[]}
 */
export function toggleCell(mask, row, col) {
  checkCell(mask, row, col);
  const next = mask[row][col] === MASKED ? FREE : MASKED;
  return paintCells(mask, [[row, col]], next);
}

/**
 * `mask` cut or grown to `rows` by `cols`, anchored at its top-left cell;
 * new cells are free.
 * @param {readonly string[]} mask
 * @param {number} rows
 * @param {number} cols
 * @returns {string[]}
 */
export function resize(mask, rows, cols) {
  checkSide("rows", rows);
  checkSide("cols", cols);
  return Array.from({ length: rows }, (_, index) =>
    (mask[index] ?? "").slice(0, cols).padEnd(cols, FREE),
  );
}

/**
 * Why a picture of `rows` by `cols` is past the CLI's size cap, or null when
 * neither side passes MAX_SIDE. Rows are judged first.
 * @param {number} rows
 * @param {number} cols
 * @returns {string | null}
 */
export function oversizeReason(rows, cols) {
  if (rows > MAX_SIDE) {
    return `the picture has ${rows} rows; at most ${MAX_SIDE}`;
  }
  if (cols > MAX_SIDE) {
    return `the picture has ${cols} columns; at most ${MAX_SIDE}`;
  }
  return null;
}

/**
 * Why `mask`'s rows cannot be drawn as one grid, or null when every row is as
 * wide as the first. A ragged mask (a session.json edited by hand) is kept as
 * it is; the reason names the fix, since Columns squares it in one step.
 * @param {readonly string[]} mask
 * @returns {string | null}
 */
export function raggedReason(mask) {
  // A loop, since a huge mask would overflow a spread into Math.min.
  let narrowest = Infinity;
  let widest = 0;
  for (const row of mask) {
    narrowest = Math.min(narrowest, row.length);
    widest = Math.max(widest, row.length);
  }
  if (narrowest >= widest) {
    return null;
  }
  return (
    `the rows are ${narrowest} to ${widest} cells wide; ` +
    "press Return in Columns to give them one width"
  );
}

/**
 * Whether two masks hold the same picture.
 * @param {readonly string[]} left
 * @param {readonly string[]} right
 */
function sameMask(left, right) {
  return (
    left.length === right.length && left.every((row, i) => row === right[i])
  );
}

/**
 * An undo/redo history of masks, where one drag is one step.
 *
 * `record(before, after)` files a single change. A drag brackets its changes
 * with `beginDrag(before)` and `endDrag(after)`: only the state before the
 * drag is filed, so one undo takes the whole stroke back. A `record` made
 * while a drag is open is folded into the drag. `undo(current)` and
 * `redo(current)` return the state to show, or null when there is none; either
 * one made while a drag is open first files the drag as its own step, so a
 * Cmd-Z mid-stroke takes back exactly that stroke.
 * @param {number} [depth] how many steps are kept
 */
export function undoStack(depth = DEFAULT_UNDO_DEPTH) {
  if (!Number.isInteger(depth) || depth < 1) {
    throw new RangeError("the undo depth must be a whole number of at least 1");
  }
  /** @type {string[][]} */
  const past = [];
  /** @type {string[][]} */
  const future = [];
  /** @type {string[] | null} */
  let dragStart = null;

  /** @param {readonly string[]} before @param {readonly string[]} after */
  function file(before, after) {
    if (sameMask(before, after)) {
      return;
    }
    past.push([...before]);
    if (past.length > depth) {
      past.shift();
    }
    future.length = 0;
  }

  /**
   * File an open drag as one step ending at `after`; a no-op with none open.
   * @param {readonly string[]} after
   */
  function closeDrag(after) {
    if (dragStart !== null) {
      file(dragStart, after);
      dragStart = null;
    }
  }

  return {
    /** @param {readonly string[]} before @param {readonly string[]} after */
    record(before, after) {
      if (dragStart === null) {
        file(before, after);
      }
    },
    /** @param {readonly string[]} before */
    beginDrag(before) {
      if (dragStart === null) {
        dragStart = [...before];
      }
    },
    /** @param {readonly string[]} after */
    endDrag(after) {
      closeDrag(after);
    },
    /** @param {readonly string[]} current @returns {string[] | null} */
    undo(current) {
      closeDrag(current);
      const previous = past.pop();
      if (previous === undefined) {
        return null;
      }
      future.push([...current]);
      return previous;
    },
    /** @param {readonly string[]} current @returns {string[] | null} */
    redo(current) {
      closeDrag(current);
      const next = future.pop();
      if (next === undefined) {
        return null;
      }
      past.push([...current]);
      return next;
    },
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
  };
}
