export function findSpeakerOverlaps(subtitles) {
  const entries = subtitles
    .map((subtitle, index) => ({ ...subtitle, index }))
    .filter((subtitle) =>
      (subtitle.speaker === "trainer" || subtitle.speaker === "visually_impaired") &&
      Number.isFinite(subtitle.start_time) &&
      Number.isFinite(subtitle.end_time) &&
      subtitle.end_time > subtitle.start_time
    )
    .sort((a, b) => a.start_time - b.start_time || a.index - b.index);

  const active = { trainer: [], visually_impaired: [] };
  const overlaps = [];
  for (const current of entries) {
    active[current.speaker] = active[current.speaker].filter((item) => item.end_time > current.start_time);
    for (const previous of active[current.speaker]) {
      overlaps.push({
        firstIndex: Math.min(previous.index, current.index),
        secondIndex: Math.max(previous.index, current.index),
        speaker: current.speaker,
        startTime: current.start_time,
        endTime: Math.min(previous.end_time, current.end_time),
      });
    }
    active[current.speaker].push(current);
  }
  return overlaps;
}

export function createSpeakerOverlapSelector(calculate = findSpeakerOverlaps) {
  let previous = null;
  let result = [];

  return (subtitles) => {
    const unchanged = previous !== null && previous.length === subtitles.length &&
      subtitles.every((subtitle, index) =>
        subtitle.start_time === previous[index].start_time &&
        subtitle.end_time === previous[index].end_time &&
        subtitle.speaker === previous[index].speaker
      );
    if (unchanged) return result;

    previous = subtitles.map(({ start_time, end_time, speaker }) => ({ start_time, end_time, speaker }));
    result = calculate(subtitles);
    return result;
  };
}
