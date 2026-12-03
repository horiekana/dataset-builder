// 字幕を開始時刻順（同じなら終了時刻順、それも同じなら元の並び順）に並べ替える。
// newIndexOf[元の位置] = 並べ替え後の位置。選択中の字幕などの位置を付け替えるのに使う。
export function sortSubtitlesByTime(subtitles) {
  const order = subtitles
    .map((subtitle, index) => ({ subtitle, index }))
    .sort(
      (a, b) =>
        a.subtitle.start_time - b.subtitle.start_time ||
        a.subtitle.end_time - b.subtitle.end_time ||
        a.index - b.index,
    );

  const newIndexOf = new Array(subtitles.length);
  order.forEach((entry, newIndex) => {
    newIndexOf[entry.index] = newIndex;
  });

  const changed = order.some((entry, newIndex) => entry.index !== newIndex);
  return {
    subtitles: changed ? order.map((entry) => entry.subtitle) : subtitles,
    newIndexOf,
    changed,
  };
}
