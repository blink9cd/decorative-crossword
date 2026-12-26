// settings.js: the tables of settings the Settings panel draws, and their
// checks: `fill` above all, then the `gaps`, `shade`, and `preview` runs.
//
// One entry per key of the session's `fill` object, in the order the panel
// shows them, split into two groups: "common" (seed, blocked range,
// themes, time budget, symmetry, prefer) and "more" (look-ahead, max steps,
// two-letter cap, island letters, phrases, excluded terms, absorb entries,
// empty blocks). `rows` and `cols` sit in "more" too: the mask sets the
// grid's size, so they are overrides an operator rarely needs.
//
// A null value means "leave the option off the command line", so the CLI's
// own default applies; defaults are never copied here (cw_config owns them).
// `seed` is the one setting that cannot be null, because the CLI requires it.
// The checks mirror the CLI's refusals that need no bank, so the panel can
// mark a field before a run; the CLI stays the authority.
//
// Each field names the CLI option it becomes (`option`): `--` and the key with
// `_` as `-`, as the backend's argv builder spells every one but preview's
// `features`, which repeats `--feature`. A refusal names an option, so the
// page finds the field to mark beside it (`fieldForOption`).

import { MAX_SIDE } from "./mask.js";
import { gridForm } from "./pins.js";

/** The smallest drawn cell edge a run may ask for. */
const MIN_CELL = 1;

/** The largest drawn cell edge a run may ask for (cw_config.MAX_CELL). */
export const MAX_CELL = 1000;

/** The shortest answer or hidden word the grid permits (cw_grid.MIN_RUN). */
export const MIN_RUN = 2;

/** The kinds `--prefer-symmetry` accepts (cw_symmetry.KINDS). */
export const SYMMETRY_KINDS = ["rotational", "left-right", "top-bottom"];
Object.freeze(SYMMETRY_KINDS);

/** The letters an island may hold (cw_island.ISLAND_LETTERS). */
const ISLAND_LETTERS = "AIXUY";

/** The blocked-cell percentage's ceiling. */
const MAX_PERCENT = 100;

/** The seconds after which the app stops a fill: its manifest timeout. */
const FILL_TIMEOUT = 900;

/**
 * The seconds a fill keeps, after its time budget runs out, to write its round
 * before the app stops it.
 */
const TIME_BUDGET_MARGIN = 60;

/**
 * The longest time budget, in seconds: the timeout less the margin, so a fill
 * that spends its whole budget can still write its round (test_app.py holds the
 * timeout to the manifest's and the cap to this difference).
 */
const MAX_TIME_BUDGET = FILL_TIMEOUT - TIME_BUDGET_MARGIN;

/**
 * @typedef {{key: string, label: string, kind: string, group: string,
 *   option: string, nullable: boolean, min?: number, max?: number,
 *   choices?: readonly string[]}} FillField
 */

/**
 * One frozen table entry.
 * @param {string} key
 * @param {string} label
 * @param {string} kind
 * @param {string} group
 * @param {Partial<FillField>} [extra]
 * @returns {Readonly<FillField>}
 */
function field(key, label, kind, group, extra = {}) {
  const option = `--${key.replaceAll("_", "-")}`;
  return Object.freeze({
    key,
    label,
    kind,
    group,
    option,
    nullable: true,
    ...extra,
  });
}

/**
 * A run setting that is never null: the backend always holds a value for it.
 * @param {string} section
 * @returns {(key: string, label: string, kind: string, extra?: Partial<FillField>) => Readonly<FillField>}
 */
function sectionField(section) {
  return (key, label, kind, extra = {}) =>
    field(key, label, kind, section, { nullable: false, ...extra });
}

/** Every `fill` setting, in panel order. */
export const FILL_FIELDS = Object.freeze([
  field("seed", "Seed", "integer", "common", { nullable: false }),
  field("min_blocked", "Minimum blocked %", "number", "common", {
    nullable: false,
    min: 0,
    max: MAX_PERCENT,
  }),
  field("max_blocked", "Maximum blocked %", "number", "common", {
    nullable: false,
    min: 0,
    max: MAX_PERCENT,
  }),
  field("min_themes", "Minimum themes", "integer", "common", {
    nullable: false,
    min: 0,
  }),
  field("min_entries_per_theme", "Entries per theme", "integer", "common", {
    nullable: false,
    min: 1,
  }),
  field("time_budget", "Time budget (seconds)", "number", "common", {
    nullable: false,
    min: 0,
    max: MAX_TIME_BUDGET,
  }),
  field("prefer_symmetry", "Prefer symmetry", "choice", "common", {
    choices: SYMMETRY_KINDS,
  }),
  field("prefer", "Prefer answers", "answers", "common", { nullable: false }),
  field("look_ahead", "Look-ahead (steps)", "integer", "more", {
    nullable: false,
    min: 0,
  }),
  field("max_steps", "Max steps (0 for no limit)", "integer", "more", {
    nullable: false,
    min: 0,
  }),
  field("max_two_letter", "Two-letter cap", "integer", "more", { min: 0 }),
  field("island_letters", "Island letters", "letters", "more"),
  field("phrases", "Phrase lists", "paths", "more", { nullable: false }),
  field("excluded_terms", "Excluded terms file", "path", "more"),
  field("absorb_entries", "Absorb entries", "boolean", "more", {
    nullable: false,
  }),
  field("empty_blocks", "Empty blocks", "boolean", "more", { nullable: false }),
  // Not "Rows" and "Columns": those name the mask's own size controls.
  field("rows", "Grid height override", "integer", "more", {
    min: 1,
    max: MAX_SIDE,
  }),
  field("cols", "Grid width override", "integer", "more", {
    min: 1,
    max: MAX_SIDE,
  }),
]);

