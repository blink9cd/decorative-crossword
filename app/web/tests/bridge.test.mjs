// The page-side bridge client: ids, reply matching, errors, and events.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BridgeError,
  ERROR_KINDS,
  ID_PATTERN,
  createBridge,
} from "../js/bridge.js";

const replies = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "samples",
  "replies",
);

/** A bridge whose posts are kept for the test to answer. */
function harness() {
  const posted = [];
  const events = [];
  const bridge = createBridge(
    (message) => posted.push(message),
    (event) => events.push(event),
  );
  return { bridge, posted, events };
}

test("call posts one message with a valid id, action and request", () => {
  const { bridge, posted } = harness();
  bridge.call("fill", { folder: "/f" });
  bridge.call("cancel");
  assert.equal(posted.length, 2);
  assert.deepEqual(posted[0].request, { folder: "/f" });
  assert.equal(posted[0].action, "fill");
  assert.deepEqual(posted[1].request, {});
  for (const message of posted) {
    assert.match(message.id, ID_PATTERN);
  }
  assert.notEqual(posted[0].id, posted[1].id);
});

test("ID_PATTERN is the contract's", () => {
  assert.equal(ID_PATTERN.source, "^[A-Za-z0-9-]{1,64}$");
});

test("a reply resolves the matching call, out of order", async () => {
  const { bridge, posted } = harness();
  const first = bridge.call("fill", {});
  const second = bridge.call("gaps", {});
  assert.equal(
    bridge.receive({ id: posted[1].id, ok: true, reply: { action: "gaps" } }),
    true,
  );
  assert.equal(
    bridge.receive(
      JSON.stringify({ id: posted[0].id, ok: true, reply: { action: "fill" } }),
    ),
    true,
  );
  assert.deepEqual(await first, { action: "fill" });
  assert.deepEqual(await second, { action: "gaps" });
});

test("ok false rejects with the error's kind and detail", async () => {
  const { bridge, posted } = harness();
  const pending = bridge.call("fill", {});
  bridge.receive({
    id: posted[0].id,
    ok: false,
    error: { kind: "canceled", detail: "stopped" },
  });
  await assert.rejects(pending, (error) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.kind, "canceled");
    assert.equal(error.detail, "stopped");
    assert.equal(error.message, "canceled: stopped");
    return true;
  });
});

test("a malformed error still rejects, as a bad message", async () => {
  const { bridge, posted } = harness();
  const pending = bridge.call("fill", {});
  bridge.receive({ id: posted[0].id, ok: false, error: "boom" });
  await assert.rejects(pending, { kind: "bad-message" });
});

test("an error with no detail rejects with an empty detail", async () => {
  const { bridge, posted } = harness();
  const pending = bridge.call("fill", {});
  bridge.receive({ id: posted[0].id, ok: false, error: { kind: "busy" } });
  await assert.rejects(pending, { kind: "busy", detail: "" });
});

test("the error kinds are the contract's, US spelling", () => {
  assert.deepEqual(ERROR_KINDS, [
    "busy",
    "unknown-action",
    "bad-message",
    "timeout",
    "canceled",
    "backend",
    "native",
  ]);
});

test("a reply is delivered once; a repeat or a stranger is ignored", async () => {
  const { bridge, posted } = harness();
  const pending = bridge.call("fill", {});
  const answer = { id: posted[0].id, ok: true, reply: {} };
  assert.equal(bridge.receive(answer), true);
  assert.equal(bridge.receive(answer), false);
  assert.equal(bridge.receive({ id: "r-999", ok: true, reply: {} }), false);
  await pending;
});

test("messages without an id are events for onEvent", () => {
  const { bridge, events } = harness();
  assert.equal(bridge.receive({ event: "menu", item: "new" }), true);
  assert.equal(
    bridge.receive('{"event": "recent-missing", "path": "/gone"}'),
    true,
  );
  assert.deepEqual(events, [
    { event: "menu", item: "new" },
    { event: "recent-missing", path: "/gone" },
  ]);
});

test("unreadable messages are dropped, never thrown", () => {
  const { bridge, events } = harness();
  for (const junk of ["{not json", "null", "[1]", 7, null, { item: "x" }]) {
    assert.equal(bridge.receive(junk), false);
  }
  assert.deepEqual(events, []);
});

test("a post that throws rejects the call and forgets it", async () => {
  const bridge = createBridge(
    () => {
      throw new Error("no handler");
    },
    () => {},
  );
  await assert.rejects(bridge.call("fill", {}), {
    kind: "native",
    detail: "no handler",
  });
});

test("an action name is required", () => {
  const { bridge } = harness();
  assert.throws(() => bridge.call(""), TypeError);
});

test("ids stay valid past many calls", () => {
  const { bridge, posted } = harness();
  for (let index = 0; index < 1000; index += 1) {
    bridge.call("check-mask", {});
  }
  assert.equal(new Set(posted.map((m) => m.id)).size, 1000);
  assert.match(posted.at(-1).id, ID_PATTERN);
});

test("each reply fixture in app/samples/replies, as raw text, resolves its call", async () => {
  for (const name of [
    "fill-exit0",
    "fill-exit1",
    "gaps",
    "shade-word",
    "refusal",
  ]) {
    const text = readFileSync(join(replies, `${name}.json`), "utf8");
    const fixture = JSON.parse(text);
    const { bridge, posted } = harness();
    const pending = bridge.call(fixture.reply.action, {});
    assert.equal(posted[0].id, "r-1", name);
    // The fixtures carry their own ids (r-1 to r-5); answer this call's id with the
    // fixture's raw text otherwise unchanged.
    const raw = text.replace(`"id": "${fixture.id}"`, '"id": "r-1"');
    assert.equal(bridge.receive(raw), true, name);
    assert.deepEqual(await pending, fixture.reply, name);
  }
});

test("an error kind outside the contract is a bad message", async () => {
  const { bridge, posted } = harness();
  const pending = bridge.call("fill", {});
  bridge.receive({
    id: posted[0].id,
    ok: false,
    error: { kind: "exploded", detail: "boom" },
  });
  await assert.rejects(pending, {
    kind: "bad-message",
    detail: "unknown error kind exploded: boom",
  });
});

test("a reply's __proto__ key arrives as an own property when sent as JSON text", async () => {
  // The shell sends every reply as JSON text for receive to parse (finding M2):
  // JSON.parse makes "__proto__" a key like any other, where an object literal
  // spliced into a script would set the reply's prototype instead.
  const { bridge, posted } = harness();
  const pending = bridge.call("bank-answers", {});
  const text = `{"id": "${posted[0].id}", "ok": true, "reply": {"themes": {"__proto__": {"label": "x"}}}}`;
  assert.equal(bridge.receive(text), true);
  const themes = (await pending).themes;
  assert.equal(Object.hasOwn(themes, "__proto__"), true);
  assert.equal(Object.getPrototypeOf(themes), Object.prototype);
  assert.equal(themes.label, undefined);
  // The literal form the shell no longer sends: the key is gone, the prototype set.
  const literal = { __proto__: { label: "x" } };
  assert.equal(Object.hasOwn(literal, "__proto__"), false);
  assert.equal(literal.label, "x");
});
