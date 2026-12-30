// ui_results.js: the Results panel: picture, marked cells, report, warnings,
// and the Copy command line.
//
// A run's picture is its SVG text shown as an `<img>` whose source is a
// `data:` URL: an image cannot run the SVG's script
// or load anything, and the page's policy admits `'self'` and `data:` images only. The
// marked cells are drawn beside it as a grid of their own, from the reply's
// structured fields (`overlay.js`), over the round's letters when the page
// knows them; they are not laid over the picture, whose margins and legend
// are the renderer's to change.
//
// A refusal carries no result, so it leaves the picture as it was; a shade of
// a word list answers `svg: null`, so the picture goes and a note says why.
// Every string here came from a run or a file, so each reaches the DOM through
// textContent or an attribute, never as markup.

import { FREE, MASKED, MAX_SIDE } from "./mask.js";
import { overlayFromReply } from "./overlay.js";
import { roundLabel } from "./rounds.js";

/**
 * @typedef {import("./overlay.js").OverlayCell} OverlayCell
 * @typedef {{pins: readonly import("./pins.js").Pin[], mask: readonly string[],
 *   round: number}} ReplyContext
 * @typedef {{navigator: {clipboard?: any}, ClipboardItem?: any}} ClipboardEnv
 * @typedef {{text: string, warnings: readonly string[]}} CommandResult
 * @typedef {{commandText: (mode?: string) => Promise<string | CommandResult | null>,
 *   copied: (ok: boolean, text: string | null, warnings: readonly string[]) => void,
 *   clipboard: ClipboardEnv,
 *   onViewFullReport?: () => void,
 *   onRevealReport?: () => void}} ResultHandlers
 */

/** What the note says with no picture yet. */
const NO_PICTURE_YET = "Fill to draw a grid.";

/** What the note says for a run that draws no picture. */
const NO_PICTURE =
  "This run draws no picture: a word list is ranked, not drawn.";

/** What the note says when a drawing run omits its picture (e.g. reply limit). */
const PICTURE_OMITTED = "No picture shown for this run (see warnings).";

/**
 * `svg` as a `data:` URL, its text percent-encoded, so any character in it
 * (a bank word, a theme name) travels as data an `<img>` decodes.
 * @param {string} svg
 */
