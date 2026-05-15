import { loadConfig } from "../core/config.js";
import { parseOutputMode, writeJson } from "../core/output.js";
import { loadSeedState, saveSeedState } from "../core/seeds.js";
import { ui } from "../core/ui.js";

function pickDatabase(config, alias) {
  if (alias) {
    return config.databases.find((db) => db.alias === alias);
  }

  return config.databases[0];
}

export async function seedResetCommand(options = {}) {
  const format = parseOutputMode(options.format);
  if (format === "text") {
    ui.section("Seed Reset");
  }

  const config = loadConfig({ allowMissing: false, env: options.env });
  const database = pickDatabase(config, options.db);

  if (!database) {
    throw new Error("No configured database found.");
  }

  const state = loadSeedState();
  const aliasState = state.aliases?.[database.alias] || { applied: [], failed: [] };
  const before = {
    applied: aliasState.applied.length,
    failed: (aliasState.failed || []).length
  };

  if (format === "json" && !options.apply) {
    writeJson({
      command: "seed reset",
      status: "ok",
      mode: "dry-run",
      alias: database.alias,
      databaseType: database.type,
      historyOnly: true,
      before,
      after: before
    });
    return;
  }

  if (format === "text") {
    ui.warn(
      `History reset only: this command does not delete data from ${database.alias}.`
    );
    ui.info(`Current history entries: ${aliasState.applied.length} applied, ${(aliasState.failed || []).length} failed.`);
  }

  if (!options.apply) {
    if (format === "json") {
      return;
    }
    ui.warn("Dry-run only. Re-run with --apply to clear seed history.");
    return;
  }

  state.aliases = state.aliases || {};
  state.aliases[database.alias] = { applied: [], failed: [] };
  saveSeedState(state);

  if (format === "json") {
    writeJson({
      command: "seed reset",
      status: "ok",
      mode: "apply",
      alias: database.alias,
      databaseType: database.type,
      historyOnly: true,
      before,
      after: {
        applied: 0,
        failed: 0
      }
    });
    return;
  }

  ui.success(`Seed history cleared for ${database.alias}.`);
}
