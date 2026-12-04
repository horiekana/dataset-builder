import test from "node:test";
import assert from "node:assert/strict";
import { getInsertSubtitleTimes } from "../src/insertSubtitleTimes.mjs";

test("ends at the current playback position and lasts two and a half seconds", () => {
  assert.deepEqual(getInsertSubtitleTimes(10.1234), { startTime: 7.623, endTime: 10.123 });
  assert.deepEqual(getInsertSubtitleTimes(2.5), { startTime: 0, endTime: 2.5 });
});

test("clips the start at zero near the beginning", () => {
  assert.deepEqual(getInsertSubtitleTimes(0.5), { startTime: 0, endTime: 0.5 });
  assert.deepEqual(getInsertSubtitleTimes(2), { startTime: 0, endTime: 2 });
  assert.deepEqual(getInsertSubtitleTimes(0.001), { startTime: 0, endTime: 0.001 });
});

test("rejects a missing or zero playback position", () => {
  for (const value of [0, -1, NaN, Infinity, 0.0001]) {
    assert.equal(getInsertSubtitleTimes(value), null);
  }
});