export function svgDataUrl(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * The marked-cells grid's size: the round's letter rows when known, else the
 * mask's, grown to hold every marked cell, and never past MAX_SIDE either way,
 * so a mask or a reply too big to be a grid cannot size a huge one.
 * @param {readonly string[] | null} rows
 * @param {readonly string[]} mask
 * @param {readonly OverlayCell[]} cells
 */
export function overlaySize(rows, mask, cells) {
  const lines = rows ?? mask;
  let height = lines.length;
  let width = lines[0]?.length ?? 0;
  for (const { row, col } of cells) {
    height = Math.max(height, row + 1);
    width = Math.max(width, col + 1);
  }
  return { rows: Math.min(height, MAX_SIDE), cols: Math.min(width, MAX_SIDE) };
}

/**
 * Put `textPromise`'s text on the clipboard; true when it got there. Call it
 * straight from the click. With a ClipboardItem the write starts at once,
 * while the click still counts as the operator's, and the text follows as a
 * promise (WebKit's form); without one, `writeText` runs once the text has
 * arrived. An engine that refuses either answers false, and the line stays on
 * the page to copy by hand. A missing line (null) is never written, so the
 * clipboard keeps what it held.
 * @param {{clipboard?: any}} nav the window's navigator
 * @param {Promise<string | null>} textPromise
 * @param {any} [ItemType] the window's ClipboardItem, when it has one
 */
export async function copyText(nav, textPromise, ItemType) {
  if (nav.clipboard === undefined) {
    return false;
  }
  try {
    if (ItemType !== undefined && nav.clipboard.write !== undefined) {
      const blob = textPromise.then((text) => {
        if (text === null) {
          throw new Error("no command line to copy");
        }
        return new Blob([text], { type: "text/plain" });
      });
      // The write may refuse without ever reading the item's promise; this
      // handles its rejection then, and the item still gets `blob` itself.
      blob.catch(() => undefined);
      await nav.clipboard.write([new ItemType({ "text/plain": blob })]);
      return true;
    }
    const text = await textPromise;
    if (text === null) {
      return false;
    }
    await nav.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * A marked cell's label for a screen reader: where, its letter, its marks.
 * @param {number} row
 * @param {number} col
 * @param {string} letter
 * @param {readonly string[]} kinds
 */
function markLabel(row, col, letter, kinds) {
  const parts = [letter, ...kinds].filter(Boolean).join(", ");
  return `row ${row + 1}, column ${col + 1}: ${parts}`;
}

/**
 * Wire the Results panel into `els`.
 * @param {Document} doc
 * @param {{picture: HTMLElement, note: HTMLElement, overlay: HTMLElement,
 *   report: HTMLElement, warnings: HTMLElement, copy: HTMLButtonElement,
 *   command: HTMLElement, section: HTMLElement,
 *   remediesWrap?: HTMLElement, remedies?: HTMLElement,
 *   reportViewFull?: HTMLButtonElement, reportReveal?: HTMLButtonElement,
 *   commandMode?: HTMLSelectElement}} els
 * @param {ResultHandlers} handlers
 */
export function mountResults(doc, els, handlers) {
  const img = doc.createElement("img");
  img.hidden = true;
  img.alt = "";
  els.picture.append(img);
  /** The letters of the last fill, and its round. */
  let letters = { round: 0, rows: /** @type {string[] | null} */ (null) };

  /** @param {string | null} svg @param {number} round @param {string | undefined} action @param {boolean} svgOmitted */
  function showPicture(svg, round, action, svgOmitted) {
    if (svg === null) {
      img.hidden = true;
      img.removeAttribute("src");
      els.note.textContent =
        action === "shade" && !svgOmitted ? NO_PICTURE : PICTURE_OMITTED;
      return;
    }
    img.src = svgDataUrl(svg);
    img.alt = `${roundLabel(round)} as drawn`;
    img.hidden = false;
    els.note.textContent = img.alt;
  }

  /** @param {readonly OverlayCell[]} cells @param {readonly string[]} mask @param {number} round */
  function showMarks(cells, mask, round) {
    const rows = letters.round === round ? letters.rows : null;
    const size = overlaySize(rows, mask, cells);
    const kinds = new Map();
    for (const { row, col, kind } of cells) {
      const key = `${row},${col}`;
      kinds.set(key, [...(kinds.get(key) ?? []), kind]);
    }
    els.overlay.style.setProperty("--cols", String(size.cols));
    const spans = [];
    for (let row = 0; row < size.rows; row += 1) {
      for (let col = 0; col < size.cols; col += 1) {
        const span = doc.createElement("span");
        span.className = "ocell";
        span.dataset.row = String(row);
        span.dataset.col = String(col);
        const letter = rows?.[row]?.[col] ?? FREE;
        span.textContent = letter === FREE ? "" : letter;
        span.classList.toggle("masked", (mask[row]?.[col] ?? FREE) === MASKED);
        const marks = kinds.get(`${row},${col}`) ?? [];
        for (const kind of marks) {
          span.classList.add(`mark-${kind}`);
        }
        if (marks.length > 0) {
          span.setAttribute("role", "img");
          span.setAttribute(
            "aria-label",
            markLabel(row, col, span.textContent, marks),
          );
        }
        spans.push(span);
      }
    }
    els.overlay.replaceChildren(...spans);
  }

  els.copy.addEventListener("click", () => {
    const mode = els.commandMode?.value ?? "fill";
    const result = handlers.commandText(mode);
    const text = result.then((value) =>
      value === null || typeof value === "string" ? value : value.text,
    );
    const copied = copyText(
      handlers.clipboard.navigator,
      text,
      handlers.clipboard.ClipboardItem,
    );
    Promise.all([result, text, copied]).then(([value, line, ok]) => {
      const warnings =
        value !== null && typeof value === "object" ? value.warnings : [];
      els.command.textContent = line ?? "";
      handlers.copied(ok, line, warnings);
    });
  });
  els.reportViewFull?.addEventListener("click", () =>
    handlers.onViewFullReport?.(),
  );
  els.reportReveal?.addEventListener("click", () =>
    handlers.onRevealReport?.(),
  );

  return {
    /**
     * Show one backend reply: picture, marks, report, warnings.
     * @param {any} reply the envelope
     * @param {ReplyContext} context the session's pins and mask, and the round
     */
    showReply(reply, context) {
      const result = reply.result ?? {};
      const warnings = reply.warnings ?? [];
      if (Array.isArray(result.rows)) {
        letters = { round: context.round, rows: result.rows };
      }
      if ("svg" in result) {
        showPicture(
          result.svg,
          context.round,
          reply.action,
          Boolean(result.svg_omitted),
        );
      }
      showMarks(
        overlayFromReply(reply, context.pins),
        context.mask,
        context.round,
      );
      els.report.textContent = reply.report ?? "";
      const remedies = Array.isArray(result.remedies) ? result.remedies : [];
      if (els.remediesWrap !== undefined && els.remedies !== undefined) {
        els.remediesWrap.hidden = remedies.length === 0;
        els.remedies.replaceChildren(
          ...remedies.map((line) => {
            const item = doc.createElement("li");
            item.textContent = line;
            return item;
          }),
        );
      }
      const hasReportPath =
        typeof result.report_path === "string" && result.report_path.length > 0;
      if (els.reportViewFull !== undefined) {
        els.reportViewFull.disabled = !hasReportPath;
      }
      if (els.reportReveal !== undefined) {
        els.reportReveal.disabled = !hasReportPath;
      }
      els.warnings.replaceChildren(
        ...warnings.map((warning) => {
          const item = doc.createElement("li");
          item.textContent = warning;
          return item;
        }),
      );
    },
    /** Empty the panel, as for a project just opened or closed. */
    clear() {
      img.hidden = true;
      img.removeAttribute("src");
      els.note.textContent = NO_PICTURE_YET;
      els.overlay.replaceChildren();
      els.report.textContent = "";
      if (els.remediesWrap !== undefined && els.remedies !== undefined) {
        els.remediesWrap.hidden = true;
        els.remedies.replaceChildren();
      }
      if (els.reportViewFull !== undefined) {
        els.reportViewFull.disabled = true;
      }
      if (els.reportReveal !== undefined) {
        els.reportReveal.disabled = true;
      }
      els.warnings.replaceChildren();
      els.command.textContent = "";
      letters = { round: 0, rows: null };
    },
    /** Mark the panel busy while a run is live. @param {boolean} live */
    setBusy(live) {
      els.copy.disabled = live;
      if (live) {
        els.section.setAttribute("aria-busy", "true");
      } else {
        els.section.removeAttribute("aria-busy");
      }
    },
  };
}
