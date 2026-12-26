// app_run_extras.js: wiring for the inline plain-text list editor, source
// grid editor, and chunked full-report viewer (split out so app_runs.js stays
// well under the file length limit).

import { isInsideProject, folderName } from "./paths.js";
import { addRound, roundFolder, roundNumbers } from "./rounds.js";
import {
  mountGridEditor,
  mountListEditor,
  mountReportViewer,
} from "./ui_editors.js";

const PLAIN_EXTS = Object.freeze([".txt", ".lst", ".dict", ".words", ".csv"]);

function isEditableList(folder, path) {
  if (typeof path !== "string" || !isInsideProject(folder, path)) {
    return false;
  }
  const lower = path.toLowerCase();
  return PLAIN_EXTS.some((ext) => lower.endsWith(ext));
}

/**
 * Mount the list editor, grid editor, and full-report viewer against `ctx`.
 * @param {Document} doc
 * @param {any} ctx
 */
export function mountRunExtras(doc, ctx) {
  const byId = (id) => /** @type {any} */ (doc.getElementById(id));

  const listEditor = mountListEditor(
    doc,
    {
      panel: byId("list-editor"),
      label: byId("list-editor-label"),
      path: byId("list-editor-path"),
      text: byId("list-editor-text"),
      error: byId("list-editor-error"),
      save: byId("list-editor-save"),
      revert: byId("list-editor-revert"),
      close: byId("list-editor-close"),
    },
    {
      async onSave(req) {
        const epoch = ctx.epoch();
        const reply = await ctx.ask("save-list", {
          folder: ctx.state.folder,
          path: req.path,
          text: req.text,
          create: req.create,
        });
        if (reply === null || epoch !== ctx.epoch()) {
          return false;
        }
        if (reply.exit !== 0) {
          listEditor.showError(reply.report.trim());
          return false;
        }
        ctx.applyListPath(req.section, req.key, reply.result.path);
        ctx.say(`Saved ${reply.result.path}.`);
        return true;
      },
    },
  );

  const gridEditor = mountGridEditor(
    doc,
    {
      panel: byId("grid-editor"),
      label: byId("grid-editor-label"),
      cells: byId("grid-editor-cells"),
      error: byId("grid-editor-error"),
      save: byId("grid-editor-save"),
      close: byId("grid-editor-close"),
    },
    {
      async onSave(round, rows, sha256) {
        const epoch = ctx.epoch();
        const reply = await ctx.ask("save-grid", {
          folder: ctx.state.folder,
          round,
          rows,
          expected_sha256: sha256,
        });
        if (reply === null || epoch !== ctx.epoch()) {
          return false;
        }
        if (reply.exit !== 0) {
          gridEditor.showError(reply.report.trim());
          return false;
        }
        const nextRound = reply.result.round;
        ctx.state.rounds = addRound(ctx.state.rounds, nextRound);
        ctx.commit({ current_round: nextRound });
        ctx.onSavedGrid(reply, nextRound);
        ctx.say(`Saved edited source grid as round ${nextRound}.`);
        return true;
      },
    },
  );

  const reportViewer = mountReportViewer(
    doc,
    {
      panel: byId("report-full-viewer"),
      info: byId("report-full-info"),
      prev: byId("report-full-prev"),
      next: byId("report-full-next"),
      close: byId("report-full-close"),
      text: byId("report-full-text"),
    },
    {
      async loadChunk(offset, sha256) {
        const target = ctx.activeReport();
        if (target === null || ctx.state.folder === null) {
          return null;
        }
        const epoch = ctx.epoch();
        const payload = {
          folder: ctx.state.folder,
          ...(target.round !== null
            ? { round: target.round }
            : { kind: target.kind }),
          ...(offset > 0 ? { offset } : {}),
          ...(sha256 === undefined ? {} : { expected_sha256: sha256 }),
        };
        const reply = await ctx.ask("read-report", payload);
        if (reply === null || epoch !== ctx.epoch()) {
          return null;
        }
        if (reply.exit !== 0) {
          ctx.say(reply.report.trim());
          return null;
        }
        return reply.result;
      },
    },
  );

  /** Open an existing project-local plain-text list for editing. */
  async function editList(section, key, current) {
    if (ctx.state.folder === null) {
      return;
    }
    const candidates = Array.isArray(current)
      ? current
      : typeof current === "string"
        ? [current]
        : [];
    const target = candidates.find((p) => isEditableList(ctx.state.folder, p));
    if (target === undefined) {
      ctx.say(
        "No project-local plain-text list to edit. Click New list to create one.",
      );
      return;
    }
    const epoch = ctx.epoch();
    const reply = await ctx.ask("read-list", {
      folder: ctx.state.folder,
      path: target,
    });
    if (reply === null || epoch !== ctx.epoch()) {
      return;
    }
    if (reply.exit !== 0) {
      ctx.say(reply.report.trim());
      return;
    }
    listEditor.openExisting(section, key, reply.result.path, reply.result.text);
  }

  /** Open the source grid editor for `round`. */
  async function editGrid(round) {
    if (ctx.state.folder === null || round === 0) {
      return;
    }
    const epoch = ctx.epoch();
    const reply = await ctx.ask("read-grid", {
      folder: ctx.state.folder,
      round,
    });
    if (reply === null || epoch !== ctx.epoch()) {
      return;
    }
    if (reply.exit !== 0) {
      ctx.say(reply.report.trim());
      return;
    }
    gridEditor.open(
      reply.result.round,
      reply.result.rows,
      reply.result.strays,
      reply.result.sha256,
    );
  }

  async function exportSvg() {
    const round = ctx.currentRound();
    if (ctx.state.folder === null || round === 0) {
      ctx.say("Fill or pick a round before exporting.");
      return;
    }
    const svgPath = ctx.activeSvgPath();
    if (svgPath === null) {
      ctx.say("The current view has no SVG to export.");
      return;
    }
    const reply = await ctx.ask("save-file", {
      source: `${ctx.state.folder}/${svgPath}`,
      suggested_name: `${folderName(ctx.state.folder)} round ${round}.svg`,
    });
    if (reply !== null && reply.path !== null) {
      ctx.say(`Saved a copy as ${folderName(reply.path)}.`);
    }
  }

  async function exportGridJson() {
    const round = ctx.currentRound();
    if (ctx.state.folder === null || round === 0) {
      ctx.say("Fill or pick a round before exporting.");
      return;
    }
    const reply = await ctx.ask("save-file", {
      source: `${ctx.state.folder}/${roundFolder(round)}/grid_source.json`,
      suggested_name: `${folderName(ctx.state.folder)} round ${round}.json`,
    });
    if (reply !== null && reply.path !== null) {
      ctx.say(`Saved a copy as ${folderName(reply.path)}.`);
    }
  }

  async function revealRound() {
    const round = ctx.currentRound();
    if (ctx.state.folder === null || round === 0) {
      return;
    }
    await ctx.ask("reveal", {
      path: `${ctx.state.folder}/${roundFolder(round)}`,
    });
  }

  async function deleteRound() {
    const round = ctx.currentRound();
    if (ctx.state.folder === null || round === 0) {
      return;
    }
    const epoch = ctx.epoch();
    const folder = ctx.state.folder;
    const ok =
      ctx.confirm === undefined ||
      (await ctx.confirm(
        `Delete round ${round} permanently? This removes ${roundFolder(round)}/ from disk.`,
        "Delete",
      ));
    if (!ok || epoch !== ctx.epoch() || ctx.state.folder === null) {
      return;
    }
    const reply = await ctx.ask("delete-round", {
      folder,
      round,
    });
    if (reply === null || epoch !== ctx.epoch()) {
      return;
    }
    if (reply.exit !== 0) {
      ctx.say(reply.report.trim());
      return;
    }
    ctx.state.rounds = roundNumbers(reply.result.rounds);
    ctx.commit({ current_round: reply.result.current_round });
    ctx.onDeletedRound();
    ctx.say(`Deleted round ${round}.`);
  }

  return {
    listEditor,
    gridEditor,
    reportViewer,
    editList,
    editGrid,
    exportSvg,
    exportGridJson,
    revealRound,
    deleteRound,
    closeAll() {
      listEditor.close();
      gridEditor.close();
      reportViewer.close();
    },
  };
}
