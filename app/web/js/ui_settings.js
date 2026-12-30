// ui_settings.js: the Settings panel, one control per session setting.
//
// The panel draws every table of `settings.js` once, at mount: the fill
// settings in their two groups (Common open, More folded), then the Gaps,
// Shade, and Preview runs, each folded under its own heading. `show(session)`
// fills the controls from a session; a change reads the control back, checks
// it, and hands the whole section to `onChange`, which the controller commits.
//
// A value its own check refuses is marked beside its field and not committed,
// so the session never holds it; a rule joining two fields (the blocked range,
// shade's word or word list) is committed but marked, and a run checks it
// before it starts (`check`). A run the CLI refused is marked beside the field
// its option names (`markRefusal`). A mark goes when its field next changes.
//
// Paths and file text reach the controls as values, never as markup.

import { canonicalBankPath, normalizeRelPath, pathKey } from "./paths.js";
import { SECTION_FIELDS, sectionProblems, validateField } from "./settings.js";

/**
 * @typedef {import("./settings.js").FillField} Field
 * @typedef {Record<string, unknown>} Values
 * @typedef {{onChange: (section: string, values: Values) => void,
 *   chooseFile: () => Promise<string | null>,
 *   onEditList?: (section: string, key: string, current: unknown) => void,
 *   onNewList?: (section: string, key: string) => void}} SettingsHandlers
 */

/** The kinds a list control (one entry per line) edits. */
const LIST_KINDS = Object.freeze(["paths", "answers", "texts"]);

/** The kinds whose controls offer a file chooser. */
const FILE_KINDS = Object.freeze(["path", "paths"]);

/** Each folded section's heading; fill's More group has its own. */
const SECTION_TITLES = Object.freeze({
  gaps: "Gaps",
  shade: "Shade",
  preview: "Preview",
});

/**
 * What a control shows for `value`: checked state for a switch, else text.
 * @param {Readonly<Field>} spec
 * @param {unknown} value
 * @returns {string | boolean}
 */
export function displayValue(spec, value) {
  if (spec.kind === "boolean") {
    return value === true;
  }
  if (value === null || value === undefined) {
    return "";
  }
  return Array.isArray(value) ? value.join("\n") : String(value);
}

/**
 * The value a control holds, as the session stores it. A number control's
 * unreadable text becomes NaN, which the field's check then refuses.
 * @param {Readonly<Field>} spec
 * @param {{value: string, checked?: boolean}} control
 * @returns {unknown}
 */
export function readValue(spec, control) {
  if (spec.kind === "boolean") {
    return control.checked === true;
  }
  const text = control.value.trim();
  if (LIST_KINDS.includes(spec.kind)) {
    return control.value
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  }
  if (spec.kind === "integer" || spec.kind === "number") {
    return text === "" ? null : Number(text);
  }
  // A choice and each text kind: empty is null, the CLI's default.
  return text === "" ? null : text;
}

/**
 * The control for one field.
 * @param {Document} doc
 * @param {Readonly<Field>} spec
 * @param {string} id
 * @returns {HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement}
 */
function makeControl(doc, spec, id) {
  /** @type {any} */
  let control;
  if (spec.kind === "choice") {
    control = doc.createElement("select");
    // Every "choice" entry in a table names its choices.
    const choices = /** @type {readonly string[]} */ (spec.choices);
    for (const [value, text] of [["", "Off"], ...choices.map((c) => [c, c])]) {
      const option = doc.createElement("option");
      option.value = value;
      option.textContent = text;
      control.append(option);
    }
  } else if (LIST_KINDS.includes(spec.kind)) {
    control = doc.createElement("textarea");
    control.rows = 2;
  } else {
    control = doc.createElement("input");
    control.type =
      { boolean: "checkbox", integer: "number", number: "number" }[spec.kind] ??
      "text";
    if (spec.kind === "integer" || spec.kind === "number") {
      control.step = spec.kind === "integer" ? "1" : "any";
    }
  }
  control.id = id;
  control.setAttribute("aria-describedby", `${id}-error`);
  return control;
}

