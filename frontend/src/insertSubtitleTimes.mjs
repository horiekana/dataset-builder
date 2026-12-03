export function getInsertSubtitleTimes(subtitles, insertIndex) {
  const previous = subtitles[insertIndex - 1];
  const next = subtitles[insertIndex];

  if (!previous && next) {
    const startTime = Math.max(0, next.start_time - 2);
    return { startTime, endTime: next.start_time > startTime ? next.start_time : startTime + 2 };
  }

  let startTime = previous ? previous.end_time : 0;
  if (previous && next && next.start_time - previous.end_time <= 1) {
    startTime = Math.max(0, previous.end_time - 2);
    return { startTime, endTime: startTime + 2 };
  }

  const endTime = next ? Math.min(startTime + 2, next.start_time) : startTime + 2;
  return { startTime, endTime };
}
