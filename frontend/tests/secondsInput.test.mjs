import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSecondsCharacters, parseSeconds, secondsInputIsValid } from "../src/secondsInput.mjs";

test("accepts mixed full-width and half-width digits and decimal points", () => {
  assert.equal(normalizeSecondsCharacters("1２３．4５"), "123.45");
  assert.equal(parseSeconds("1２３．4５"), 123.45);
  assert.equal(parseSeconds("．５"), 0.5);
  assert.equal(parseSeconds("１２．"), 12);
});

test("rejects invalid values instead of silently changing them", () => {
  for (const value of ["", "１abc", "１．２．３", "-１", "１２秒"]) {
    assert.equal(secondsInputIsValid(value), false);
    assert.equal(parseSeconds(value), null);
  }
});
