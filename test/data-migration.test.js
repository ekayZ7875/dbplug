import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getDataMigrationPaths,
  loadDataMigrationState,
  migrateData,
  saveDataMigrationState
} from "../src/core/data-migration.js";

function makeTempProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dbplug-migrate-"));
  fs.mkdirSync(path.join(root, "db"), { recursive: true });
  return root;
}

test("data migration state persists to disk", () => {
  const cwd = makeTempProject();
  const initial = loadDataMigrationState({ cwd });
  assert.deepEqual(initial, { version: "1.0", runs: {} });

  const state = {
    version: "1.0",
    runs: {
      "run-1": { runId: "run-1", status: "completed" }
    }
  };
  saveDataMigrationState(state, { cwd });

  const loaded = loadDataMigrationState({ cwd });
  assert.equal(loaded.runs["run-1"].status, "completed");

  const paths = getDataMigrationPaths({ cwd, runId: "run-1", table: "public.users" });
  assert.equal(fs.existsSync(paths.rootDir), true);
  assert.equal(paths.tableProgressPath.endsWith(path.join("run-1", "public.users.json")), true);
});

test("migrateData writes per-table progress and supports resume", async () => {
  const cwd = makeTempProject();

  let writeCalls = 0;
  const rows = [
    { id: 1, name: "a" },
    { id: 2, name: "b" },
    { id: 3, name: "c" },
    { id: 4, name: "d" }
  ];

  const adapterFactory = () => ({
    async createReader(_dbConfig, options) {
      let index = 0;
      if (options.resumeToken !== null && options.resumeToken !== undefined) {
        index = Number(options.resumeToken);
      }

      return {
        async readBatch() {
          const slice = rows.slice(index, index + 2);
          index += slice.length;
          return {
            rows: slice,
            nextToken: index,
            done: index >= rows.length
          };
        },
        async close() {}
      };
    },
    async createWriter() {
      return {
        async writeBatch(batch) {
          writeCalls += 1;
          if (writeCalls === 2) {
            throw new Error("simulated failure");
          }
          return { written: batch.length, skipped: 0 };
        },
        async close() {}
      };
    }
  });

  await assert.rejects(
    migrateData({
      sourceConfig: { alias: "local", type: "postgresql" },
      targetConfig: { alias: "neon", type: "postgresql" },
      tables: ["users"],
      batchSize: 2,
      dryRun: false,
      resume: false,
      cwd,
      logger: { info() {} },
      adapterFactory
    }),
    /simulated failure/
  );

  const failedState = loadDataMigrationState({ cwd });
  const runId = Object.keys(failedState.runs)[0];
  assert.equal(failedState.runs[runId].status, "failed");
  assert.equal(failedState.runs[runId].tables.users.lastToken, 2);

  const progressPath = getDataMigrationPaths({ cwd, runId, table: "users" }).tableProgressPath;
  assert.equal(fs.existsSync(progressPath), true);

  const adapterFactoryResume = () => ({
    async createReader(_dbConfig, options) {
      let index = Number(options.resumeToken || 0);
      return {
        async readBatch() {
          const slice = rows.slice(index, index + 2);
          index += slice.length;
          return {
            rows: slice,
            nextToken: index,
            done: index >= rows.length
          };
        },
        async close() {}
      };
    },
    async createWriter() {
      return {
        async writeBatch(batch) {
          return { written: batch.length, skipped: 0 };
        },
        async close() {}
      };
    }
  });

  const resumed = await migrateData({
    sourceConfig: { alias: "local", type: "postgresql" },
    targetConfig: { alias: "neon", type: "postgresql" },
    tables: ["users"],
    batchSize: 2,
    dryRun: false,
    resume: true,
    cwd,
    logger: { info() {} },
    adapterFactory: adapterFactoryResume
  });

  assert.equal(resumed.runId, runId);
  assert.equal(resumed.results[0].status, "ok");
  assert.equal(resumed.results[0].totalRead, 2);
});
