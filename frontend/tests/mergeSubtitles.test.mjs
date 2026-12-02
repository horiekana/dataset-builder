import test from "node:test";
import assert from "node:assert/strict";
import { mergeSubtitles } from "../src/mergeSubtitles.mjs";

test("別話者の字幕を残して同一話者を結合し、情報を引き継ぐ", () => {
  const subtitles = [
    { speaker: "trainer", start_time: 1, end_time: 3, text: "右に", representative_time: 2 },
    { speaker: "visually_impaired", start_time: 2.5, end_time: 4, text: "はい", representative_time: 3 },
    { speaker: "trainer", start_time: 4, end_time: 6, text: "曲がります", representative_time: 5, exclude_from_training: true, exclude_reason: "その他" },
  ];
  const result = mergeSubtitles(subtitles, [2, 0]);
  assert.equal(result.firstIndex, 0);
  assert.equal(result.subtitles.length, 2);
  assert.equal(result.subtitles[0].text, "右に曲がります");
  assert.equal(result.subtitles[0].start_time, 1);
  assert.equal(result.subtitles[0].end_time, 6);
  assert.equal(result.subtitles[0].representative_time, 2);
  assert.equal(result.subtitles[0].exclude_reason, "その他");
  assert.deepEqual(result.subtitles[1], subtitles[1]);
  assert.equal(subtitles.length, 3);
});

test("異なる話者の結合と、間の同一話者を飛ばす結合を防ぐ", () => {
  const subtitles = [
    { speaker: "trainer", start_time: 0, end_time: 1, text: "a" },
    { speaker: "trainer", start_time: 1, end_time: 2, text: "b" },
    { speaker: "visually_impaired", start_time: 2, end_time: 3, text: "c" },
    { speaker: "trainer", start_time: 3, end_time: 4, text: "d" },
  ];
  assert.throws(() => mergeSubtitles(subtitles, [0, 2]), /異なる話者/);
  assert.throws(() => mergeSubtitles(subtitles, [0, 3]), /間に同じ話者/);
});

test("区間が重なる場合も結合後の区間が各字幕を含む", () => {
  const subtitles = [
    { speaker: "trainer", start_time: 1, end_time: 10, text: "a" },
    { speaker: "trainer", start_time: 2, end_time: 3, text: "b" },
  ];
  const merged = mergeSubtitles(subtitles, [0, 1]).subtitles[0];
  assert.equal(merged.start_time, 1);
  assert.equal(merged.end_time, 10);
});
