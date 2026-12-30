// Concurrency and request-generation regressions for grid editing,
// round switching, and queued runs behind save-grid.
import assert from "node:assert/strict";
import test from "node:test";

import { deferred, mouse, settle } from "./dom_helpers.mjs";
import { SAMPLE, byId, envelope, opened, status } from "./run_page.mjs";

test("editGrid ignores stale read-grid success and error replies after closeGrid", async () => {
  const firstRead = deferred();
  const secondRead = deferred();
  let reads = 0;
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, current_round: 1 },
        rounds: [1, 2],
        adopted: false,
      }),
    preview: () =>
      envelope("preview", {
        svg: "<svg></svg>",
        svg_path: "round_002/preview.svg",
      }),
    "read-grid": () => {
      reads += 1;
      return reads === 1 ? firstRead.promise : secondRead.promise;
    },
  });

  // Start editGrid(1), then switch to round 2 (which calls closeGrid()).
  mouse(page.win, byId(page, "round-edit-grid"), "click");
  await settle();
  mouse(page.win, byId(page, "round-forward"), "click");
  await settle();
  assert.equal(page.app.state.session.current_round, 2);

  // Stale success reply from round 1 must not reopen the grid editor.
  firstRead.resolve(
    envelope("read-grid", {
      round: 1,
      rows: ["AB"],
      strays: [],
      sha256: "a".repeat(64),
    }),
  );
  await settle();
  assert.equal(byId(page, "grid-editor").hidden, true);

  // Start editGrid(2), then switch back to round 1 (calling closeGrid()).
  mouse(page.win, byId(page, "round-edit-grid"), "click");
  await settle();
  mouse(page.win, byId(page, "round-back"), "click");
  await settle();

  // Stale error reply from round 2 must not overwrite status or open editor;
  // once the queue drains, the queued preview for round 1 reports cleanly.
  secondRead.resolve(envelope("read-grid", {}, 2, "stale read-grid failure\n"));
  await settle();
  assert.equal(byId(page, "grid-editor").hidden, true);
  assert.equal(status(page), "Showing round 1.");
});

test("save-grid after pickRound records new round without hijacking switched round", async () => {
  const saveDef = deferred();
  const previewDef = deferred();
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, current_round: 1 },
        rounds: [1, 2],
        adopted: false,
      }),
    "read-grid": () =>
      envelope("read-grid", {
        round: 1,
        rows: ["AB"],
        strays: [],
        sha256: "a".repeat(64),
      }),
    "save-grid": () => saveDef.promise,
    preview: () => previewDef.promise,
  });

  // Open grid editor for round 1 and start save-grid (held in flight).
  mouse(page.win, byId(page, "round-edit-grid"), "click");
  await settle();
  mouse(page.win, byId(page, "grid-editor-save"), "click");
  await settle();

  // Switch to round 2 while save-grid is still in flight (closes editor & queues preview).
  mouse(page.win, byId(page, "round-forward"), "click");
  await settle();
  assert.equal(page.app.state.session.current_round, 2);
  assert.equal(byId(page, "grid-editor").hidden, true);

  // Resolve save-grid: round 3 is added to state.rounds, but current_round stays 2.
  saveDef.resolve(
    envelope("save-grid", {
      round: 3,
      svg: "<svg>3</svg>",
      svg_path: "round_003/preview.svg",
      report_path: "round_003/report.txt",
    }),
  );
  await settle();
  assert.deepEqual(page.app.state.rounds, [1, 2, 3]);
  assert.equal(page.app.state.session.current_round, 2);
  assert.match(byId(page, "round-label").textContent, /2.*3/);

  // Resolve queued preview for round 2: labeled as round 2.
  previewDef.resolve(
    envelope("preview", {
      svg: "<svg>2</svg>",
      svg_path: "round_002/preview.svg",
    }),
  );
  await settle();
  assert.equal(status(page), "Showing round 2.");
});

test("queued gaps run keeps its requested round label after concurrent save-grid advances current_round", async () => {
  const saveDef = deferred();
  const gapsDef = deferred();
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, current_round: 1 },
        rounds: [1],
        adopted: false,
      }),
    "read-grid": () =>
      envelope("read-grid", {
        round: 1,
        rows: ["AB"],
        strays: [],
        sha256: "a".repeat(64),
      }),
    "save-grid": () => saveDef.promise,
    gaps: () => gapsDef.promise,
  });

  // Start save-grid on round 1 while keeping the editor open.
  mouse(page.win, byId(page, "round-edit-grid"), "click");
  await settle();
  mouse(page.win, byId(page, "grid-editor-save"), "click");
  await settle();

  // Queue a gaps run on round 1 behind save-grid.
  mouse(page.win, byId(page, "run-gaps"), "click");
  await settle();

  // save-grid finishes first and advances current_round to 2.
  saveDef.resolve(
    envelope("save-grid", {
      round: 2,
      svg: "<svg>2</svg>",
      svg_path: "round_002/preview.svg",
      report_path: "round_002/report.txt",
    }),
  );
  await settle();
  assert.deepEqual(page.app.state.rounds, [1, 2]);
  assert.equal(page.app.state.session.current_round, 2);

  // Queued gaps reply for round 1 must report round 1, not round 2.
  gapsDef.resolve(
    envelope("gaps", {
      gaps: [{ row: 0 }],
      report_path: ".cw_app_reports/last-gaps.txt",
    }),
  );
  await settle();
  assert.equal(status(page), "Gaps on round 1: 1 group listed.");
});

