// 字幕一覧の「元に戻す / やり直す」の履歴。
// past には操作する直前の字幕一覧を古い順に、future には取り消した字幕一覧を新しい順に積む。
// groupKey が同じ操作が続いたとき（同じ欄への連続入力）は、最初の1回だけ記録して1つの操作として扱う。
export const HISTORY_LIMIT = 100;

export const EMPTY_HISTORY = Object.freeze({ past: [], future: [], groupKey: null });

export function recordHistory(history, snapshot, groupKey = null, limit = HISTORY_LIMIT) {
  if (groupKey !== null && history.groupKey === groupKey) return history;
  return {
    past: [...history.past, snapshot].slice(-limit),
    future: [],
    groupKey,
  };
}

export function endHistoryGroup(history) {
  return history.groupKey === null ? history : { ...history, groupKey: null };
}

export function undoHistory(history, current) {
  if (!history.past.length) return null;
  return {
    history: {
      past: history.past.slice(0, -1),
      future: [current, ...history.future],
      groupKey: null,
    },
    value: history.past[history.past.length - 1],
  };
}

export function redoHistory(history, current) {
  if (!history.future.length) return null;
  return {
    history: {
      past: [...history.past, current],
      future: history.future.slice(1),
      groupKey: null,
    },
    value: history.future[0],
  };
}
