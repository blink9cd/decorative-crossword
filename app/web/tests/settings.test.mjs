// The fill settings table and its per-field and cross-field checks.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  FILL_FIELDS,
  GAPS_FIELDS,
  PREVIEW_FIELDS,
  SECTION_FIELDS,
  SHADE_FIELDS,
  SYMMETRY_KINDS,
  fieldForOption,
  fillProblems,
  sectionProblems,
  validateField,
} from "../js/settings.js";

const here = dirname(fileURLToPath(import.meta.url));
const session = JSON.parse(
  readFileSync(join(here, "..", "..", "samples", "session.json"), "utf8"),
);

const COMMON = [
  "seed",
  "min_blocked",
  "max_blocked",
  "min_themes",
  "min_entries_per_theme",
  "time_budget",
  "prefer_symmetry",
  "prefer",
];
const MORE = [
  "look_ahead",
  "max_steps",
  "max_two_letter",
  "island_letters",
  "phrases",
  "excluded_terms",
  "absorb_entries",
  "empty_blocks",
  "rows",
  "cols",
];

test("FILL_FIELDS covers every fill key of the session, once", () => {
  const keys = FILL_FIELDS.map((field) => field.key);
  assert.deepEqual([...keys].sort(), Object.keys(session.fill).sort());
  assert.equal(new Set(keys).size, keys.length);
});

test("each field sits in the group the spec names", () => {
  const group = (name) =>
    FILL_FIELDS.filter((field) => field.group === name).map((f) => f.key);
  assert.deepEqual(group("common"), COMMON);
  assert.deepEqual(group("more"), MORE);
});

test("every field carries a label and a known kind", () => {
  const kinds = new Set([
    "integer",
    "number",
    "boolean",
    "choice",
    "letters",
    "path",
    "paths",
    "answers",
  ]);
  for (const field of FILL_FIELDS) {
    assert.ok(field.label.length > 0, field.key);
    assert.ok(kinds.has(field.kind), field.key);
  }
});

test("the table is frozen", () => {
  assert.ok(Object.isFrozen(FILL_FIELDS));
  assert.ok(Object.isFrozen(FILL_FIELDS[0]));
});

test("the sample session's fill values all pass", () => {
  for (const [key, value] of Object.entries(session.fill)) {
    assert.equal(validateField(key, value), null, key);
  }
  assert.deepEqual(fillProblems(session.fill), []);
});

test("null means the CLI default, except where the CLI has none", () => {
  for (const field of FILL_FIELDS) {
    const answer = validateField(field.key, null);
    assert.equal(answer === null, field.nullable, field.key);
  }
  assert.match(validateField("seed", null), /required/);
});

const ACCEPTED = [
  ["seed", -4],
  ["min_blocked", 0],
  ["max_blocked", 100],
  ["time_budget", 0.5],
  ["time_budget", 840],
  ["max_two_letter", 0],
  ["rows", 25],
  ["prefer_symmetry", "left-right"],
  ["island_letters", "aix"],
  ["prefer", ["ROSE", "LILY"]],
  ["phrases", ["lists/phrases.txt"]],
  ["excluded_terms", "lists/barred.txt"],
  ["absorb_entries", true],
];

test("good values pass", () => {
  for (const [key, value] of ACCEPTED) {
    assert.equal(validateField(key, value), null, `${key}=${value}`);
  }
});

const REFUSED = [
  ["seed", 1.5, /whole number/],
  ["seed", "1", /whole number/],
  ["min_blocked", -0.1, /at least 0/],
  ["max_blocked", 101, /at most 100/],
  ["time_budget", Number.POSITIVE_INFINITY, /a number/],
  ["time_budget", "30", /a number/],
  ["time_budget", 840.5, /at most 840/],
  ["min_entries_per_theme", 0, /at least 1/],
  ["rows", 26, /at most 25/],
  ["prefer_symmetry", "radial", /one of rotational, left-right, top-bottom/],
  ["island_letters", "", /at least one letter/],
  ["island_letters", "AB", /A, I, X, U, Y/],
  ["island_letters", 3, /letters/],
  ["prefer", ["ROSE", "ROSE"], /ROSE twice/],
  ["prefer", ["ROSE", ""], /empty/],
  ["prefer", "ROSE", /a list/],
  ["phrases", [3], /empty/],
  ["excluded_terms", "", /a file path/],
  ["absorb_entries", "yes", /on or off/],
];

test("bad values are refused with a reason", () => {
  for (const [key, value, pattern] of REFUSED) {
    assert.match(validateField(key, value) ?? "", pattern, `${key}=${value}`);
  }
});

test("validateField refuses a key that is not a fill setting", () => {
  assert.throws(() => validateField("cell", 48), /not a fill setting/);
});

test("SYMMETRY_KINDS are the CLI's three", () => {
  assert.deepEqual(SYMMETRY_KINDS, ["rotational", "left-right", "top-bottom"]);
});

test("fillProblems names the cross-field contradictions", () => {
  const base = { ...session.fill };
  assert.deepEqual(
    fillProblems({ ...base, min_blocked: 50, max_blocked: 40 }),
    [{ key: "min_blocked", message: "must not exceed the maximum blocked %" }],
  );
  assert.deepEqual(fillProblems({ ...base, time_budget: 0, max_steps: 0 }), [
    {
      key: "max_steps",
      message: "must be above 0 when time budget is 0, or the fill never stops",
    },
  ]);
  // Both sides of each rule are required, so a null is a field's problem.
  assert.deepEqual(
    fillProblems({ ...base, min_blocked: null, max_blocked: 10 }),
    [{ key: "min_blocked", message: "is required" }],
  );
});

