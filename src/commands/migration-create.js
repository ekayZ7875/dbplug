import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../core/config.js";
import { introspectDatabase } from "../core/introspection.js";
import { loadSchemaDefinition } from "../core/schema-loader.js";
import { buildSchemaDiff } from "../core/schema-diff.js";
import { buildMigrationFromDiff, writeMigrationFile } from "../core/migrations.js";
import { ui } from "../core/ui.js";

function pickDatabase(config, alias) {
  if (alias) {
    return config.databases.find((db) => db.alias === alias);
  }

  return config.databases[0];
}

export async function migrationCreateCommand(name, options = {}) {
  ui.section("Migration Create");

  const config = loadConfig({ allowMissing: false, env: options.env });
  const database = pickDatabase(config, options.db);

  if (!database) {
    throw new Error("No configured database found. Run dbplug init or dbplug add first.");
  }

  if (String(database.connectionUrl || "").startsWith("${")) {
    throw new Error(
      `Connection URL for '${database.alias}' is unresolved. Set environment variable and retry.`
    );
  }

  const report = await introspectDatabase(database);
  const schema = await loadSchemaDefinition(database);
  const diff = buildSchemaDiff({ schema, liveReport: report });

  const migration = buildMigrationFromDiff({
    alias: database.alias,
    databaseType: database.type,
    name,
    diff
  });

  const filePath = writeMigrationFile(migration);

  const previewDir = path.join(process.cwd(), "db", "introspection");
  fs.mkdirSync(previewDir, { recursive: true });
  fs.writeFileSync(
    path.join(previewDir, `${database.alias}.diff.json`),
    `${JSON.stringify(diff, null, 2)}\n`,
    "utf8"
  );

  ui.success(`Migration created: ${filePath}`);
  ui.info(`Operations: ${migration.up.length} up, ${migration.down.length} down`);
  ui.hint("Execution is dry-run by default. Use --apply when ready.");
}
