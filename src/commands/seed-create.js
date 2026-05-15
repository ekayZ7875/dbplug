import { loadConfig } from "../core/config.js";
import { parseOutputMode, writeJson } from "../core/output.js";
import { buildSeedTemplate, writeSeedFile } from "../core/seeds.js";
import { ui } from "../core/ui.js";

function pickDatabase(config, alias) {
  if (alias) {
    return config.databases.find((db) => db.alias === alias);
  }

  return config.databases[0];
}

export async function seedCreateCommand(name, options = {}) {
  const format = parseOutputMode(options.format);
  if (format === "text") {
    ui.section("Seed Create");
  }

  const config = loadConfig({ allowMissing: false, env: options.env });
  const database = pickDatabase(config, options.db);

  if (!database) {
    throw new Error("No configured database found.");
  }

  const seed = buildSeedTemplate({
    alias: database.alias,
    databaseType: database.type,
    name
  });

  const filePath = writeSeedFile(seed);

  if (format === "json") {
    writeJson({
      command: "seed create",
      status: "ok",
      alias: database.alias,
      databaseType: database.type,
      filePath,
      seed
    });
    return;
  }

  ui.success(`Seed created: ${filePath}`);
  ui.hint("Edit operations in this file, then run `dbplug seed run --apply`.");
}
