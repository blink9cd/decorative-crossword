// overlay.js: the cells the marked-cells grid outlines beside a round's SVG.
//
// `overlayFromReply` reads the structured fields of one backend reply (the
// envelope's `reply`, not the Swift message around it) and returns one entry
// per cell to mark:
//
// - fill: each `missed[].cells` cell as "missed", each `strays` cell as "stray";
// - gaps: each `gaps[].cells` cell as "gap";
// - shade: each `found[].cells` cell as "shade";
// - pins: the cells of every placed pin in the `pins` argument, as "pin".
//
// Pins come from the session, never from the reply: the reply's `featured`
// list says where the search put each featured answer, while a pin overlay
// shows where the operator asked for one, which is what the editor edits.
// A refusal (exit 2) has an empty `result`, so it draws only the pins.
//
// The reply crosses the bridge as data, so any field that is not the shape the
// contract names is skipped rather than drawn, a cell at or past the grid's
// largest side (MAX_SIDE) too, so a bad reply cannot size a huge grid, and a
// cell is listed once per kind however many groups name it.

import { MAX_SIDE } from "./mask.js";
import { pinCells } from "./pins.js";

/**
 * @typedef {{row: number, col: number, kind: string}} OverlayCell
 * @typedef {import("./pins.js").Pin} Pin
 */

/**
 * Whether `cell` is a `[row, col]` pair of whole numbers from 0.
 * @param {unknown} cell
 * @returns {cell is [number, number]}
 */
function isCell(cell) {
  return (
    Array.isArray(cell) &&
    cell.length === 2 &&
    cell.every((n) => Number.isInteger(n) && n >= 0 && n < MAX_SIDE)
  );
}

/**
 * `value` when it is an array, else an empty one.
 * @param {unknown} value
 * @returns {unknown[]}
 */
function listOf(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * The `cells` of each group object in `groups`, flattened.
 * @param {unknown} groups
 * @returns {unknown[]}
 */
function groupCells(groups) {
  return listOf(groups).flatMap((group) =>
    group !== null && typeof group === "object"
      ? listOf(/** @type {{cells?: unknown}} */ (group).cells)
      : [],
  );
}

/**
 * The overlay entries for one backend reply, plus the session's placed pins.
 * @param {any} reply the backend envelope: `{action, exit, result, ...}`
 * @param {readonly Pin[]} [pins] the session's pins
 * @returns {OverlayCell[]}
 */
export function overlayFromReply(reply, pins = []) {
  const result = reply?.result ?? {};
  /** @type {Array<[string, unknown[]]>} */
  const sources = [
    ["missed", groupCells(result.missed)],
    ["stray", listOf(result.strays)],
    ["gap", groupCells(result.gaps)],
    ["shade", groupCells(result.found)],
    ["pin", pins.flatMap(pinCells)],
  ];
  const seen = new Set();
  /** @type {OverlayCell[]} */
  const entries = [];
  for (const [kind, cells] of sources) {
    for (const cell of cells.filter(isCell)) {
      const key = `${kind}:${cell[0]},${cell[1]}`;
      if (!seen.has(key)) {
        seen.add(key);
        entries.push({ row: cell[0], col: cell[1], kind });
      }
    }
  }
  return entries;
}
