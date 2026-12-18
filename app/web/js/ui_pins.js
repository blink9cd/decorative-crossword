// ui_pins.js: the pins panel, the app's form of `fill --feature`.
//
// A pin is chosen by answer (one the chosen banks hold: the picker reads bank
// answers and never adds one), then either placed, by direction and a start
// cell picked on the mask, or left bare for the search to place, as the CLI
// allows. The answer's own text and every pin label reach the DOM through
// textContent or an attribute, never as markup.
import { addPin, gridForm, pinLabel, removePin } from "./pins.js";

/**
 * @typedef {import("./pins.js").Pin} Pin
 * @typedef {import("./ui_banks.js").BankAnswer} BankAnswer
 * @typedef {{answer: HTMLInputElement, choices: HTMLElement,
 *   dir: HTMLSelectElement, place: HTMLButtonElement, bare: HTMLButtonElement,
 *   message: HTMLElement, list: HTMLElement}} PinElements
 * @typedef {{armPick: (chosen: (row: number, col: number) => void) => void,
 *   onChange: (pins: Pin[]) => void}} PinHandlers
 */

/**
 * The bank answer `text` names, matched as the grid holds it (case and
 * spacing aside), or an explanation of why there is none.
 * @param {readonly BankAnswer[]} answers
 * @param {string} text
 * @returns {{answer: string} | {problem: string}}
 */
export function findAnswer(answers, text) {
  const form = gridForm(text).toUpperCase();
  if (!form) {
    return { problem: "Type an answer from the chosen banks first." };
  }
  const match = answers.find(
    (entry) => gridForm(entry.answer).toUpperCase() === form,
  );
  if (match === undefined) {
    return { problem: `${form} is not an answer in the chosen banks.` };
  }
  return { answer: match.answer };
}

/**
 * Wire the pins panel into `els`.
 * @param {Document} doc
 * @param {PinElements} els
 * @param {PinHandlers} handlers
 */
export function mountPins(doc, els, handlers) {
  /** @type {BankAnswer[]} */
  let answers = [];
  /** @type {Pin[]} */
  let pins = [];
  let placing = false;

  const say = (text) => {
    els.message.textContent = text;
  };

  /** Add a pin of `answer`, placed or bare, reporting a refusal. */
  function add(answer, place) {
    placing = false;
    try {
      pins = addPin(pins, answer, place);
    } catch (error) {
      say(/** @type {Error} */ (error).message);
      return;
    }
    say("");
    showPins();
    handlers.onChange(pins);
  }

  /** The chosen answer, or null after saying why there is none. */
  function chosen() {
    const found = findAnswer(answers, els.answer.value);
    if ("problem" in found) {
      say(found.problem);
      return null;
    }
    return found.answer;
  }

  els.place.addEventListener("click", () => {
    const answer = chosen();
    if (answer === null) {
      return;
    }
    const dir = els.dir.value;
    placing = true;
    say(`Choose the start cell for ${answer}, ${dir}. Escape cancels.`);
    handlers.armPick((row, col) => add(answer, { row, col, dir }));
  });
  els.bare.addEventListener("click", () => {
    const answer = chosen();
    if (answer !== null) {
      add(answer, null);
    }
  });

  function showPins() {
    els.list.replaceChildren(
      ...pins.map((pin, index) => {
        const item = doc.createElement("li");
        const label = doc.createElement("span");
        label.textContent = pinLabel(pin);
        const remove = doc.createElement("button");
        remove.type = "button";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", `Remove ${pin.answer}`);
        remove.addEventListener("click", () => {
          pins = removePin(pins, index);
          showPins();
          handlers.onChange(pins);
        });
        item.append(label, remove);
        return item;
      }),
    );
  }

  return {
    /** Offer the banks' answers. @param {readonly BankAnswer[]} next */
    setAnswers(next) {
      answers = [...next];
      els.choices.replaceChildren(
        ...answers.map((entry) => {
          const option = doc.createElement("option");
          option.value = entry.answer;
          return option;
        }),
      );
    },
    /** Show a loaded session's pins. @param {readonly Pin[]} next */
    setPins(next) {
      pins = [...next];
      placing = false;
      say("");
      showPins();
    },
    /** Say a start-cell choice was dropped; true when one was pending. */
    cancelPlacement() {
      if (!placing) {
        return false;
      }
      placing = false;
      say("Placement canceled.");
      return true;
    },
  };
}
