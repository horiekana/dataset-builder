import test from "node:test";
import assert from "node:assert/strict";
import { findSubtitleIndexAtTime } from "../src/subtitleAtTime.mjs";

const subtitles = [
  { start_time: 1, end_time: 3 },
  { start_time: 2.5, end_time: 4 },
  { start_time: 6, end_time: 8 },
];

test("再生位置が字幕の区間内なら、その字幕（重なっていれば最初のもの）", () => {
  assert.equal(findSubtitleIndexAtTime(subtitles, 1.5), 0);
  assert.equal(findSubtitleIndexAtTime(subtitles, 2.7), 0);
  assert.equal(findSubtitleIndexAtTime(subtitles, 3.5), 1);
  assert.equal(findSubtitleIndexAtTime(subtitles, 7), 2);
});

test("字幕のすき間なら直前に始まった字幕、最初より前なら最初の字幕", () => {
  assert.equal(findSubtitleIndexAtTime(subtitles, 5), 1);
  assert.equal(findSubtitleIndexAtTime(subtitles, 20), 2);
  assert.equal(findSubtitleIndexAtTime(subtitles, 0), 0);
});

test("字幕がなければ null", () => {
  assert.equal(findSubtitleIndexAtTime([], 3), null);
});