test("grid editor Close and save-grid supersede pending read-grid replies", async () => {
  const pendingReadOnClose = deferred();
  const pendingReadOnSave = deferred();
  const saveDef = deferred();
  let reads = 0;
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: { ...SAMPLE, current_round: 1 },
        rounds: [1],
        adopted: false,
      }),
    "read-grid": () => {
      reads += 1;
      if (reads === 1 || reads === 3) {
        return envelope("read-grid", {
          round: 1,
          rows: ["AB"],
          strays: [],
          sha256: "a".repeat(64),
        });
      }
      return reads === 2
        ? pendingReadOnClose.promise
        : pendingReadOnSave.promise;
    },
    "save-grid": () => saveDef.promise,
  });

  // Open grid editor (read 1), start a second read-grid (read 2), then click Close.
  mouse(page.win, byId(page, "round-edit-grid"), "click");
  await settle();
  assert.equal(byId(page, "grid-editor").hidden, false);
  mouse(page.win, byId(page, "round-edit-grid"), "click");
  await settle();
  mouse(page.win, byId(page, "grid-editor-close"), "click");
  assert.equal(byId(page, "grid-editor").hidden, true);

  // Stale read-grid (read 2) resolving after Close must not reopen the editor.
  pendingReadOnClose.resolve(
    envelope("read-grid", {
      round: 1,
      rows: ["CD"],
      strays: [],
      sha256: "b".repeat(64),
    }),
  );
  await settle();
  assert.equal(byId(page, "grid-editor").hidden, true);

  // Reopen grid editor (read 3), trigger save-grid + a pending read-grid (read 4).
  mouse(page.win, byId(page, "round-edit-grid"), "click");
  await settle();
  assert.equal(byId(page, "grid-editor").hidden, false);
  mouse(page.win, byId(page, "grid-editor-save"), "click");
  await settle();
  mouse(page.win, byId(page, "round-edit-grid"), "click");
  await settle();

  // Completing save-grid closes the editor and bumps gridRequest.
  saveDef.resolve(
    envelope("save-grid", {
      round: 2,
      svg: "<svg>2</svg>",
      svg_path: "round_002/preview.svg",
      report_path: "round_002/report.txt",
    }),
  );
  await settle();
  assert.equal(byId(page, "grid-editor").hidden, true);

  // Stale read-grid (read 4) resolving after save-grid must not reopen the editor.
  pendingReadOnSave.resolve(
    envelope("read-grid", {
      round: 1,
      rows: ["EF"],
      strays: [],
      sha256: "c".repeat(64),
    }),
  );
  await settle();
  assert.equal(byId(page, "grid-editor").hidden, true);
});

test("list editor save-list supersedes pending read-list replies", async () => {
  const pendingRead = deferred();
  const saveDef = deferred();
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: {
          ...SAMPLE,
          gaps: { ...SAMPLE.gaps, words: ["lists/a.txt"] },
        },
        rounds: [],
        adopted: false,
      }),
    "read-list": () => pendingRead.promise,
    "save-list": () => saveDef.promise,
  });

  // Open new list editor (clean, so editList skips discard confirm) and start save-list.
  mouse(page.win, byId(page, "setting-gaps-words-new-list"), "click");
  byId(page, "list-editor-path").value = "lists/new.txt";
  mouse(page.win, byId(page, "list-editor-save"), "click");
  await settle();

  // Start a read-list while save-list is still in flight.
  mouse(page.win, byId(page, "setting-gaps-words-edit-list"), "click");
  await settle();

  // Completing save-list closes the editor and bumps listRequest.
  saveDef.resolve(envelope("save-list", { path: "lists/new.txt" }));
  await settle();
  assert.equal(byId(page, "list-editor").hidden, true);

  // Stale read-list resolving after save-list must not reopen the editor.
  pendingRead.resolve(
    envelope("read-list", { path: "lists/a.txt", text: "STALE\n" }),
  );
  await settle();
  assert.equal(byId(page, "list-editor").hidden, true);
});

test("stale save-list after Close does not supersede a later editList read-list", async () => {
  const saveDef = deferred();
  const pendingRead = deferred();
  const page = await opened({
    "open-project": () =>
      envelope("open-project", {
        session: {
          ...SAMPLE,
          gaps: { ...SAMPLE.gaps, words: ["lists/a.txt"] },
        },
        rounds: [],
        adopted: false,
      }),
    "read-list": () => pendingRead.promise,
    "save-list": () => saveDef.promise,
  });

  // Open new list editor (clean, so Close skips discard confirm) and start save-list.
  mouse(page.win, byId(page, "setting-gaps-words-new-list"), "click");
  byId(page, "list-editor-path").value = "lists/new.txt";
  mouse(page.win, byId(page, "list-editor-save"), "click");
  await settle();

  // Close the editor while save-list is still in flight, then open lists/a.txt.
  mouse(page.win, byId(page, "list-editor-close"), "click");
  await settle();
  assert.equal(byId(page, "list-editor").hidden, true);
  mouse(page.win, byId(page, "setting-gaps-words-edit-list"), "click");
  await settle();

  // Stale save-list resolves: settings keep the saved path, but status and
  // listRequest are untouched so the newer read-list still opens the editor.
  const statusBefore = status(page);
  saveDef.resolve(envelope("save-list", { path: "lists/new.txt" }));
  await settle();
  assert.equal(status(page), statusBefore);
  assert.ok(page.app.state.session.gaps.words.includes("lists/new.txt"));

  pendingRead.resolve(
    envelope("read-list", { path: "lists/a.txt", text: "FRESH\n" }),
  );
  await settle();
  assert.equal(byId(page, "list-editor").hidden, false);
  assert.equal(byId(page, "list-editor-text").value, "FRESH\n");
});
