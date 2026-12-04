import test from "node:test";
import assert from "node:assert/strict";
import { EMPTY_HISTORY, endHistoryGroup, recordHistory, redoHistory, undoHistory } from "../src/undoHistory.mjs";

test("操作を1つずつ取り消し、やり直せる", () => {
  let history = recordHistory(EMPTY_HISTORY, "A");
  history = recordHistory(history, "B");
  const first = undoHistory(history, "C");
  assert.equal(first.value, "B");
  const second = undoHistory(first.history, first.value);
  assert.equal(second.value, "A");
  assert.equal(undoHistory(second.history, second.value), null);
  const again = redoHistory(second.history, second.value);
  assert.equal(again.value, "B");
  const again2 = redoHistory(again.history, again.value);
  assert.equal(again2.value, "C");
  assert.equal(redoHistory(again2.history, again2.value), null);
});

test("同じ欄への連続入力は1つの操作にまとまり、欄を離れると区切られる", () => {
  let history = recordHistory(EMPTY_HISTORY, "before typing", "text:0");
  history = recordHistory(history, "typed 1", "text:0");
  history = recordHistory(history, "typed 2", "text:0");
  assert.deepEqual(history.past, ["before typing"]);
  history = endHistoryGroup(history);
  history = recordHistory(history, "typed 3", "text:0");
  assert.deepEqual(history.past, ["before typing", "typed 3"]);
  history = recordHistory(history, "other", "text:1");
  assert.deepEqual(history.past, ["before typing", "typed 3", "other"]);
});

test("取り消した後に新しい操作をすると、やり直しの履歴は消える", () => {
  let history = recordHistory(EMPTY_HISTORY, "A");
  const undone = undoHistory(history, "B");
  history = recordHistory(undone.history, "A");
  assert.deepEqual(history.future, []);
  assert.equal(redoHistory(history, "D"), null);
});

test("履歴は上限の件数まで残す", () => {
  let history = EMPTY_HISTORY;
  for (let i = 0; i < 5; i += 1) history = recordHistory(history, i, null, 3);
  assert.deepEqual(history.past, [2, 3, 4]);
});
