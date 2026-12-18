// Opening a project whose session the page cannot draw as it stands: a mask
// past MAX_SIDE (a hand-edited or shared session.json), or one the backend
// already judged at fault. The project still opens whole, so it can be fixed.
import assert from "node:assert/strict";
import test from "node:test";

import { SAMPLE, byId, envelope, opened, status } from "./run_page.mjs";

/** The texts of the mask's problem list. */
const problems = (page) =>
  [...page.doc.querySelectorAll("#mask-errors li")].map((li) => li.textContent);

/** An open-project answer holding the sample with `mask`, and the backend's list. */
const openWith = (mask, maskErrors) => ({
  "open-project": () =>
    envelope("open-project", {
      session: { ...SAMPLE, mask },
      rounds: [1],
      adopted: false,
      mask_errors: maskErrors,
    }),
});

for (const [name, mask, reason] of [
  [
    "26 rows",
    Array.from({ length: 26 }, () => "..."),
    "the picture has 26 rows; at most 25",
  ],
  [
    "26 columns",
    [".".repeat(26), ".".repeat(26)],
    "the picture has 26 columns; at most 25",
  ],
]) {
  test(`a project whose mask has ${name} opens whole, with no cells drawn`, async () => {
    const page = await opened(
      openWith(mask, [{ line: null, reason: "the backend's size verdict" }]),
    );
    assert.equal(status(page), "Opened Sample.");
    assert.equal(byId(page, "project-name").textContent, "Sample");
    assert.equal(byId(page, "workspace").hasAttribute("inert"), false);
    assert.equal(page.doc.querySelectorAll("#mask-grid button").length, 0);
    // The page's own size verdict stands in for the backend's, never beside it.
    assert.deepEqual(problems(page), [reason]);
    // Every later step of showing the project ran: pins, banks, rounds.
    assert.equal(
      page.doc.querySelectorAll("#pin-list li").length,
      SAMPLE.pins.length,
    );
    assert.deepEqual(page.app.state.rounds, [1]);
    assert.equal(
      page.posted.filter((message) => message.action === "bank-answers").length,
      1,
    );
  });
}

test("a project opens showing the mask problems the backend found", async () => {
  const page = await opened(
    openWith(SAMPLE.mask, [{ line: 2, reason: "the row is short" }]),
  );
  assert.deepEqual(problems(page), ["line 2: the row is short"]);
});

test("an open-project answer with no mask_errors lists no problems", async () => {
  const page = await opened();
  assert.deepEqual(problems(page), []);
});

test("an adopted folder's imported grid shows as its round, with any warning", async () => {
  const warning = "round 1 has no preview: the grid is not JSON";
  const page = await opened({
    "open-project": () => ({
      ...envelope("open-project", {
        session: { ...SAMPLE, current_round: 1 },
        rounds: [1],
        adopted: true,
      }),
      warnings: [warning],
    }),
  });
  assert.equal(status(page), `Adopted Sample. ${warning}`);
  assert.deepEqual(page.app.state.rounds, [1]);
  assert.equal(page.app.state.session.current_round, 1);
});
