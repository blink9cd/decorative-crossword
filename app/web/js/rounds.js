// rounds.js: the project's rounds, as the rounds list steps through them.
//
// A round is the positive whole number the backend allocated for one fill
// (`rounds/001/` is round 1); the session's `current_round` is 0 before the
// first fill. The list is kept as sorted unique numbers, so stepping back and
// forth is a neighbor lookup. Every function is pure.

/** How many digits the backend pads a round's folder name to. */
const FOLDER_DIGITS = 3;

/**
 * Whether `value` is a round number.
 * @param {unknown} value
 * @returns {value is number}
 */
function isRound(value) {
  return Number.isInteger(value) && /** @type {number} */ (value) > 0;
}

/**
 * Throw RangeError unless `round` is a round number.
 * @param {number} round
 */
function checkRound(round) {
  if (!isRound(round)) {
    throw new RangeError(`${round} is not a round number`);
  }
}

/**
 * The round numbers in `list`, sorted and unique; anything else is dropped,
 * since the list arrives over the bridge.
 * @param {unknown} list
 * @returns {number[]}
 */
export function roundNumbers(list) {
  const rounds = Array.isArray(list) ? list.filter(isRound) : [];
  return [...new Set(rounds)].sort((a, b) => a - b);
}

/**
 * `rounds` with `round` added.
 * @param {readonly number[]} rounds
 * @param {number} round
 * @returns {number[]}
 */
export function addRound(rounds, round) {
  checkRound(round);
  return roundNumbers([...rounds, round]);
}

/**
 * The round `delta` steps from `current` (-1 back, 1 forward), held at either
 * end. From 0 or a round not in the list it lands on the newest round, and
 * with no rounds at all it stays at 0.
 * @param {readonly number[]} rounds sorted, as `roundNumbers` gives them
 * @param {number} current
 * @param {number} delta
 */
export function stepRound(rounds, current, delta) {
  const index = rounds.indexOf(current);
  if (index < 0) {
    return rounds.at(-1) ?? 0;
  }
  const next = Math.min(Math.max(index + delta, 0), rounds.length - 1);
  return rounds[next];
}

/**
 * The round's folder, relative to the project folder.
 * @param {number} round
 */
export function roundFolder(round) {
  checkRound(round);
  return `rounds/${String(round).padStart(FOLDER_DIGITS, "0")}`;
}

/**
 * The round as the rounds list names it.
 * @param {number} round
 */
export function roundLabel(round) {
  return isRound(round) ? `Round ${round}` : "No round yet";
}
