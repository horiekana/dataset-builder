export function getInsertSubtitleTimes(currentTime) {
  if (!Number.isFinite(currentTime) || currentTime <= 0) return null;
  const endTime = Math.round(currentTime * 1000) / 1000;
  if (endTime <= 0) return null;
  const startTime = Math.max(0, Math.round((endTime - 2.5) * 1000) / 1000);
  return { startTime, endTime };
}
