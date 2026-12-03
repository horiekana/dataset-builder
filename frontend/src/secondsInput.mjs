export function normalizeSecondsCharacters(value) {
  return String(value).replace(/[０-９．]/g, (character) =>
    String.fromCharCode(character.charCodeAt(0) - 0xfee0),
  );
}

export function parseSeconds(value) {
  const normalized = normalizeSecondsCharacters(value).trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null;
  const seconds = Number(normalized);
  return Number.isFinite(seconds) ? seconds : null;
}

export function secondsInputIsValid(value) {
  return parseSeconds(value) !== null;
}
