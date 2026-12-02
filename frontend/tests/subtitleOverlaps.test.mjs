import test from "node:test";
import assert from "node:assert/strict";
import { findSpeakerOverlaps } from "../src/subtitleOverlaps.mjs";

test("同じ話者の重なりを番号と区間で返し、入れ子の区間も検出する", () => {
  const subtitles = [
    { start_time: 4, end_time: 8, speaker: "trainer" },
    { start_time: 0, end_time: 10, speaker: "trainer" },
    { start_time: 6, end_time: 7, speaker: "trainer" },
    { start_time: 7, end_time: 9, speaker: "visually_impaired" },
  ];
  const overlaps = findSpeakerOverlaps(subtitles);
  assert.deepEqual(overlaps.map(({ firstIndex, secondIndex, startTime, endTime }) =>
    [firstIndex, secondIndex, startTime, endTime]), [[0, 1, 4, 8], [1, 2, 6, 7], [0, 2, 6, 7]]);
});

test("境界が接するだけ、別話者、未選択、不正区間は重なりとしない", () => {
  assert.deepEqual(findSpeakerOverlaps([
    { start_time: 0, end_time: 1, speaker: "trainer" },
    { start_time: 1, end_time: 2, speaker: "trainer" },
    { start_time: 0, end_time: 2, speaker: "visually_impaired" },
    { start_time: 0, end_time: 2, speaker: null },
    { start_time: 1, end_time: 1, speaker: "trainer" },
  ]), []);
});
