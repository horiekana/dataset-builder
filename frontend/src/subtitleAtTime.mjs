// 再生位置 time にある字幕の位置を返す。
// 区間に入っている字幕があれば最初のもの（確認画面で強調される字幕と同じ）。
// 字幕と字幕のすき間なら、その直前に始まった字幕。最初の字幕より前なら最初の字幕。
// 字幕がなければ null。
export function findSubtitleIndexAtTime(subtitles, time) {
  if (!subtitles?.length || !Number.isFinite(time)) return subtitles?.length ? 0 : null;

  const insideIndex = subtitles.findIndex((subtitle) => subtitle.start_time <= time && time < subtitle.end_time);
  if (insideIndex !== -1) return insideIndex;

  let previousIndex = null;
  subtitles.forEach((subtitle, index) => {
    if (subtitle.start_time <= time && (previousIndex === null || subtitle.start_time >= subtitles[previousIndex].start_time)) {
      previousIndex = index;
    }
  });
  return previousIndex ?? 0;
}
