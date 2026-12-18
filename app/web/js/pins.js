// pins.js: the session's pinned answers, the app's form of `fill --feature`.
//
// A pin is `{answer, row, col, dir}`. A placed pin has a 0-based start cell and
// a direction ("across" or "down"), as `--feature ANSWER@ROW,COL,DIR` writes
// it; a bare pin has all three null and lets the search choose, as
// `--feature ANSWER` does. Every function is pure and returns a new list.
//
// Only what the CLI's grammar decides without a bank is checked here (a pin
// names an answer, a place is a whole cell and a direction, no answer twice);
// whether a pin fits the mask or agrees with another is the backend's
// refusal to report.

/** The directions a pin may run, spelled as the CLI spells them. */
export const DIRECTIONS = Object.freeze(["across", "down"]);

/**
 * @typedef {{answer: string, row: number | null, col: number | null,
 *   dir: string | null}} Pin
 * @typedef {{row: number, col: number, dir: string}} Place
 */

/**
 * `text` closed up as the grid holds it: whitespace, hyphens, and apostrophes
 * removed, case kept (the CLI's `cw_answer.grid_form`).
 * @param {string} text
 */
export function gridForm(text) {
  return text.replace(/[\s'-]/g, "");
}

/**
 * Throw RangeError unless `place` is a whole cell and a direction.
 * @param {Place} place
 */
function checkPlace(place) {
  const whole = (n) => Number.isInteger(n) && n >= 0;
  if (!whole(place.row) || !whole(place.col)) {
    throw new RangeError("a pin's row and column are whole numbers from 0");
  }
  if (!DIRECTIONS.includes(place.dir)) {
    throw new RangeError(`a pin runs ${DIRECTIONS.join(" or ")}`);
  }
}

/**
 * Throw RangeError unless `index` names a pin of `pins`.
 * @param {readonly Pin[]} pins
 * @param {number} index
 */
function checkIndex(pins, index) {
  if (!Number.isInteger(index) || index < 0 || index >= pins.length) {
    throw new RangeError(`there is no pin ${index}`);
  }
}

/**
 * A pin of `answer` at `place`, or bare when `place` is null.
 * @param {string} answer
 * @param {Place | null} place
 * @returns {Pin}
 */
function makePin(answer, place) {
  if (place === null) {
    return { answer, row: null, col: null, dir: null };
  }
  checkPlace(place);
  return { answer, row: place.row, col: place.col, dir: place.dir };
}

/**
 * `pins` with a pin of `answer` added, placed at `place` or bare.
 * @param {readonly Pin[]} pins
 * @param {string} answer
 * @param {Place | null} [place]
 * @returns {Pin[]}
 */
export function addPin(pins, answer, place = null) {
  if (typeof answer !== "string") {
    throw new TypeError("a pin's answer is text");
  }
  const form = gridForm(answer);
  if (!form) {
    throw new RangeError(`"${answer}" names no answer`);
  }
  if (pins.some((pin) => gridForm(pin.answer) === form)) {
    throw new RangeError(`${form} is already pinned; a grid holds it once`);
  }
  return [...pins, makePin(answer, place)];
}

/**
 * `pins` without pin `index`.
 * @param {readonly Pin[]} pins
 * @param {number} index
 * @returns {Pin[]}
 */
export function removePin(pins, index) {
  checkIndex(pins, index);
  return pins.filter((_, i) => i !== index);
}

/**
 * A pin as a person reads it; rows and columns count from 1, as the editor's
 * cell labels do (the session itself stays 0-based, as the CLI is).
 * @param {Pin} pin
 */
export function pinLabel(pin) {
  if (pin.row === null || pin.col === null) {
    return `${pin.answer}, anywhere`;
  }
  return `${pin.answer}, row ${pin.row + 1}, column ${pin.col + 1}, ${pin.dir}`;
}

/**
 * The 0-based cells a placed pin's answer covers, in order; none for a bare pin.
 * @param {Pin} pin
 * @returns {Array<[number, number]>}
 */
export function pinCells(pin) {
  const { row, col } = pin;
  if (row === null || col === null) {
    return [];
  }
  const down = pin.dir === "down";
  return [...gridForm(pin.answer)].map((_, step) =>
    down ? [row + step, col] : [row, col + step],
  );
}
