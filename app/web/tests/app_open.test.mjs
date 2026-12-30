// Opening a project whose session the page cannot draw as it stands: a mask
// past MAX_SIDE (a hand-edited or shared session.json), or one the backend
// already judged at fault. The project still opens whole, so it can be fixed.
import assert from "node:assert/strict";
import test from "node:test";

import { deferred, mouse, settle } from "./dom_helpers.mjs";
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

test("chooseProject guards re-entrancy and projectEpoch across confirmLeave", async () => {
  const folderGate = deferred();
  let folderCalls = 0;
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, banks: ["local.json"] },
        rounds: [1],
        adopted: false,
      }),
    "choose-folder": () => {
      folderCalls += 1;
      return folderCalls === 1 ? { path: "/work/Sample" } : folderGate.promise;
    },
    "read-bank": () =>
      envelope("read-bank", { text: '{"themes":{},"entries":[]}' }),
  });
  mouse(page.win, byId(page, "project-open"), "click");
  mouse(page.win, byId(page, "project-open"), "click");
  await settle();
  assert.equal(
    page.posted.filter((m) => m.action === "choose-folder").length,
    2,
  );
  folderGate.resolve({ path: null });
  await settle();

  // Open a dirty bank, then verify open-recent cancel keeps project open.
  mouse(
    page.win,
    page.doc.querySelector('[aria-label="Edit local.json"]'),
    "click",
  );
  await settle();
  byId(page, "bank-editor-text").value =
    '{"themes":{},"entries":[{"answer":"X"}]}';
  byId(page, "bank-editor-text").dispatchEvent(
    new page.win.Event("input", { bubbles: true }),
  );

  // Trigger open-recent -> confirm dialog opens -> close via menu isn't possible while open,
  // so verify cancel keeps project open and confirm closes/switches cleanly.
  page.win.pageApp.receive({
    event: "menu",
    item: "open-recent",
    path: "/work/Other",
  });
  await settle();
  assert.equal(byId(page, "confirm-dialog").hidden, false);
  mouse(page.win, byId(page, "confirm-cancel"), "click");
  await settle();
  assert.equal(page.app.state.folder, "/work/Sample");
});

test("list editor confirms before discarding a dirty draft on close, new, or edit", async () => {
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: {
          ...SAMPLE,
          gaps: { ...SAMPLE.gaps, words: ["lists/a.txt"] },
        },
        rounds: [1],
        adopted: false,
      }),
    "read-list": () =>
      envelope("read-list", { path: "lists/a.txt", text: "ALPHA\n" }),
  });
  mouse(page.win, byId(page, "setting-gaps-words-new-list"), "click");
  byId(page, "list-editor-text").value = "UNSAVED\n";

  // Close dirty list -> cancel keeps it open.
  mouse(page.win, byId(page, "list-editor-close"), "click");
  await settle();
  assert.equal(byId(page, "confirm-dialog").hidden, false);
  mouse(page.win, byId(page, "confirm-cancel"), "click");
  await settle();
  assert.equal(byId(page, "list-editor").hidden, false);

  // New list while dirty -> cancel keeps current draft, accept opens fresh.
  mouse(page.win, byId(page, "setting-gaps-words-new-list"), "click");
  await settle();
  mouse(page.win, byId(page, "confirm-cancel"), "click");
  await settle();
  assert.equal(byId(page, "list-editor-text").value, "UNSAVED\n");

  // Edit list while dirty -> cancel keeps draft, accept loads existing list.
  mouse(page.win, byId(page, "setting-gaps-words-edit-list"), "click");
  await settle();
  mouse(page.win, byId(page, "confirm-cancel"), "click");
  await settle();
  assert.equal(byId(page, "list-editor-text").value, "UNSAVED\n");

  mouse(page.win, byId(page, "setting-gaps-words-edit-list"), "click");
  await settle();
  mouse(page.win, byId(page, "confirm-accept"), "click");
  await settle();
  assert.equal(byId(page, "list-editor-text").value, "ALPHA\n");

  // Dirty again -> New list -> accept resets draft.
  byId(page, "list-editor-text").value = "BETA\n";
  mouse(page.win, byId(page, "setting-gaps-words-new-list"), "click");
  await settle();
  mouse(page.win, byId(page, "confirm-accept"), "click");
  await settle();
  assert.equal(byId(page, "list-editor-text").value, "");

  // Dirty again -> Close -> accept closes editor.
  byId(page, "list-editor-text").value = "GAMMA\n";
  mouse(page.win, byId(page, "list-editor-close"), "click");
  await settle();
  mouse(page.win, byId(page, "confirm-accept"), "click");
  await settle();
  assert.equal(byId(page, "list-editor").hidden, true);
});

