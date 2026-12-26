// ui_rounds.js: the rounds bar, which steps through a project's rounds.
//
// The project's rounds arrive as the sorted numbers `rounds.js` keeps; the
// current round is the session's `current_round`, 0 before the first fill.
// Back and Forward hand the neighbor round to `onPick` (the controller then
// selects it and draws it); Show draws the current round again, with the
// Preview settings; Export saves a copy of its picture. While a run is live
// every control is off, since each one starts a run or reads a round.

import { roundLabel, stepRound } from "./rounds.js";

/**
 * @typedef {{back: HTMLButtonElement, forward: HTMLButtonElement,
 *   label: HTMLElement, show: HTMLButtonElement,
 *   exportSvg: HTMLButtonElement, exportJson?: HTMLButtonElement,
 *   reveal?: HTMLButtonElement, editGrid?: HTMLButtonElement,
 *   del?: HTMLButtonElement}} RoundElements
 * @typedef {{onPick: (round: number) => void, onShow: () => void,
 *   onExport: () => void, onExportJson?: () => void, onReveal?: () => void,
 *   onEditGrid?: () => void, onDelete?: () => void}} RoundHandlers
 */

/**
 * The bar's label: the current round and where it sits in the list.
 * @param {readonly number[]} rounds
 * @param {number} current
 */
export function roundsLabel(rounds, current) {
  const index = rounds.indexOf(current);
  if (index >= 0) {
    return `${roundLabel(current)} (${index + 1} of ${rounds.length})`;
  }
  if (rounds.length === 0) {
    return roundLabel(0);
  }
  const noun = rounds.length === 1 ? "round" : "rounds";
  return `No round shown (${rounds.length} ${noun})`;
}

/**
 * Wire the rounds bar into `els`.
 * @param {Document} _doc
 * @param {RoundElements} els
 * @param {RoundHandlers} handlers
 */
export function mountRounds(_doc, els, handlers) {
  /** @type {number[]} */
  let rounds = [];
  let current = 0;
  let busy = false;
  let hasSvg = true;

  function render() {
    const index = rounds.indexOf(current);
    const none = rounds.length === 0;
    // From a round not in the list, either step lands on the newest.
    els.back.disabled = busy || none || index === 0;
    els.forward.disabled = busy || none || index === rounds.length - 1;
    els.show.disabled = busy || index < 0;
    els.exportSvg.disabled = busy || index < 0 || !hasSvg;
    for (const btn of [els.exportJson, els.reveal, els.editGrid, els.del]) {
      if (btn !== undefined) {
        btn.disabled = busy || index < 0;
      }
    }
    els.label.textContent = roundsLabel(rounds, current);
  }

  els.back.addEventListener("click", () =>
    handlers.onPick(stepRound(rounds, current, -1)),
  );
  els.forward.addEventListener("click", () =>
    handlers.onPick(stepRound(rounds, current, 1)),
  );
  els.show.addEventListener("click", () => handlers.onShow());
  els.exportSvg.addEventListener("click", () => handlers.onExport());
  els.exportJson?.addEventListener("click", () => handlers.onExportJson?.());
  els.reveal?.addEventListener("click", () => handlers.onReveal?.());
  els.editGrid?.addEventListener("click", () => handlers.onEditGrid?.());
  els.del?.addEventListener("click", () => handlers.onDelete?.());

  return {
    /** Show the project's rounds and the current one. @param {readonly number[]} next @param {number} round */
    show(next, round) {
      rounds = [...next];
      current = round;
      render();
    },
    /** Enable or disable Export SVG to match the active view. @param {boolean} enabled */
    setExportSvgEnabled(enabled) {
      hasSvg = enabled;
      render();
    },
    /** Turn every control off while a run is live. @param {boolean} live */
    setBusy(live) {
      busy = live;
      render();
    },
  };
}