test("fillProblems lists every field-level problem too", () => {
  assert.deepEqual(fillProblems({ ...session.fill, seed: null, rows: 0 }), [
    { key: "seed", message: "is required" },
    { key: "rows", message: "must be at least 1" },
  ]);
});

test("each run's table covers its session section's keys, once, in order", () => {
  const tables = {
    gaps: GAPS_FIELDS,
    shade: SHADE_FIELDS,
    preview: PREVIEW_FIELDS,
  };
  for (const [section, table] of Object.entries(tables)) {
    const keys = table.map((field) => field.key);
    assert.deepEqual(keys, Object.keys(session[section]), section);
    assert.ok(Object.isFrozen(table), section);
    assert.ok(
      table.every((field) => field.group === section),
      section,
    );
  }
  assert.deepEqual(Object.keys(SECTION_FIELDS), [
    "fill",
    "gaps",
    "shade",
    "preview",
  ]);
  assert.equal(SECTION_FIELDS.fill, FILL_FIELDS);
});

test("Gaps and Shade both carry the empty-blocks switch", () => {
  for (const table of [GAPS_FIELDS, SHADE_FIELDS]) {
    const blocks = table.find((field) => field.key === "empty_blocks");
    assert.equal(blocks.kind, "boolean");
    assert.equal(blocks.nullable, false);
  }
});

test("each field names its CLI option, derived from its key", () => {
  assert.equal(FILL_FIELDS[0].option, "--seed");
  const blocked = FILL_FIELDS.find((field) => field.key === "min_blocked");
  assert.equal(blocked.option, "--min-blocked");
  const features = PREVIEW_FIELDS.find((field) => field.key === "features");
  assert.equal(features.option, "--feature");
  assert.equal(fieldForOption("fill", "--max-two-letter"), "max_two_letter");
  assert.equal(fieldForOption("gaps", "--phrases"), "phrases");
  assert.equal(fieldForOption("preview", "--feature"), "features");
  assert.equal(fieldForOption("fill", "--feature"), null);
  assert.equal(fieldForOption("nowhere", "--seed"), null);
});

test("the sample session's run settings all pass", () => {
  for (const section of ["gaps", "preview"]) {
    assert.deepEqual(sectionProblems(section, session[section]), [], section);
  }
  const shade = { ...session.shade, word: "ROSE" };
  assert.deepEqual(sectionProblems("shade", shade), []);
  assert.deepEqual(sectionProblems("fill", session.fill), []);
});

test("a run setting's own problems are named with its section", () => {
  assert.match(validateField("top", -1, "gaps"), /at least 0/);
  assert.match(validateField("cell", 0, "preview"), /at least 1/);
  assert.match(validateField("word", "", "shade"), /text/);
  assert.match(validateField("features", [""], "preview"), /empty/);
  assert.equal(validateField("word", null, "shade"), null);
  assert.throws(() => validateField("seed", 1, "gaps"), /not a gaps setting/);
  assert.deepEqual(sectionProblems("gaps", { ...session.gaps, cell: 0 }), [
    { key: "cell", message: "must be at least 1" },
  ]);
});

test("shade needs exactly one of a word and a word list", () => {
  assert.deepEqual(sectionProblems("shade", session.shade), [
    { key: "word", message: "or a word list is needed" },
  ]);
  const both = { ...session.shade, word: "ROSE", words: "lists/words.txt" };
  assert.deepEqual(sectionProblems("shade", both), [
    { key: "word", message: "cannot be set with a word list; clear one" },
  ]);
  const listed = { ...session.shade, words: "lists/words.txt" };
  assert.deepEqual(sectionProblems("shade", listed), []);
  const bad = { ...session.shade, min_length: 0 };
  assert.deepEqual(sectionProblems("shade", bad), [
    { key: "min_length", message: "must be at least 1" },
  ]);
});

/**
 * Each section's settings in the backend's schema, and whether each takes
 * null: a `Field` whose kind ends in `?` does; a `_config` default and every
 * other kind do not.
 */
function schemaNullability() {
  const schema = readFileSync(
    join(here, "..", "..", "cw_app", "src", "cwa_schema.py"),
    "utf8",
  );
  const body = schema.slice(
    schema.indexOf("SECTIONS:"),
    schema.indexOf("#: The two directions"),
  );
  const sections = {};
  let current = null;
  for (const line of body.split("\n")) {
    const header = /^ {8}"(\w+)": \{$/.exec(line);
    const entry = /^ {12}"(\w+)": (?:Field\("([a-z?]+)"|_config\()/.exec(line);
    if (header) {
      current = sections[header[1]] = {};
    } else if (entry) {
      current[entry[1]] = entry[2]?.endsWith("?") ?? false;
    }
  }
  return sections;
}

test("each table's nullability matches the backend schema's", () => {
  const schema = schemaNullability();
  assert.deepEqual(Object.keys(schema), Object.keys(SECTION_FIELDS));
  for (const [section, table] of Object.entries(SECTION_FIELDS)) {
    const page = Object.fromEntries(table.map((f) => [f.key, f.nullable]));
    assert.deepEqual(page, schema[section], section);
  }
});
