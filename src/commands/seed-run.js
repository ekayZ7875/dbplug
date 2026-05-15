import { loadConfig } from "../core/config.js";
import { parseOutputMode, writeJson } from "../core/output.js";
import {
  executeSeedOperations,
  listSeeds,
  loadSeedState,
  previewSeedOperations,
  saveSeedState
} from "../core/seeds.js";
import { ui } from "../core/ui.js";

function pickDatabase(config, alias) {
  if (alias) {
    return config.databases.find((db) => db.alias === alias);
  }

  return config.databases[0];
}

export async function seedRunCommand(options = {}) {
  const format = parseOutputMode(options.format);
  if (format === "text") {
    ui.section("Seed Run");
  }

  const config = loadConfig({ allowMissing: false, env: options.env });
  const database = pickDatabase(config, options.db);

  if (!database) {
    throw new Error("No configured database found.");
  }

  if (String(database.connectionUrl || "").startsWith("${")) {
    throw new Error(
      `Connection URL for '${database.alias}' is unresolved. Set environment variable and retry.`
    );
  }

  const state = loadSeedState();
  const aliasState = state.aliases?.[database.alias] || { applied: [], failed: [] };
  const allSeeds = listSeeds({ alias: database.alias });
  const pending = allSeeds.filter((seed) => !aliasState.applied.includes(seed.id));
  const pendingPreview = pending.map((seed) => ({
    id: seed.id,
    name: seed.name,
    operations: previewSeedOperations(seed.operations)
  }));

  if (pending.length === 0) {
    if (format === "json") {
      writeJson({
        command: "seed run",
        status: "ok",
        mode: options.apply ? "apply" : "dry-run",
        alias: database.alias,
        databaseType: database.type,
        selected: 0,
        pending: [],
        results: []
      });
      return;
    }

    ui.info("No pending seeds.");
    return;
  }

  if (format === "text") {
    ui.info(`Selected ${pending.length} seed(s) for ${database.alias}.`);
    for (const seed of pending) {
      ui.bullet(`${seed.id} (${seed.name})`);
      for (const operation of previewSeedOperations(seed.operations)) {
        ui.bullet(`  ${operation.type} ${operation.target} [${operation.keys.join(", ")}]`);
      }
    }
  }

  if (!options.apply) {
    if (format === "json") {
      writeJson({
        command: "seed run",
        status: "ok",
        mode: "dry-run",
        alias: database.alias,
        databaseType: database.type,
        selected: pending.length,
        pending: pendingPreview,
        results: []
      });
      return;
    }

    ui.warn("Dry-run only. Re-run with --apply to execute and persist seed state.");
    return;
  }

  const results = [];

  for (const seed of pending) {
    try {
      const result = await executeSeedOperations(database, seed.operations || []);
      results.push({
        id: seed.id,
        name: seed.name,
        status: "applied",
        applied: result.applied.length,
        skipped: result.skipped.length
      });

      if (format === "text") {
        ui.success(
          `Applied ${seed.id}: ${result.applied.length} operation(s), ${result.skipped.length} skipped.`
        );
      }

      aliasState.applied.push(seed.id);
      aliasState.failed = aliasState.failed.filter((value) => value !== seed.id);
    } catch (error) {
      aliasState.failed = Array.from(new Set([...(aliasState.failed || []), seed.id]));
      throw error;
    }
  }

  state.aliases = state.aliases || {};
  state.aliases[database.alias] = aliasState;
  saveSeedState(state);

  if (format === "json") {
    writeJson({
      command: "seed run",
      status: "ok",
      mode: "apply",
      alias: database.alias,
      databaseType: database.type,
      selected: pending.length,
      pending: pendingPreview,
      results,
      appliedIds: aliasState.applied,
      failedIds: aliasState.failed || []
    });
  }
}
