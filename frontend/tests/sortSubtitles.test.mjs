import test from "node:test";
import assert from "node:assert/strict";
import { sortSubtitlesByTime } from "../src/sortSubtitles.mjs";

test("開始時刻を変えた字幕を時系列の位置に移し、位置の対応を返す", () => {
  const subtitles = [
    { text: "A", start_time: 1, end_time: 2 },
    { text: "B", start_time: 3, end_time: 4 },
    { text: "C", start_time: 0.5, end_time: 1 },
  ];
  const result = sortSubtitlesByTime(subtitles);
  assert.equal(result.changed, true);
  assert.deepEqual(result.subtitles.map((s) => s.text), ["C", "A", "B"]);
  assert.deepEqual(result.newIndexOf, [1, 2, 0]);
  assert.deepEqual(subtitles.map((s) => s.text), ["A", "B", "C"]);
});

test("開始時刻が同じなら終了時刻順、それも同じなら元の順を保つ", () => {
  const subtitles = [
    { text: "A", start_time: 1, end_time: 3 },
    { text: "B", start_time: 1, end_time: 2 },
    { text: "C", start_time: 1, end_time: 2 },
  ];
  const result = sortSubtitlesByTime(subtitles);
  assert.deepEqual(result.subtitles.map((s) => s.text), ["B", "C", "A"]);
});

test("すでに時系列順なら同じ配列を返す", () => {
  const subtitles = [
    { text: "A", start_time: 1, end_time: 2 },
    { text: "B", start_time: 2, end_time: 3 },
  ];
  const result = sortSubtitlesByTime(subtitles);
  assert.equal(result.changed, false);
  assert.equal(result.subtitles, subtitles);
  assert.deepEqual(result.newIndexOf, [0, 1]);
});
