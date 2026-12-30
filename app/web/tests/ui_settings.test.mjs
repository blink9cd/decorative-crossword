// The settings panel's DOM half, in jsdom against the shipped index.html.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { FILL_FIELDS, SECTION_FIELDS } from "../js/settings.js";
import { displayValue, mountSettings, readValue } from "../js/ui_settings.js";
import { deferred, loadPage, mouse, settle } from "./dom_helpers.mjs";

const SAMPLE = JSON.parse(
  readFileSync(new URL("../../samples/session.json", import.meta.url), "utf8"),
);

const spec = (section, key) =>
  SECTION_FIELDS[section].find((field) => field.key === key);

/** A mounted panel; `chosen` is what the file chooser answers. */
function panel(chosen = "lists/words.txt") {
  const win = loadPage();
  const doc = win.document;
  const changes = [];
  const api = mountSettings(doc, doc.getElementById("settings-body"), {
    onChange: (section, values) => changes.push([section, values]),
    chooseFile: async () => chosen,
  });
  api.show(SAMPLE);
  return { win, doc, api, changes };
}

const control = (doc, section, key) =>
  doc.getElementById(`setting-${section}-${key}`);
const error = (doc, section, key) =>
  doc.getElementById(`setting-${section}-${key}-error`).textContent;

/** Set a control's value and fire its change event. */
function change(page, section, key, value) {
  const el = control(page.doc, section, key);
  if (el.type === "checkbox") {
    el.checked = value;
  } else {
    el.value = value;
  }
  el.dispatchEvent(new page.win.Event("change", { bubbles: true }));
}

test("displayValue and readValue convert each kind both ways", () => {
  assert.equal(displayValue(spec("fill", "seed"), 7), "7");
  assert.equal(displayValue(spec("fill", "rows"), null), "");
  assert.equal(displayValue(spec("fill", "absorb_entries"), true), true);
  assert.equal(displayValue(spec("fill", "prefer"), ["A", "B"]), "A\nB");
  assert.equal(readValue(spec("fill", "seed"), { value: " 3 " }), 3);
  assert.equal(readValue(spec("fill", "rows"), { value: "" }), null);
  assert.ok(Number.isNaN(readValue(spec("fill", "seed"), { value: "x" })));
  assert.equal(
    readValue(spec("fill", "absorb_entries"), { checked: true, value: "" }),
    true,
  );
  assert.equal(readValue(spec("fill", "prefer_symmetry"), { value: "" }), null);
  assert.equal(readValue(spec("shade", "word"), { value: "  " }), null);
  assert.equal(readValue(spec("shade", "word"), { value: " rose " }), "rose");
  assert.deepEqual(
    readValue(spec("fill", "prefer"), { value: " ROSE \n\n LILY\n" }),
    ["ROSE", "LILY"],
  );
});

test("every setting of every section renders with its label and value", () => {
  const { doc } = panel();
  for (const [section, table] of Object.entries(SECTION_FIELDS)) {
    for (const field of table) {
      const el = control(doc, section, field.key);
      assert.ok(el, `${section}.${field.key}`);
      const label = doc.querySelector(`label[for="${el.id}"]`);
      assert.equal(label.textContent, field.label);
      const shown = displayValue(field, SAMPLE[section][field.key]);
      assert.equal(
        el.type === "checkbox" ? el.checked : el.value,
        shown,
        `${section}.${field.key}`,
      );
    }
  }
});

test("fill fields sit in their spec group: Common shown, More folded", () => {
  const { doc } = panel();
  const more = doc.getElementById("settings-fill-more");
  for (const field of FILL_FIELDS) {
    const inMore = more.contains(control(doc, "fill", field.key));
    assert.equal(inMore, field.group === "more", field.key);
  }
  assert.equal(more.tagName, "DETAILS");
});

