import { loadConfig } from "../core/config.js";
import { listMigrations, loadMigrationState } from "../core/migrations.js";
import { ui } from "../core/ui.js";

function pickDatabase(config, alias) {
  if (alias) {
    return config.databases.find((db) => db.alias === alias);
  }

  return config.databases[0];
}

export async function migrationStatusCommand(options = {}) {
  ui.section("Migration Status");

  const config = loadConfig({ allowMissing: false, env: options.env });
  const database = pickDatabase(config, options.db);

  if (!database) {
    throw new Error("No configured database found.");
  }

  const state = loadMigrationState();
  const applied = state.aliases?.[database.alias]?.applied || [];
  const all = listMigrations({ alias: database.alias });
  const pending = all.filter((migration) => !applied.includes(migration.id));

  ui.info(`Database: ${database.alias} (${database.type})`);
  ui.info(`Applied: ${applied.length}`);
  ui.info(`Pending: ${pending.length}`);

  if (pending.length > 0) {
    ui.step("Pending migrations:");
    for (const migration of pending) {
      ui.bullet(`${migration.id} (${migration.name})`);
    }
  }
}