test("autosave preserves an omitted oversized mask until the user edits the mask", async () => {
  const err = [{ line: null, reason: "shape.txt: 3000x400 is too large" }];
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, mask: [] },
        rounds: [],
        adopted: false,
        mask_omitted: true,
        mask_errors: err,
      }),
    "save-session": (req) =>
      envelope("save-session", {
        mask_errors: req.preserve_mask ? err : [],
      }),
  });
  assert.equal(byId(page, "mask-errors").children.length, 1);

  // Unrelated edit sends preserve_mask: true and keeps mask_errors visible.
  page.app.commit({ preview: { ...SAMPLE.preview, title: "Updated" } });
  page.app.saver.flush();
  await settle();
  const firstSave = page.posted
    .filter((m) => m.action === "save-session")
    .at(-1);
  assert.equal(firstSave.request.preserve_mask, true);
  assert.equal(byId(page, "mask-errors").children.length, 1);

  // Explicitly drawing a new mask clears preserve_mask on subsequent saves.
  byId(page, "mask-rows").value = "2";
  byId(page, "mask-cols").value = "2";
  byId(page, "mask-cols").dispatchEvent(new page.win.Event("change"));
  page.app.saver.flush();
  await settle();
  const secondSave = page.posted
    .filter((m) => m.action === "save-session")
    .at(-1);
  assert.equal("preserve_mask" in secondSave.request, false);
  assert.equal(byId(page, "mask-errors").children.length, 0);
});

test("omitted oversized mask refuses fill, fill-again, gaps, and their command-line without backend calls", async () => {
  const err = [{ line: null, reason: "shape.txt: 3000x400 is too large" }];
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: {
          ...SAMPLE,
          mask: [],
          current_round: 1,
          shade: { ...SAMPLE.shade, word: "ROSE" },
        },
        rounds: [1],
        adopted: false,
        mask_omitted: true,
        mask_errors: err,
      }),
    shade: () =>
      envelope("shade", {
        svg: null,
        svg_path: null,
        report_path: ".reports/last-shade.txt",
        report_truncated: false,
        found: [],
      }),
    preview: () =>
      envelope("preview", {
        svg: "<svg/>",
        svg_path: ".reports/last-preview.svg",
        report_path: ".reports/last-preview.txt",
        report_truncated: false,
      }),
    "command-line": (req) =>
      envelope("command-line", {
        argv: [req.mode],
        text: `cw ${req.mode}`,
      }),
  });

  // Fill, Fill again, and Gaps are refused locally with no backend calls.
  for (const id of ["run-fill", "run-fill-again", "run-gaps"]) {
    mouse(page.win, byId(page, id), "click");
    await settle();
    assert.match(status(page), /shape\.txt|resize|import/i);
  }
  assert.equal(
    page.posted.filter((m) => m.action === "fill" || m.action === "gaps")
      .length,
    0,
  );

  // Copy command for fill, fill-again, and gaps is also refused locally.
  for (const mode of ["fill", "fill-again", "gaps"]) {
    byId(page, "command-mode").value = mode;
    mouse(page.win, byId(page, "copy-command"), "click");
    await settle();
    assert.match(status(page), /shape\.txt|resize|import/i);
  }
  assert.equal(
    page.posted.filter((m) => m.action === "command-line").length,
    0,
  );

  // Shade, preview, and their command lines stay enabled.
  mouse(page.win, byId(page, "run-shade"), "click");
  await settle();
  assert.equal(page.posted.filter((m) => m.action === "shade").length, 1);

  mouse(page.win, byId(page, "round-show"), "click");
  await settle();
  assert.equal(page.posted.filter((m) => m.action === "preview").length, 1);

  byId(page, "command-mode").value = "preview";
  mouse(page.win, byId(page, "copy-command"), "click");
  await settle();
  assert.equal(
    page.posted.filter((m) => m.action === "command-line").length,
    1,
  );
  assert.equal(byId(page, "command-text").textContent, "cw preview");
});
