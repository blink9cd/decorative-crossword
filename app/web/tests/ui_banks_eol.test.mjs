// Bank editor line-ending normalization tests (CRLF / lone CR / mixed).
import assert from "node:assert/strict";
import test from "node:test";

import { mountBanks } from "../js/ui_banks.js";
import { loadPage, mouse } from "./dom_helpers.mjs";

function banksPanel() {
  const win = loadPage();
  const doc = win.document;
  const byId = (id) => doc.getElementById(id);
  const events = [];
  const api = mountBanks(
    doc,
    {
      list: byId("bank-list"),
      add: byId("bank-add"),
      errors: byId("bank-errors"),
      themes: byId("theme-list"),
      answers: byId("answer-list"),
      answerPager: byId("answer-pager"),
      answerCount: byId("answer-count"),
      answerPrev: byId("answer-prev"),
      answerNext: byId("answer-next"),
      editor: byId("bank-editor"),
      editorLabel: byId("bank-editor-label"),
      editorText: byId("bank-editor-text"),
      editorError: byId("bank-editor-error"),
      save: byId("bank-save"),
      revert: byId("bank-revert"),
      close: byId("bank-close"),
    },
    {
      canEdit: () => true,
      onAdd: () => events.push("add"),
      onChange: (banks) => events.push(banks),
      onEdit: (path) => events.push(["edit", path]),
      onSave: (path, text) => events.push(["save", path, text]),
      onAnswerPage: (offset) => events.push(["page", offset]),
    },
  );
  return { win, doc, api, events };
}

test("bank editor stays clean when textarea normalizes CRLF or lone CR to LF", () => {
  const { win, doc, api, events } = banksPanel();
  const text = doc.getElementById("bank-editor-text");
  const save = doc.getElementById("bank-save");
  const revert = doc.getElementById("bank-revert");

  // Simulate real browser/WebKit HTMLTextAreaElement.value CRLF/CR -> LF normalization.
  const proto = Object.getPrototypeOf(text);
  const desc = Object.getOwnPropertyDescriptor(proto, "value");
  Object.defineProperty(text, "value", {
    configurable: true,
    get() {
      return desc.get.call(this);
    },
    set(v) {
      desc.set.call(
        this,
        String(v).replaceAll("\r\n", "\n").replaceAll("\r", "\n"),
      );
    },
  });

  const crlf = '{\r\n  "themes": {},\r\n  "entries": []\r\n}\r\n';
  api.openEditor("win.json", crlf);
  assert.equal(save.disabled, true);
  assert.equal(revert.disabled, true);
  assert.equal(api.isDirty("win.json"), false);

  text.value = '{\n  "themes": {},\n  "entries": [{"answer": "NOVA"}]\n}\n';
  text.dispatchEvent(new win.Event("input", { bubbles: true }));
  assert.equal(save.disabled, false);
  assert.equal(api.isDirty("win.json"), true);

  // Revert restores clean state even under textarea LF normalization.
  mouse(win, revert, "click");
  assert.equal(save.disabled, true);
  assert.equal(revert.disabled, true);
  assert.equal(api.isDirty("win.json"), false);

  // Edit again and save: uniform CRLF is restored on Save and markSaved stays clean.
  const updatedLf =
    '{\n  "themes": {},\n  "entries": [{"answer": "NOVA"}]\n}\n';
  const updatedCrlf = updatedLf.replaceAll("\n", "\r\n");
  text.value = updatedLf;
  text.dispatchEvent(new win.Event("input", { bubbles: true }));
  mouse(win, save, "click");
  assert.deepEqual(events.at(-1), ["save", "win.json", updatedCrlf]);
  api.showEditError("win.json", updatedCrlf, "bad");
  assert.equal(doc.getElementById("bank-editor-error").textContent, "bad");
  api.markSaved("win.json", updatedCrlf);
  assert.equal(save.disabled, true);
  assert.equal(doc.getElementById("bank-editor-error").textContent, "");

  // Uniform lone CR is also preserved without false dirty state.
  api.openEditor("mac.json", '{\r"a": 1\r}\r');
  assert.equal(save.disabled, true);
  text.value = '{\n"a": 2\n}\n';
  text.dispatchEvent(new win.Event("input", { bubbles: true }));
  mouse(win, save, "click");
  assert.deepEqual(events.at(-1), ["save", "mac.json", '{\r"a": 2\r}\r']);

  // Mixed line endings normalize to LF without false dirty state.
  for (const mixed of [
    '{\r\n"a": 1\n}\n',
    '{\r\n"a": 1\r}\r',
    '{\r"a": 1\n}\n',
  ]) {
    api.openEditor("mixed.json", mixed);
    assert.equal(save.disabled, true);
    text.value = '{\n"a": 2\n}\n';
    text.dispatchEvent(new win.Event("input", { bubbles: true }));
    mouse(win, save, "click");
    assert.deepEqual(events.at(-1), ["save", "mixed.json", '{\n"a": 2\n}\n']);
  }
});

test("isCurrentSave, markSaved, and showEditError ignore stale save tokens", () => {
  const { win, doc, api } = banksPanel();
  const text = doc.getElementById("bank-editor-text");
  const save = doc.getElementById("bank-save");
  const err = doc.getElementById("bank-editor-error");
  api.openEditor("local.json", '{"a": 1}');
  text.value = '{"a": 2}';
  text.dispatchEvent(new win.Event("input", { bubbles: true }));
  assert.equal(api.isCurrentSave(undefined), true);
  assert.equal(api.isCurrentSave(999), false);

  mouse(win, save, "click");
  assert.equal(save.disabled, true);
  // Stale tokens are ignored by markSaved and showEditError.
  api.markSaved("local.json", '{"a": 2}', 999);
  assert.equal(save.disabled, true);
  api.showEditError("local.json", '{"a": 2}', "stale err", 999);
  assert.equal(err.textContent, "");
  assert.equal(save.disabled, true);
});