/**
 * Wire the Settings panel into `container`.
 * @param {Document} doc
 * @param {HTMLElement} container
 * @param {SettingsHandlers} handlers
 */
export function mountSettings(doc, container, handlers) {
  /** @type {Record<string, Values> | null} */
  let values = null;
  /** Each field's parts, keyed "section.key". */
  const fields = new Map();

  /** @param {string} section @param {string} key */
  const partsOf = (section, key) => fields.get(`${section}.${key}`);

  /** Show `text` beside a field (empty clears it), unfolding it into view. */
  function mark(section, key, text, origin = "field") {
    const parts = partsOf(section, key);
    parts.error.textContent = text;
    parts.origin = text ? origin : null;
    if (text) {
      parts.control.setAttribute("aria-invalid", "true");
      parts.fold.open = true;
    } else {
      parts.control.removeAttribute("aria-invalid");
    }
  }

  /** Replace a section's rule marks with the problems its values have now. */
  function markRules(section) {
    for (const spec of SECTION_FIELDS[section]) {
      if (partsOf(section, spec.key).origin === "rule") {
        mark(section, spec.key, "");
      }
    }
    // Only reached with a session shown: `changed` and `check` return first.
    const shown = /** @type {Record<string, Values>} */ (values);
    const problems = sectionProblems(section, shown[section]);
    for (const { key, message } of problems) {
      mark(
        section,
        key,
        `${partsOf(section, key).spec.label} ${message}`,
        "rule",
      );
    }
    return problems.length === 0;
  }

  /** Read one field back, and commit its section when the value passes. */
  function changed(section, spec) {
    if (values === null) {
      return;
    }
    const value = readValue(spec, partsOf(section, spec.key).control);
    const problem = validateField(spec.key, value, section);
    mark(section, spec.key, problem === null ? "" : `${spec.label} ${problem}`);
    if (problem !== null) {
      return;
    }
    values[section] = { ...values[section], [spec.key]: value };
    handlers.onChange(section, values[section]);
    markRules(section);
  }

  /** Ask for a file, then set or append it and commit. */
  async function choose(section, spec) {
    const path = await handlers.chooseFile();
    if (path === null) {
      return;
    }
    const { control } = partsOf(section, spec.key);
    control.value =
      spec.kind === "paths" && control.value.trim()
        ? `${control.value.trimEnd()}\n${path}`
        : path;
    changed(section, spec);
  }

  /** One field's row: label, control, chooser, and error line. */
  function fieldRow(section, spec, fold) {
    const id = `setting-${section}-${spec.key}`;
    const row = doc.createElement("div");
    row.className = "field";
    const label = doc.createElement("label");
    label.htmlFor = id;
    label.textContent = spec.label;
    const control = makeControl(doc, spec, id);
    control.addEventListener("change", () => changed(section, spec));
    const error = doc.createElement("p");
    error.id = `${id}-error`;
    error.className = "field-error";
    row.append(label, control);
    if (FILE_KINDS.includes(spec.kind)) {
      const button = doc.createElement("button");
      button.type = "button";
      button.id = `${id}-choose`;
      button.textContent = spec.kind === "paths" ? "Add file" : "Choose";
      button.setAttribute("aria-label", `Choose a file for ${spec.label}`);
      button.addEventListener("click", () => choose(section, spec));
      row.append(button);
      if (handlers.onEditList !== undefined) {
        const editList = doc.createElement("button");
        editList.type = "button";
        editList.id = `${id}-edit-list`;
        editList.textContent = "Edit list";
        editList.setAttribute("aria-label", `Edit list for ${spec.label}`);
        editList.addEventListener("click", () =>
          handlers.onEditList?.(section, spec.key, values?.[section][spec.key]),
        );
        row.append(editList);
      }
      if (handlers.onNewList !== undefined) {
        const newList = doc.createElement("button");
        newList.type = "button";
        newList.id = `${id}-new-list`;
        newList.textContent = "New list";
        newList.setAttribute("aria-label", `Create list for ${spec.label}`);
        newList.addEventListener("click", () =>
          handlers.onNewList?.(section, spec.key),
        );
        row.append(newList);
      }
    }
    row.append(error);
    fields.set(`${section}.${spec.key}`, {
      spec,
      control,
      error,
      fold,
      origin: null,
    });
    return row;
  }

  /** A folding group holding `specs`. */
  function group(id, title, section, specs, open) {
    const fold = doc.createElement("details");
    fold.id = id;
    fold.open = open;
    const summary = doc.createElement("summary");
    summary.textContent = title;
    fold.append(summary, ...specs.map((spec) => fieldRow(section, spec, fold)));
    return fold;
  }

  const fill = SECTION_FIELDS.fill;
  const common = group(
    "settings-fill-common",
    "Fill",
    "fill",
    fill.filter((f) => f.group === "common"),
    true,
  );
  const more = group(
    "settings-fill-more",
    "More fill settings",
    "fill",
    fill.filter((f) => f.group === "more"),
    false,
  );
  common.append(more);
  container.append(common);
  for (const [section, title] of Object.entries(SECTION_TITLES)) {
    const fold = group(
      `settings-${section}`,
      title,
      section,
      SECTION_FIELDS[section],
      false,
    );
    container.append(fold);
  }

  return {
    /** Fill every control from `session`, or empty them for none. */
    show(session) {
      values =
        session === null
          ? null
          : Object.fromEntries(
              Object.keys(SECTION_FIELDS).map((name) => [
                name,
                { ...session[name] },
              ]),
            );
      for (const [name, parts] of fields) {
        const section = name.slice(0, name.indexOf("."));
        const shown = displayValue(
          parts.spec,
          values?.[section][parts.spec.key] ?? null,
        );
        if (parts.spec.kind === "boolean") {
          parts.control.checked = shown;
        } else {
          parts.control.value = shown;
        }
        mark(section, parts.spec.key, "");
      }
    },
    /** Mark a section's problems; true when it has none and may run. @param {string} section */
    check(section) {
      if (values === null) {
        return true;
      }
      // A field showing a value it refused holds an older one in the
      // session, so the run would not be what the panel shows.
      const refused = SECTION_FIELDS[section].some(
        (spec) => partsOf(section, spec.key).origin === "field",
      );
      return markRules(section) && !refused;
    },
    /**
     * Mark a refusal beside the `section` field `option` names; false when
     * no field of that section takes the option.
     * @param {string} section
     * @param {string | null} option
     * @param {string} text
     */
    markRefusal(section, option, text) {
      const spec = SECTION_FIELDS[section].find((f) => f.option === option);
      if (spec === undefined) {
        return false;
      }
      mark(section, spec.key, text, "refusal");
      return true;
    },
    /** Mark a specific field by section and key. @param {string} section @param {string} key @param {string} text */
    markField(section, key, text) {
      mark(section, key, text, "rule");
    },
    /**
     * Set a path/paths control value programmatically and commit.
     * @param {string} section
     * @param {string} key
     * @param {string} path
     * @param {boolean} [windows]
     * @param {string | null} [folder]
     */
    applyListPath(section, key, path, windows = false, folder = null) {
      const parts = partsOf(section, key);
      const keyOf = (entry) =>
        pathKey(
          folder !== null
            ? canonicalBankPath(folder, entry)
            : normalizeRelPath(entry, windows),
          windows,
        );
      const targetKey = keyOf(path);
      parts.control.value =
        parts.spec.kind === "paths" && parts.control.value.trim()
          ? parts.control.value
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean)
              .some((line) => keyOf(line) === targetKey)
            ? parts.control.value
            : `${parts.control.value.trimEnd()}\n${path}`
          : path;
      changed(section, parts.spec);
    },
  };
}
