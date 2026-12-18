// The rounds list: numbers, labels, folders, and stepping between them.
import assert from "node:assert/strict";
import test from "node:test";

import {
  addRound,
  roundFolder,
  roundLabel,
  roundNumbers,
  stepRound,
} from "../js/rounds.js";

test("roundNumbers keeps whole positive numbers, sorted and unique", () => {
  assert.deepEqual(roundNumbers([3, 1, 2, 3]), [1, 2, 3]);
  assert.deepEqual(roundNumbers([0, -1, 1.5, "2", null, 4]), [4]);
  assert.deepEqual(roundNumbers(undefined), []);
});

test("addRound adds one round and leaves the input untouched", () => {
  const rounds = [1, 3];
  assert.deepEqual(addRound(rounds, 2), [1, 2, 3]);
  assert.deepEqual(addRound(rounds, 3), [1, 3]);
  assert.deepEqual(rounds, [1, 3]);
  assert.throws(() => addRound(rounds, 0), RangeError);
});

test("stepRound moves to the neighbor and stops at either end", () => {
  const rounds = [1, 2, 5];
  assert.equal(stepRound(rounds, 2, 1), 5);
  assert.equal(stepRound(rounds, 2, -1), 1);
  assert.equal(stepRound(rounds, 5, 1), 5);
  assert.equal(stepRound(rounds, 1, -1), 1);
});

test("stepRound from no round or an unknown one lands on the newest", () => {
  assert.equal(stepRound([1, 2], 0, -1), 2);
  assert.equal(stepRound([1, 2], 9, 1), 2);
  assert.equal(stepRound([], 0, 1), 0);
});

test("roundFolder is the backend's zero-padded folder", () => {
  assert.equal(roundFolder(1), "rounds/001");
  assert.equal(roundFolder(42), "rounds/042");
  assert.equal(roundFolder(1234), "rounds/1234");
  assert.throws(() => roundFolder(0), RangeError);
});

test("roundLabel reads as a person would say it", () => {
  assert.equal(roundLabel(3), "Round 3");
  assert.equal(roundLabel(0), "No round yet");
});
