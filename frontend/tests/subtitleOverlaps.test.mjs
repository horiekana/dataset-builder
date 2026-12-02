import test from "node:test";
import assert from "node:assert/strict";
import { createSpeakerOverlapSelector, findSpeakerOverlaps } from "../src/subtitleOverlaps.mjs";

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

test("本文やその他の情報だけの変更では計算結果を再利用し、時間・話者・件数・順序の変更では更新する", () => {
  let calls = 0;
  const select = createSpeakerOverlapSelector((subtitles) => {
    calls += 1;
    return findSpeakerOverlaps(subtitles);
  });
  const a = { start_time: 0, end_time: 2, speaker: "trainer", text: "元の字幕" };
  const b = { start_time: 1, end_time: 3, speaker: "trainer", text: "次の字幕" };
  const initial = select([a, b]);
  assert.equal(calls, 1);
  assert.equal(initial.length, 1);
  assert.strictEqual(select([{ ...a, text: "編集後", representative_time: 1 }, b]), initial);
  assert.equal(calls, 1);

  assert.equal(select([{ ...a, end_time: 1 }, b]).length, 0);
  assert.equal(calls, 2);
  assert.equal(select([a, { ...b, speaker: "visually_impaired" }]).length, 0);
  assert.equal(calls, 3);
  assert.equal(select([a]).length, 0);
  assert.equal(calls, 4);
  select([a, b]);
  const reversed = select([b, a]);
  assert.equal(calls, 6);
  assert.equal(reversed[0].startTime, 1);
});
