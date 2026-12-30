// Concurrency and request-generation regressions for bank editor close and
// bank-answers lookups.
import assert from "node:assert/strict";
import test from "node:test";

import { deferred, mouse, settle } from "./dom_helpers.mjs";
import { SAMPLE, byId, envelope, opened } from "./run_page.mjs";

test("bank editor Close supersedes pending read-bank success and repairable error", async () => {
  const pendingSuccess = deferred();
  const pendingRepairable = deferred();
  let reads = 0;
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: ["a.json", "b.json"] },
        rounds: [],
        adopted: false,
      }),
    "read-bank": () => {
      reads += 1;
      if (reads === 1 || reads === 3) {
        return envelope("read-bank", { text: '{"themes":{},"entries":[]}' });
      }
      return reads === 2 ? pendingSuccess.promise : pendingRepairable.promise;
    },
  });

  // Open a.json (read 1), start editing b.json (read 2), then click Close.
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit a.json"]'),
    "click",
  );
  await settle();
  assert.equal(byId(page, "bank-editor").hidden, false);

  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit b.json"]'),
    "click",
  );
  await settle();
  mouse(page.win, byId(page, "bank-close"), "click");
  await settle();
  assert.equal(byId(page, "bank-editor").hidden, true);

  // Stale read-bank success must not reopen the bank editor.
  pendingSuccess.resolve(
    envelope("read-bank", { text: '{"themes":{},"entries":[{"answer":"B"}]}' }),
  );
  await settle();
  assert.equal(byId(page, "bank-editor").hidden, true);

  // Reopen a.json (read 3), start editing b.json (read 4), then click Close.
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit a.json"]'),
    "click",
  );
  await settle();
  assert.equal(byId(page, "bank-editor").hidden, false);

  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit b.json"]'),
    "click",
  );
  await settle();
  mouse(page.win, byId(page, "bank-close"), "click");
  await settle();
  assert.equal(byId(page, "bank-editor").hidden, true);

  // Stale repairable read-bank error must not prompt to repair or reopen.
  pendingRepairable.resolve(
    envelope("read-bank", { repairable: "bom" }, 2, "UTF-8 BOM detected\n"),
  );
  await settle();
  assert.equal(byId(page, "confirm-dialog").hidden, true);
  assert.equal(byId(page, "bank-editor").hidden, true);
});

test("removing the last bank supersedes an in-flight bank-answers lookup", async () => {
  const pendingLookup = deferred();
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: ["local.json"] },
        rounds: [],
        adopted: false,
      }),
    "bank-answers": () => pendingLookup.promise,
  });

  // Remove the only bank while the initial bank-answers lookup is in flight.
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Remove local.json"]'),
    "click",
  );
  await settle();
  assert.deepEqual(page.app.state.session.banks, []);

  // Resolving the stale bank-answers reply must not repopulate themes/answers.
  pendingLookup.resolve(
    envelope("bank-answers", {
      themes: { space: 1 },
      answers: [{ answer: "STALE", theme: "space", written: "STALE" }],
      total: 1,
      bank_errors: [],
    }),
  );
  await settle();
  assert.equal(byId(page, "theme-list").children.length, 0);
  assert.equal(byId(page, "answer-list").children.length, 0);
  assert.equal(page.doc.querySelectorAll("#pin-choices option").length, 0);
});
