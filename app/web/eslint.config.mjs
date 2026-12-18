// ESLint flat config. `.mjs` so it is parsed as ESM whatever package.json
// says. The presets resolve from this folder's own node_modules.
import js from "@eslint/js";
import globals from "globals";

// The house rules every file here is held to, browser module or Node suite.
const rules = {
  eqeqeq: "error",
  "prefer-const": "error",
  "no-var": "error",
};

// Text safety: bank-derived text reaches the DOM through
// textContent only. These are the DOM's ways of parsing a string as markup.
const HTML_SINKS = "/^(innerHTML|outerHTML)$/";
const textSafety = {
  "no-restricted-syntax": [
    "error",
    {
      selector: `AssignmentExpression > MemberExpression.left[property.name=${HTML_SINKS}]`,
      message: "Set textContent, never innerHTML or outerHTML.",
    },
    {
      selector: `CallExpression[callee.property.name=/^(insertAdjacentHTML|createContextualFragment|writeln|parseFromString|setHTMLUnsafe)$/]`,
      message: "Build nodes and set textContent; never parse text as markup.",
    },
    {
      // `document.write` and every other `write` stay banned, since each can
      // parse markup; only the Clipboard API's `<x>.clipboard.write`, which
      // parses none, is let through, so a result's line can be copied.
      // tests/eslint_rules.test.mjs probes both halves.
      selector: `CallExpression[callee.property.name="write"]:not([callee.object.property.name="clipboard"])`,
      message: "Build nodes and set textContent; never parse text as markup.",
    },
  ],
};

export default [
  js.configs.recommended,
  {
    // The page's modules load as <script type="module"> in the app's window,
    // and the dev mock loads beside them in a staged copy.
    files: ["**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: globals.browser,
    },
    rules: { ...rules, ...textSafety },
  },
  {
    // Every `.mjs` runs under Node: the `node --test` suites, the Playwright
    // specs and config, the staging script, and this file.
    files: ["**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: globals.node,
    },
    rules,
  },
  {
    // The browser specs also hand callbacks to page.evaluate, which run in
    // the page, where `window` and `document` are the page's own.
    files: ["tests/e2e/**/*.mjs"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
];