const gapsField = sectionField("gaps");

/** Every `gaps` setting, in panel order. */
export const GAPS_FIELDS = Object.freeze([
  gapsField("words", "Word lists", "paths"),
  gapsField("phrases", "Phrase lists", "paths"),
  gapsField("include_absorbing", "Include absorbing gaps", "boolean"),
  gapsField("top", "Gaps listed (0 for all)", "integer", { min: 0 }),
  gapsField("cell", "Cell size", "integer", { min: MIN_CELL, max: MAX_CELL }),
  gapsField("empty_blocks", "Empty blocks", "boolean"),
]);

const shadeField = sectionField("shade");

/** Every `shade` setting, in panel order: one of `words` and `word` is set. */
export const SHADE_FIELDS = Object.freeze([
  shadeField("words", "Word list", "path", { nullable: true }),
  shadeField("word", "Word", "text", { nullable: true }),
  shadeField("exclude_grid_answers", "Exclude grid answers", "boolean"),
  shadeField("min_length", "Minimum length", "integer", { min: MIN_RUN }),
  shadeField("top", "Words listed (0 for all)", "integer", { min: 0 }),
  shadeField("cell", "Cell size", "integer", { min: MIN_CELL, max: MAX_CELL }),
  shadeField("empty_blocks", "Empty blocks", "boolean"),
]);

const previewField = sectionField("preview");

/** Every `preview` setting, in panel order. */
export const PREVIEW_FIELDS = Object.freeze([
  previewField("cell", "Cell size", "integer", {
    min: MIN_CELL,
    max: MAX_CELL,
  }),
  previewField("empty_blocks", "Empty blocks", "boolean"),
  previewField("features", "Featured answers", "texts", {
    option: "--feature",
  }),
]);

/** Each session section's table, in the order the panel shows them. */
export const SECTION_FIELDS = Object.freeze({
  fill: FILL_FIELDS,
  gaps: GAPS_FIELDS,
  shade: SHADE_FIELDS,
  preview: PREVIEW_FIELDS,
});

/**
 * Why `value` is outside the field's bounds, or null.
 * @param {Readonly<FillField>} spec
 * @param {number} value
 */
function boundsProblem(spec, value) {
  if (spec.min !== undefined && value < spec.min) {
    return `must be at least ${spec.min}`;
  }
  if (spec.max !== undefined && value > spec.max) {
    return `must be at most ${spec.max}`;
  }
  return null;
}

/**
 * Why a list setting is unusable, or null.
 * @param {unknown} value
 * @param {string} noun what one entry is called
 */
function listProblem(value, noun) {
  if (!Array.isArray(value)) {
    return "must be a list";
  }
  if (value.some((entry) => typeof entry !== "string" || !entry.trim())) {
    return `holds an empty ${noun}`;
  }
  return null;
}

/**
 * Why a `--prefer` list is unusable, or null: the CLI refuses a repeat.
 * @param {unknown} value
 */
function answersProblem(value) {
  const problem = listProblem(value, "answer");
  if (problem !== null) {
    return problem;
  }
  const answers = /** @type {string[]} */ (value);
  const seen = new Set();
  for (const answer of answers) {
    const key = gridForm(answer).toUpperCase();
    if (seen.has(key)) {
      return `names ${answer} twice`;
    }
    seen.add(key);
  }
  return null;
}

/**
 * Why an `--island-letters` value is unusable, or null.
 * @param {unknown} value
 */
function lettersProblem(value) {
  if (typeof value !== "string") {
    return "must be letters";
  }
  if (!value) {
    return "needs at least one letter";
  }
  const all = [...value.toUpperCase()].every((c) => ISLAND_LETTERS.includes(c));
  return all ? null : `may hold only ${[...ISLAND_LETTERS].join(", ")}`;
}

