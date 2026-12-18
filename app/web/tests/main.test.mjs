// The entry point and the shipped page's head: what loads, and under which policy.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { loadPage } from "./dom_helpers.mjs";

test("main.js starts the controller on the page it is loaded into", async () => {
  const win = loadPage();
  globalThis.window = win;
  globalThis.document = win.document;
  try {
    await import("../js/main.js");
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
  // jsdom has no shell, so the controller reports the missing bridge.
  assert.match(
    win.document.getElementById("status").textContent,
    /inside the Decorative Crossword app/,
  );
});

// base-uri and form-action do not fall back to default-src, so they are named.
test("the page loads only its own module, under the spec's CSP", () => {
  const doc = loadPage().document;
  const csp = doc.querySelector('meta[http-equiv="Content-Security-Policy"]');
  assert.equal(
    csp.getAttribute("content"),
    "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'",
  );
  const scripts = [...doc.querySelectorAll("script")].map((s) => [
    s.type,
    s.getAttribute("src"),
  ]);
  assert.deepEqual(scripts, [["module", "js/main.js"]]);
});

// The app ships index.html, css/, and js/ only, so the page may
// name nothing else (dev/ and tests/ above all).
test("the shipped page names only css/, js/, or data: resources", () => {
  const doc = loadPage().document;
  const refs = [...doc.querySelectorAll("[src], [href]")].map(
    (el) => el.getAttribute("src") ?? el.getAttribute("href"),
  );
  assert.ok(refs.length > 0);
  for (const ref of refs) {
    assert.match(ref, /^(css\/|js\/|data:)/, ref);
  }
});

test("every module imports only a sibling module in js/", () => {
  const folder = new URL("../js/", import.meta.url);
  const specifier =
    /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm;
  let checked = 0;
  for (const name of readdirSync(folder).filter((f) => f.endsWith(".js"))) {
    const source = readFileSync(new URL(name, folder), "utf8");
    for (const [, target] of source.matchAll(specifier)) {
      assert.match(target, /^\.\/[^/]+\.js$/, `${name} imports ${target}`);
      checked += 1;
    }
  }
  assert.ok(checked > 0);
});

test("the size fields' limit is not restated in the markup", () => {
  const doc = loadPage().document;
  for (const id of ["mask-rows", "mask-cols"]) {
    assert.equal(doc.getElementById(id).getAttribute("max"), null, id);
  }
});

test("the run regions are shown, their run buttons off until a project opens", () => {
  const doc = loadPage().document;
  for (const id of ["settings-body", "results", "run-elapsed"]) {
    assert.equal(doc.getElementById(id).hidden, false, id);
  }
  for (const id of [
    "run-fill",
    "run-fill-again",
    "run-gaps",
    "run-shade",
    "run-stop",
  ]) {
    assert.equal(doc.getElementById(id).disabled, true, id);
  }
});
