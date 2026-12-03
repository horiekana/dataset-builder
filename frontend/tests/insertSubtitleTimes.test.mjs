import test from "node:test";
import assert from "node:assert/strict";
import { getInsertSubtitleTimes } from "../src/insertSubtitleTimes.mjs";

test("uses the previous end when the gap is over one second", () => {
  assert.deepEqual(getInsertSubtitleTimes([{ end_time: 10 }, { start_time: 11.5 }], 1), { startTime: 10, endTime: 11.5 });
});

test("starts two seconds before the previous end for short or overlapping gaps", () => {
  for (const nextStart of [11, 10, 9]) {
    assert.deepEqual(getInsertSubtitleTimes([{ end_time: 10 }, { start_time: nextStart }], 1), { startTime: 8, endTime: 10 });
  }
});

test("handles the beginning and end of the list", () => {
  assert.deepEqual(getInsertSubtitleTimes([{ start_time: 4 }], 0), { startTime: 2, endTime: 4 });
  assert.deepEqual(getInsertSubtitleTimes([{ end_time: 0.5 }, { start_time: 1 }], 1), { startTime: 0, endTime: 2 });
  assert.deepEqual(getInsertSubtitleTimes([{ end_time: 4 }], 1), { startTime: 4, endTime: 6 });
  assert.deepEqual(getInsertSubtitleTimes([], 0), { startTime: 0, endTime: 2 });
});
