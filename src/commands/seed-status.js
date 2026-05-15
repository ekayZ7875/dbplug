import { loadConfig } from "../core/config.js";
import { parseOutputMode, writeJson } from "../core/output.js";
import { listSeeds, loadSeedState } from "../core/seeds.js";
import { ui } from "../core/ui.js";

function pickDatabase(config, alias) {
  if (alias) {
    return config.databases.find((db) => db.alias === alias);
  }

  return config.databases[0];
}

export async function seedStatusCommand(options = {}) {
  const format = parseOutputMode(options.format);
  if (format === "text") {
    ui.section("Seed Status");
  }

  const config = loadConfig({ allowMissing: false, env: options.env });
  const database = pickDatabase(config, options.db);

  if (!database) {
    throw new Error("No configured database found.");
  }

  const state = loadSeedState();
  const aliasState = state.aliases?.[database.alias] || { applied: [], failed: [] };
  const all = listSeeds({ alias: database.alias });
  const pending = all.filter((seed) => !aliasState.applied.includes(seed.id));
  const payload = {
    command: "seed status",
    status: "ok",
    alias: database.alias,
    databaseType: database.type,
    counts: {
      total: all.length,
      applied: aliasState.applied.length,
      pending: pending.length,
      failed: (aliasState.failed || []).length
    },
    appliedIds: aliasState.applied,
    failedIds: aliasState.failed || [],
    pending: pending.map((seed) => ({ id: seed.id, name: seed.name }))
  };

  if (format === "json") {
    writeJson(payload);
    return;
  }

  ui.info(`Database: ${database.alias} (${database.type})`);
  ui.info(`Applied: ${aliasState.applied.length}`);
  ui.info(`Pending: ${pending.length}`);
  ui.info(`Failed: ${(aliasState.failed || []).length}`);

  if (pending.length > 0) {
    ui.step("Pending seeds:");
    for (const seed of pending) {
      ui.bullet(`${seed.id} (${seed.name})`);
    }
  }

  if ((aliasState.failed || []).length > 0) {
    ui.warn("Failed seeds:");
    for (const seedId of aliasState.failed || []) {
      ui.bullet(seedId);
    }
  }
}
