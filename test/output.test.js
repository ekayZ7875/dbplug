import test from "node:test";
import assert from "node:assert/strict";
import { parseOutputMode } from "../src/core/output.js";

test("parseOutputMode defaults to text", () => {
  assert.equal(parseOutputMode(undefined), "text");
});

test("parseOutputMode accepts json", () => {
  assert.equal(parseOutputMode("json"), "json");
});

test("parseOutputMode rejects invalid values", () => {
  assert.throws(() => parseOutputMode("xml"), /Invalid --format value/);
});