test("a changed field round-trips into its section", () => {
  const page = panel();
  change(page, "fill", "seed", "9");
  change(page, "gaps", "empty_blocks", true);
  change(page, "shade", "word", "rose");
  change(page, "fill", "prefer_symmetry", "rotational");
  change(page, "preview", "features", "PROMISE\nROSE");
  assert.deepEqual(page.changes[0], ["fill", { ...SAMPLE.fill, seed: 9 }]);
  assert.equal(page.changes[1][1].empty_blocks, true);
  assert.equal(page.changes[2][1].word, "rose");
  assert.equal(page.changes[3][1].prefer_symmetry, "rotational");
  assert.equal(page.changes[3][1].seed, 9);
  assert.deepEqual(page.changes[4][1].features, ["PROMISE", "ROSE"]);
});

test("a bad value is marked beside its field and not committed", () => {
  const page = panel();
  change(page, "fill", "seed", "");
  assert.equal(error(page.doc, "fill", "seed"), "Seed is required");
  assert.equal(
    control(page.doc, "fill", "seed").getAttribute("aria-invalid"),
    "true",
  );
  assert.deepEqual(page.changes, []);
  change(page, "fill", "seed", "4");
  assert.equal(error(page.doc, "fill", "seed"), "");
  assert.equal(
    control(page.doc, "fill", "seed").hasAttribute("aria-invalid"),
    false,
  );
});

test("a cross-field problem is committed but marked, then cleared", () => {
  const page = panel();
  change(page, "fill", "min_blocked", "50");
  assert.equal(page.changes.length, 1);
  assert.equal(
    error(page.doc, "fill", "min_blocked"),
    "Minimum blocked % must not exceed the maximum blocked %",
  );
  assert.equal(page.api.check("fill"), false);
  change(page, "fill", "max_blocked", "60");
  assert.equal(error(page.doc, "fill", "min_blocked"), "");
  assert.equal(page.api.check("fill"), true);
});

test("check marks a section's problems; shade wants a word", () => {
  const page = panel();
  assert.equal(page.api.check("shade"), false);
  assert.equal(
    error(page.doc, "shade", "word"),
    "Word or a word list is needed",
  );
  // The shade panel unfolds, so the mark is in view.
  assert.equal(page.doc.getElementById("settings-shade").open, true);
  change(page, "shade", "word", "ROSE");
  assert.equal(error(page.doc, "shade", "word"), "");
  assert.equal(page.api.check("shade"), true);
});

test("a refusal shows beside the field its option names", () => {
  const page = panel();
  const text = "decorative_crossword: --max-two-letter must be at least 0";
  assert.equal(page.api.markRefusal("fill", "--max-two-letter", text), true);
  assert.equal(error(page.doc, "fill", "max_two_letter"), text);
  assert.equal(page.doc.getElementById("settings-fill-more").open, true);
  assert.equal(page.api.markRefusal("fill", "--feature", text), false);
  assert.equal(page.api.markRefusal("fill", null, text), false);
  // A change to the field clears its refusal.
  change(page, "fill", "max_two_letter", "2");
  assert.equal(error(page.doc, "fill", "max_two_letter"), "");
});

test("Choose sets a path field; Add file appends to a list field", async () => {
  const page = panel();
  mouse(
    page.win,
    page.doc.getElementById("setting-shade-words-choose"),
    "click",
  );
  await settle();
  assert.equal(control(page.doc, "shade", "words").value, "lists/words.txt");
  assert.equal(page.changes.at(-1)[1].words, "lists/words.txt");
  mouse(
    page.win,
    page.doc.getElementById("setting-gaps-words-choose"),
    "click",
  );
  await settle();
  mouse(
    page.win,
    page.doc.getElementById("setting-gaps-words-choose"),
    "click",
  );
  await settle();
  assert.deepEqual(page.changes.at(-1)[1].words, [
    "lists/words.txt",
    "lists/words.txt",
  ]);
});

test("a canceled choice changes nothing", async () => {
  const page = panel(null);
  mouse(
    page.win,
    page.doc.getElementById("setting-fill-phrases-choose"),
    "click",
  );
  await settle();
  assert.deepEqual(page.changes, []);
});

