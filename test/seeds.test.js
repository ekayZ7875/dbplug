import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildSeedTemplate,
  listSeeds,
  loadSeedState,
  saveSeedState,
  writeSeedFile
} from "../src/core/seeds.js";

test("seed state round-trip and seed listing", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "dbplug-seed-test-"));

  const seed = buildSeedTemplate({
    alias: "main",
    databaseType: "postgresql",
    name: "bootstrap"
  });

  writeSeedFile(seed, { cwd });
  const listed = listSeeds({ cwd, alias: "main" });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, seed.id);

  const state = loadSeedState({ cwd });
  state.aliases.main = {
    applied: [seed.id],
    failed: []
  };
  saveSeedState(state, { cwd });

  const loaded = loadSeedState({ cwd });
  assert.deepEqual(loaded.aliases.main.applied, [seed.id]);
});
