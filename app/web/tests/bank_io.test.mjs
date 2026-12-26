// Unit tests for chunked bank read/save helpers (bank_io.js).
import assert from "node:assert/strict";
import test from "node:test";

import {
  SAVE_CHUNK_CHARS,
  readBankChunked,
  saveBankChunked,
} from "../js/bank_io.js";

const envelope = (action, result, exit = 0, report = "") => ({
  schema: 1,
  action,
  exit,
  report,
  warnings: [],
  result,
});

test("readBankChunked reads single-chunk and multi-chunk banks in order", async () => {
  const calls = [];
  const ask = async (action, request) => {
    calls.push({ action, request });
    if (request.offset === undefined) {
      return envelope("read-bank", {
        text: "PART1-",
        next_offset: 6,
        total_chars: 11,
        done: false,
        sha256: "a".repeat(64),
      });
    }
    return envelope("read-bank", {
      text: "PART2",
      next_offset: 11,
      total_chars: 11,
      done: true,
      sha256: "a".repeat(64),
    });
  };
  const outcome = await readBankChunked(ask, "/proj", "big.json", () => false);
  assert.deepEqual(outcome, { ok: true, text: "PART1-PART2" });
  assert.deepEqual(calls, [
    { action: "read-bank", request: { folder: "/proj", bank: "big.json" } },
    {
      action: "read-bank",
      request: {
        folder: "/proj",
        bank: "big.json",
        offset: 6,
        expected_sha256: "a".repeat(64),
      },
    },
  ]);
});

test("readBankChunked handles legacy single reply, refusals, staleness, and bad offsets", async () => {
  // Legacy reply without `done` finishes in one step.
  const legacy = await readBankChunked(
    async () => envelope("read-bank", { text: "{}" }),
    "/proj",
    "b.json",
    () => false,
  );
  assert.deepEqual(legacy, { ok: true, text: "{}" });

  // Refusal stops immediately.
  const refused = await readBankChunked(
    async () => envelope("read-bank", {}, 2, "cannot read\n"),
    "/proj",
    "b.json",
    () => false,
  );
  assert.deepEqual(refused, { ok: false, report: "cannot read" });

  // Bridge null or stale request returns null.
  assert.equal(
    await readBankChunked(
      async () => null,
      "/proj",
      "b.json",
      () => false,
    ),
    null,
  );
  assert.equal(
    await readBankChunked(
      async () => envelope("read-bank", { text: "x" }),
      "/proj",
      "b.json",
      () => true,
    ),
    null,
  );

  // Non-advancing next_offset aborts cleanly instead of looping forever.
  const badOffset = await readBankChunked(
    async () =>
      envelope("read-bank", {
        text: "x",
        next_offset: 0,
        done: false,
      }),
    "/proj",
    "b.json",
    () => false,
  );
  assert.equal(badOffset?.ok, false);
  assert.match(badOffset?.report ?? "", /offset/);
});

test("saveBankChunked uses single-shot below threshold and chunked above it", async () => {
  assert.equal(SAVE_CHUNK_CHARS, 512 * 1024);

  const singleCalls = [];
  const single = await saveBankChunked(
    async (action, request) => {
      singleCalls.push({ action, request });
      return envelope("save-bank", {}, 0, "saved\n");
    },
    "/proj",
    "b.json",
    "short",
    () => false,
    10,
  );
  assert.deepEqual(single, { ok: true });
  assert.deepEqual(singleCalls, [
    {
      action: "save-bank",
      request: { folder: "/proj", bank: "b.json", text: "short" },
    },
  ]);

  const multiCalls = [];
  const multi = await saveBankChunked(
    async (action, request) => {
      multiCalls.push({ action, request });
      return envelope("save-bank", {}, 0, "ok\n");
    },
    "/proj",
    "big.json",
    "0123456789ABCDEF",
    () => false,
    6,
  );
  assert.deepEqual(multi, { ok: true });
  assert.equal(multiCalls.length, 3);
  const id = multiCalls[0].request.chunk_id;
  assert.match(id, /^[A-Za-z0-9_-]{1,64}$/);
  assert.deepEqual(
    multiCalls.map((c) => [
      c.request.chunk_index,
      c.request.done,
      c.request.text,
    ]),
    [
      [0, false, "012345"],
      [1, false, "6789AB"],
      [2, true, "CDEF"],
    ],
  );
  assert.ok(multiCalls.every((c) => c.request.chunk_id === id));

  // Surrogate pair sitting across a chunk boundary stays intact in the next chunk.
  const emojiCalls = [];
  const emojiText = "01234\u{1F600}6789";
  const emojiResult = await saveBankChunked(
    async (_action, request) => {
      emojiCalls.push(request.text);
      return envelope("save-bank", {}, 0, "ok\n");
    },
    "/proj",
    "emoji.json",
    emojiText,
    () => false,
    6,
  );
  assert.deepEqual(emojiResult, { ok: true });
  assert.deepEqual(emojiCalls, ["01234", "\u{1F600}6789"]);
});

test("saveBankChunked stops cleanly on refusal, bridge failure, or staleness", async () => {
  const refused = await saveBankChunked(
    async () => envelope("save-bank", {}, 2, "invalid json\n"),
    "/proj",
    "b.json",
    "0123456789",
    () => false,
    4,
  );
  assert.deepEqual(refused, { ok: false, report: "invalid json" });

  assert.equal(
    await saveBankChunked(
      async () => null,
      "/proj",
      "b.json",
      "0123456789",
      () => false,
      4,
    ),
    null,
  );

  assert.equal(
    await saveBankChunked(
      async () => envelope("save-bank", {}, 0, "ok\n"),
      "/proj",
      "b.json",
      "short",
      () => true,
      10,
    ),
    null,
  );
});

test("saveBankChunked generates chunk_id using crypto.randomUUID", async () => {
  const seenIds = [];
  const origRandomUuid = globalThis.crypto.randomUUID;
  globalThis.crypto.randomUUID = () => "11111111-2222-4333-8444-555555555555";
  try {
    const res = await saveBankChunked(
      async (_action, request) => {
        seenIds.push(request.chunk_id);
        return envelope("save-bank", {}, 0, "ok\n");
      },
      "/proj",
      "b.json",
      "0123456789",
      () => false,
      4,
    );
    assert.deepEqual(res, { ok: true });
  } finally {
    globalThis.crypto.randomUUID = origRandomUuid;
  }
  assert.equal(seenIds[0], "save-11111111-2222-4333-8444-555555555555");
  assert.match(seenIds[0], /^[A-Za-z0-9_-]{1,64}$/);
});