test("show(null) empties every field and clears every mark", () => {
  const page = panel();
  page.api.markRefusal("fill", "--seed", "bad seed");
  page.api.show(null);
  assert.equal(control(page.doc, "fill", "seed").value, "");
  assert.equal(control(page.doc, "fill", "absorb_entries").checked, false);
  assert.equal(error(page.doc, "fill", "seed"), "");
  assert.equal(page.api.check("fill"), true);
});

test("file text reaches the panel as text, never markup", () => {
  const page = panel();
  page.api.show({
    ...SAMPLE,
    fill: { ...SAMPLE.fill, excluded_terms: "<b>x</b>.txt" },
  });
  assert.equal(
    control(page.doc, "fill", "excluded_terms").value,
    "<b>x</b>.txt",
  );
  assert.equal(page.doc.querySelector("#settings-body b"), null);
});

test("a file chosen after the panel emptied changes nothing", async () => {
  const win = loadPage();
  const doc = win.document;
  const changes = [];
  const held = deferred();
  const api = mountSettings(doc, doc.getElementById("settings-body"), {
    onChange: (section, values) => changes.push([section, values]),
    chooseFile: () => held.promise,
  });
  api.show(SAMPLE);
  mouse(win, doc.getElementById("setting-fill-excluded_terms-choose"), "click");
  api.show(null);
  held.resolve("lists/barred.txt");
  await settle();
  assert.deepEqual(changes, []);
});

test("check refuses a section while a field shows a value it did not keep", () => {
  const page = panel();
  change(page, "fill", "seed", "1.5");
  assert.equal(page.api.check("fill"), false);
  assert.equal(error(page.doc, "fill", "seed"), "Seed must be a whole number");
  assert.equal(page.api.check("gaps"), true);
  change(page, "fill", "seed", "2");
  assert.equal(page.api.check("fill"), true);
});

test("clearing a setting the crossword needs is marked, not kept", () => {
  const page = panel();
  change(page, "fill", "time_budget", "");
  assert.equal(
    error(page.doc, "fill", "time_budget"),
    "Time budget (seconds) is required",
  );
  assert.deepEqual(page.changes, []);
});

test("applyListPath deduplicates normalized equivalent paths", () => {
  const page = panel();
  change(page, "gaps", "words", "./lists/a.txt\n");
  page.api.applyListPath("gaps", "words", "lists/a.txt");
  page.api.applyListPath("gaps", "words", "lists//a.txt");
  assert.deepEqual(page.changes.at(-1)[1].words, ["./lists/a.txt"]);
  page.api.applyListPath("gaps", "words", "lists/b.txt");
  assert.deepEqual(page.changes.at(-1)[1].words, [
    "./lists/a.txt",
    "lists/b.txt",
  ]);
});

test("applyListPath deduplicates backslash, case, and project-absolute variants on Windows", () => {
  const page = panel();
  change(page, "gaps", "words", "Lists\\A.txt\n");
  page.api.applyListPath("gaps", "words", "lists/a.txt", true);
  assert.deepEqual(page.changes.at(-1)[1].words, ["Lists\\A.txt"]);
  page.api.applyListPath(
    "gaps",
    "words",
    "C:\\Work\\Proj\\lists\\a.txt",
    true,
    "C:\\Work\\Proj",
  );
  assert.deepEqual(page.changes.at(-1)[1].words, ["Lists\\A.txt"]);
  page.api.applyListPath("gaps", "words", "lists/a.txt", false);
  assert.deepEqual(page.changes.at(-1)[1].words, [
    "Lists\\A.txt",
    "lists/a.txt",
  ]);
  page.api.applyListPath("gaps", "words", "lists/A.txt", false);
  assert.deepEqual(page.changes.at(-1)[1].words, [
    "Lists\\A.txt",
    "lists/a.txt",
    "lists/A.txt",
  ]);
});
