// bank_io.js: bounded chunked read and save helpers for project-local banks.
//
// The app shell caps backend stdout at 1 MiB and page-to-shell messages at
// 4 MiB. Reading and saving banks in bounded chunks keeps every bridge call
// well under both caps while supporting banks up to the crossword's 32 MiB
// input limit.

/** Maximum characters per single-shot or chunked `save-bank` request. */
export const SAVE_CHUNK_CHARS = 512 * 1024;

/**
 * @typedef {(action: string, request: object) => Promise<any>} AskFn
 * @typedef {{ok: true, text: string, result: any} | {ok: false, report: string, repairable?: string} | null} ChunkedReadOutcome
 * @typedef {{ok: true, text: string} | {ok: false, report: string, repairable?: string} | null} ReadOutcome
 * @typedef {{ok: true} | {ok: false, report: string} | null} SaveOutcome
 */

/**
 * Read a project-local file in bounded chunks until `done` is true (or omitted
 * by a legacy single-reply mock). Each stateless call hashes the file to verify
 * `expected_sha256` against mid-read concurrent edits and preserves line
 * endings verbatim. Returns null when canceled or superseded.
 * @param {AskFn} ask
 * @param {string} action
 * @param {object} baseRequest
 * @param {() => boolean} isStale
 * @returns {Promise<ChunkedReadOutcome>}
 */
export async function readChunked(ask, action, baseRequest, isStale) {
  let text = "";
  let offset = 0;
  /** @type {string | undefined} */
  let sha256;
  for (;;) {
    const request =
      offset === 0
        ? baseRequest
        : {
            ...baseRequest,
            offset,
            ...(sha256 === undefined ? {} : { expected_sha256: sha256 }),
          };
    const reply = await ask(action, request);
    if (reply === null || isStale()) {
      return null;
    }
    if (reply.exit !== 0) {
      const repairable = reply.result?.repairable;
      return typeof repairable === "string"
        ? { ok: false, report: reply.report.trim(), repairable }
        : { ok: false, report: reply.report.trim() };
    }
    text += reply.result.text;
    if (typeof reply.result.sha256 === "string") {
      sha256 = reply.result.sha256;
    }
    if (reply.result.done !== false) {
      return { ok: true, text, result: reply.result };
    }
    const next = reply.result.next_offset;
    if (typeof next !== "number" || next <= offset) {
      return {
        ok: false,
        report: `${action} returned an invalid chunk offset`,
      };
    }
    offset = next;
  }
}

/**
 * Read a project-local bank in bounded chunks until `done` is true.
 * Returns null when canceled or superseded.
 * @param {AskFn} ask
 * @param {string} folder
 * @param {string} bank
 * @param {() => boolean} isStale
 * @returns {Promise<ReadOutcome>}
 */
export async function readBankChunked(ask, folder, bank, isStale) {
  const outcome = await readChunked(
    ask,
    "read-bank",
    { folder, bank },
    isStale,
  );
  return outcome !== null && outcome.ok
    ? { ok: true, text: outcome.text }
    : outcome;
}

/**
 * A fresh safe upload identifier matching `^[A-Za-z0-9_-]{1,64}$`.
 * @returns {string}
 */
function makeChunkId() {
  return `save-${crypto.randomUUID()}`;
}

/**
 * Save a project-local bank, using a single request when `text` fits in
 * `chunkChars` and staged chunks otherwise. Returns null when canceled/stale.
 * @param {AskFn} ask
 * @param {string} folder
 * @param {string} bank
 * @param {string} text
 * @param {() => boolean} isStale
 * @param {number} [chunkChars]
 * @param {readonly string[]} [banks]
 * @returns {Promise<SaveOutcome>}
 */
export async function saveBankChunked(
  ask,
  folder,
  bank,
  text,
  isStale,
  chunkChars = SAVE_CHUNK_CHARS,
  banks,
) {
  const extra = Array.isArray(banks) ? { banks } : {};
  if (text.length <= chunkChars) {
    const reply = await ask("save-bank", { folder, bank, text, ...extra });
    if (reply === null || isStale()) {
      return null;
    }
    return reply.exit === 0
      ? { ok: true }
      : { ok: false, report: reply.report.trim() };
  }
  const chunkId = makeChunkId();
  let chunkIndex = 0;
  let pos = 0;
  while (pos < text.length) {
    let end = Math.min(pos + chunkChars, text.length);
    // Keep UTF-16 surrogate pairs together so no chunk ends on a high surrogate.
    if (
      end < text.length &&
      end - pos > 1 &&
      text.charCodeAt(end - 1) >= 0xd800 &&
      text.charCodeAt(end - 1) <= 0xdbff
    ) {
      end -= 1;
    }
    const slice = text.slice(pos, end);
    const done = end >= text.length;
    const reply = await ask("save-bank", {
      folder,
      bank,
      text: slice,
      chunk_id: chunkId,
      chunk_index: chunkIndex,
      done,
      ...extra,
    });
    if (reply === null || isStale()) {
      return null;
    }
    if (reply.exit !== 0) {
      return { ok: false, report: reply.report.trim() };
    }
    pos = end;
    chunkIndex += 1;
  }
  return { ok: true };
}
