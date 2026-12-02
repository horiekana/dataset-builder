export function mergeSubtitles(subtitles, selectedIndices) {
  const indices = [...new Set(selectedIndices)].sort((a, b) => a - b);
  if (indices.length < 2 || indices.some((index) => !Number.isInteger(index) || !subtitles[index])) {
    throw new Error("結合する字幕を2件以上選択してください。");
  }

  const selected = indices.map((index) => subtitles[index]);
  const speaker = selected[0].speaker ?? null;
  if (selected.some((subtitle) => (subtitle.speaker ?? null) !== speaker)) {
    throw new Error("異なる話者の字幕は結合できません。話者を確認してください。");
  }

  const firstIndex = indices[0];
  const lastIndex = indices[indices.length - 1];
  const selectedSet = new Set(indices);
  if (subtitles.slice(firstIndex, lastIndex + 1).some((subtitle, offset) =>
    !selectedSet.has(firstIndex + offset) && (subtitle.speaker ?? null) === speaker
  )) {
    throw new Error("選択した字幕の間に同じ話者の字幕があります。その字幕も選択してください。");
  }

  const startTime = Math.min(...selected.map((subtitle) => subtitle.start_time));
  const endTime = Math.max(...selected.map((subtitle) => subtitle.end_time));
  const midpoint = startTime + (endTime - startTime) / 2;
  const representativeTime = selected
    .map((subtitle) => subtitle.representative_time)
    .filter((time) => time !== null && time !== undefined && time >= startTime && time <= endTime)
    .sort((a, b) => Math.abs(a - midpoint) - Math.abs(b - midpoint))[0] ?? null;
  const merged = {
    ...selected[0],
    start_time: startTime,
    end_time: endTime,
    start_time_input: startTime.toFixed(3),
    end_time_input: endTime.toFixed(3),
    text: selected.map((subtitle) => subtitle.text.trim()).filter(Boolean).join(""),
    representative_time: representativeTime,
    exclude_from_training: selected.some((subtitle) => subtitle.exclude_from_training),
    exclude_reason: selected.map((subtitle) => (subtitle.exclude_reason || "").trim()).find(Boolean) ?? "",
  };

  return {
    firstIndex,
    subtitles: subtitles.flatMap((subtitle, index) =>
      index === firstIndex ? [merged] : selectedSet.has(index) ? [] : [subtitle]
    ),
  };
}
