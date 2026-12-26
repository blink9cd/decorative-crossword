// The in-page confirmation dialog: inert background, focus trap, Escape
// isolation, focus restoration, and open-state reporting.
import assert from "node:assert/strict";
import test from "node:test";

import { mountConfirmDialog } from "../js/ui_confirm.js";
import { loadPage, mouse } from "./dom_helpers.mjs";

function mount() {
  const win = loadPage();
  const doc = win.document;
  const els = {
    overlay: /** @type {HTMLElement} */ (doc.getElementById("confirm-dialog")),
    message: /** @type {HTMLElement} */ (doc.getElementById("confirm-message")),
    cancel: /** @type {HTMLButtonElement} */ (
      doc.getElementById("confirm-cancel")
    ),
    accept: /** @type {HTMLButtonElement} */ (
      doc.getElementById("confirm-accept")
    ),
  };
  const dialog = mountConfirmDialog(doc, els);
  return { win, doc, els, dialog };
}

test("ask marks header and main inert without touching workspace, and restores them on Cancel, Discard, and Escape", async () => {
  const { win, doc, els, dialog } = mount();
  const header = doc.querySelector("header");
  const main = doc.querySelector("main");
  const workspace = doc.getElementById("workspace");

  // Case 1: workspace starts inert (no project open); Cancel restores header/main.
  assert.equal(header.hasAttribute("inert"), false);
  assert.equal(main.hasAttribute("inert"), false);
  assert.equal(workspace.hasAttribute("inert"), true);
  assert.equal(dialog.isOpen(), false);

  const first = dialog.ask("Discard edits?");
  assert.equal(dialog.isOpen(), true);
  assert.equal(header.hasAttribute("inert"), true);
  assert.equal(main.hasAttribute("inert"), true);
  assert.equal(workspace.hasAttribute("inert"), true);
  mouse(win, els.cancel, "click");
  assert.equal(await first, false);
  assert.equal(dialog.isOpen(), false);
  assert.equal(header.hasAttribute("inert"), false);
  assert.equal(main.hasAttribute("inert"), false);
  assert.equal(workspace.hasAttribute("inert"), true);

  // Case 2: workspace is active (project open); Discard restores header/main and leaves workspace active.
  workspace.toggleAttribute("inert", false);
  const second = dialog.ask("Discard edits?");
  assert.equal(header.hasAttribute("inert"), true);
  assert.equal(main.hasAttribute("inert"), true);
  assert.equal(workspace.hasAttribute("inert"), false);
  mouse(win, els.accept, "click");
  assert.equal(await second, true);
  assert.equal(header.hasAttribute("inert"), false);
  assert.equal(main.hasAttribute("inert"), false);
  assert.equal(workspace.hasAttribute("inert"), false);

  // Case 3: header already inert beforehand; Escape restores its prior inert state.
  header.toggleAttribute("inert", true);
  const third = dialog.ask("Discard edits?");
  assert.equal(header.hasAttribute("inert"), true);
  assert.equal(main.hasAttribute("inert"), true);
  doc.dispatchEvent(
    new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  assert.equal(await third, false);
  assert.equal(header.hasAttribute("inert"), true);
  assert.equal(main.hasAttribute("inert"), false);
});

test("Tab and Shift+Tab trap focus between Cancel and Discard while open", async () => {
  const { win, doc, els, dialog } = mount();
  const pending = dialog.ask("Discard edits?");
  assert.equal(doc.activeElement, els.cancel);

  // Tab from Cancel -> Discard.
  const tab1 = new win.KeyboardEvent("keydown", {
    key: "Tab",
    bubbles: true,
    cancelable: true,
  });
  doc.dispatchEvent(tab1);
  assert.equal(tab1.defaultPrevented, true);
  assert.equal(doc.activeElement, els.accept);

  // Tab from Discard -> Cancel.
  const tab2 = new win.KeyboardEvent("keydown", {
    key: "Tab",
    bubbles: true,
    cancelable: true,
  });
  doc.dispatchEvent(tab2);
  assert.equal(tab2.defaultPrevented, true);
  assert.equal(doc.activeElement, els.cancel);

  // Shift+Tab from Cancel -> Discard.
  const shiftTab1 = new win.KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  doc.dispatchEvent(shiftTab1);
  assert.equal(shiftTab1.defaultPrevented, true);
  assert.equal(doc.activeElement, els.accept);

  // Shift+Tab from Discard -> Cancel.
  const shiftTab2 = new win.KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  doc.dispatchEvent(shiftTab2);
  assert.equal(shiftTab2.defaultPrevented, true);
  assert.equal(doc.activeElement, els.cancel);

  // If focus moves outside both buttons, Tab lands on Cancel and Shift+Tab lands on Discard.
  els.cancel.blur();
  doc.dispatchEvent(
    new win.KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(doc.activeElement, els.cancel);

  els.cancel.blur();
  doc.dispatchEvent(
    new win.KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(doc.activeElement, els.accept);

  // Other keys do not close the dialog.
  doc.dispatchEvent(
    new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  assert.equal(dialog.isOpen(), true);

  mouse(win, els.cancel, "click");
  assert.equal(await pending, false);
});

test("Escape stops immediate propagation so document-level listeners do not also fire", async () => {
  const { win, doc, dialog } = mount();
  let laterCalled = 0;
  doc.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      laterCalled += 1;
    }
  });

  // When dialog is closed, Escape reaches later document listeners.
  doc.dispatchEvent(
    new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  assert.equal(laterCalled, 1);

  // When dialog is open, Escape closes the dialog and stops propagation.
  const pending = dialog.ask("Discard edits?");
  doc.dispatchEvent(
    new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  assert.equal(await pending, false);
  assert.equal(laterCalled, 1);
});

test("finish restores focus to the prior activeElement only when connected and focusable", async () => {
  const { win, doc, els, dialog } = mount();
  const trigger = doc.getElementById("project-open");

  // Restores focus to a connected, visible, enabled button.
  trigger.focus();
  assert.equal(doc.activeElement, trigger);
  const first = dialog.ask("Discard edits?");
  assert.equal(doc.activeElement, els.cancel);
  mouse(win, els.cancel, "click");
  assert.equal(await first, false);
  assert.equal(doc.activeElement, trigger);

  // Does not focus a button that became disabled while the dialog was open.
  trigger.focus();
  const second = dialog.ask("Discard edits?");
  trigger.disabled = true;
  mouse(win, els.cancel, "click");
  assert.equal(await second, false);
  assert.notEqual(doc.activeElement, trigger);
  trigger.disabled = false;

  // Does not focus a button that became hidden while the dialog was open.
  trigger.focus();
  const third = dialog.ask("Discard edits?");
  trigger.hidden = true;
  mouse(win, els.cancel, "click");
  assert.equal(await third, false);
  assert.notEqual(doc.activeElement, trigger);
  trigger.hidden = false;

  // Does not focus a button that was removed from the document while open.
  const temp = doc.createElement("button");
  doc.body.append(temp);
  temp.focus();
  const fourth = dialog.ask("Discard edits?");
  temp.remove();
  mouse(win, els.cancel, "click");
  assert.equal(await fourth, false);
  assert.notEqual(doc.activeElement, temp);

  // Does not focus a button inside a hidden, inert, or disabled-fieldset ancestor.
  for (const makeWrapper of [
    () => {
      const div = doc.createElement("div");
      div.hidden = true;
      return div;
    },
    () => {
      const div = doc.createElement("div");
      div.setAttribute("inert", "");
      return div;
    },
    () => {
      const fs = doc.createElement("fieldset");
      fs.disabled = true;
      return fs;
    },
  ]) {
    const wrapper = doc.createElement("div");
    const btn = doc.createElement("button");
    wrapper.append(btn);
    doc.body.append(wrapper);
    btn.focus();
    const pending = dialog.ask("Discard edits?");
    const blocked = makeWrapper();
    wrapper.replaceWith(blocked);
    blocked.append(btn);
    mouse(win, els.cancel, "click");
    assert.equal(await pending, false);
    assert.notEqual(doc.activeElement, btn);
    blocked.remove();
  }

  // Handles null doc.activeElement gracefully.
  Object.defineProperty(doc, "activeElement", {
    configurable: true,
    get: () => null,
  });
  const fifth = dialog.ask("Discard edits?");
  assert.equal(await dialog.ask("Second prompt?"), false);
  mouse(win, els.cancel, "click");
  assert.equal(await fifth, false);
});