/** @type {Record<string, (spec: Readonly<FillField>, value: any) => string | null>} */
const CHECKS = {
  integer: (spec, value) =>
    Number.isSafeInteger(value)
      ? boundsProblem(spec, value)
      : "must be a whole number",
  number: (spec, value) =>
    Number.isFinite(value) ? boundsProblem(spec, value) : "must be a number",
  boolean: (_, value) =>
    typeof value === "boolean" ? null : "must be on or off",
  choice: (spec, value) => {
    // Every "choice" entry in the table names its choices.
    const choices = /** @type {readonly string[]} */ (spec.choices);
    return choices.includes(value)
      ? null
      : `must be one of ${choices.join(", ")}`;
  },
  letters: (_, value) => lettersProblem(value),
  text: (_, value) =>
    typeof value === "string" && value.trim() ? null : "must be non-empty text",
  texts: (_, value) => listProblem(value, "entry"),
  path: (_, value) =>
    typeof value === "string" && value.trim() ? null : "must be a file path",
  paths: (_, value) => listProblem(value, "path"),
  answers: (_, value) => answersProblem(value),
};

/**
 * The table of `section`, or an empty one for a name that is not a section.
 * @param {string} section
 * @returns {readonly Readonly<FillField>[]}
 */
function tableOf(section) {
  return Object.hasOwn(SECTION_FIELDS, section)
    ? SECTION_FIELDS[/** @type {keyof typeof SECTION_FIELDS} */ (section)]
    : [];
}

/**
 * Why `value` cannot stand for the setting `key` of `section` (default
 * `fill`), as a phrase to follow the field's label ("must be at least 1"), or
 * null when it can. Throws for a key that is not a setting of that section.
 * @param {string} key
 * @param {unknown} value
 * @param {string} [section]
 * @returns {string | null}
 */
export function validateField(key, value, section = "fill") {
  const spec = tableOf(section).find((entry) => entry.key === key);
  if (spec === undefined) {
    throw new RangeError(`${key} is not a ${section} setting`);
  }
  if (value === null) {
    return spec.nullable ? null : "is required";
  }
  return CHECKS[spec.kind](spec, value);
}

/**
 * Every problem in a session's `fill` object. Each field's own problems come
 * first; the rules that join two fields run only once every field is sound,
 * and so never see a null: each field they join is one the backend always
 * holds a value for.
 * @param {Record<string, unknown>} fill
 * @returns {Array<{key: string, message: string}>}
 */
export function fillProblems(fill) {
  const problems = [];
  for (const { key } of FILL_FIELDS) {
    const message = validateField(key, fill[key]);
    if (message !== null) {
      problems.push({ key, message });
    }
  }
  if (problems.length > 0) {
    return problems;
  }
  const { min_blocked: low, max_blocked: high } = fill;
  if (Number(low) > Number(high)) {
    problems.push({
      key: "min_blocked",
      message: "must not exceed the maximum blocked %",
    });
  }
  if (fill.time_budget === 0 && fill.max_steps === 0) {
    problems.push({
      key: "max_steps",
      message: "must be above 0 when time budget is 0, or the fill never stops",
    });
  }
  return problems;
}

/**
 * Every field-level problem of one section's values.
 * @param {string} section
 * @param {Record<string, unknown>} values
 */
function fieldProblems(section, values) {
  return tableOf(section).flatMap(({ key }) => {
    const message = validateField(key, values[key], section);
    return message === null ? [] : [{ key, message }];
  });
}

/**
 * The shade rule the CLI refuses: exactly one of a word and a word list.
 * @param {Record<string, unknown>} shade
 */
function shadeRule(shade) {
  if (shade.word === null && shade.words === null) {
    return [{ key: "word", message: "or a word list is needed" }];
  }
  if (shade.word !== null && shade.words !== null) {
    return [
      { key: "word", message: "cannot be set with a word list; clear one" },
    ];
  }
  return [];
}

/**
 * Every problem in one session section (`fill`, `gaps`, `shade`, or
 * `preview`): each field's own first, then, once those are clear, the rules
 * that join two fields.
 * @param {string} section
 * @param {Record<string, unknown>} values
 * @returns {Array<{key: string, message: string}>}
 */
export function sectionProblems(section, values) {
  if (section === "fill") {
    return fillProblems(values);
  }
  const problems = fieldProblems(section, values);
  if (problems.length > 0 || section !== "shade") {
    return problems;
  }
  return shadeRule(values);
}

/**
 * The key of the `section` setting the CLI option `option` stands for, or
 * null when none does.
 * @param {string} section
 * @param {string} option such as "--max-two-letter"
 */
export function fieldForOption(section, option) {
  const spec = tableOf(section).find((entry) => entry.option === option);
  return spec?.key ?? null;
}
