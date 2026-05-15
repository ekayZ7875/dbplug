import prompts from "prompts";
import { loadConfig } from "../core/config.js";
import { introspectDatabase } from "../core/introspection.js";
import { loadSchemaDefinition } from "../core/schema-loader.js";
import { buildSchemaDiff } from "../core/schema-diff.js";
import {
  acquireMigrationFileLock,
  executeOperations,
  isDestructiveOperation,
  listMigrations,
  loadMigrationState,
  saveMigrationState
} from "../core/migrations.js";
import { ui } from "../core/ui.js";

function pickDatabase(config, alias) {
  if (alias) {
    return config.databases.find((db) => db.alias === alias);
  }

  return config.databases[0];
}

function parseLockTimeout(options) {
  const raw = options.lockTimeout;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid --lock-timeout value '${raw}'. Use a positive integer in milliseconds.`);
  }
  return Math.floor(parsed);
}

function isInteractiveSession() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && !process.env.CI);
}

function getDriftSummary(diff) {
  return [
    `create_model=${diff.summary?.createModel || 0}`,
    `drop_model=${diff.summary?.dropModel || 0}`,
    `add_field=${diff.summary?.addField || 0}`,
    `drop_field=${diff.summary?.dropField || 0}`,
    `alter_field_type=${diff.summary?.alterFieldType || 0}`,
    `alter_nullability=${diff.summary?.alterNullability || 0}`
  ].join(", ");
}

async function runDriftPreflight(database, options) {
  ui.step("Running preflight drift check");
  const report = await introspectDatabase(database);
  const schema = await loadSchemaDefinition(database);
  const diff = buildSchemaDiff({ schema, liveReport: report });

  if ((diff.operations || []).length === 0) {
    ui.info("Preflight drift check passed.");
    return;
  }

  const summary = getDriftSummary(diff);
  if (options.force) {
    ui.warn(`Preflight drift detected but proceeding with --force (${summary}).`);
    return;
  }

  throw new Error(
    `Preflight drift detected (${summary}). Recreate migrations or run with --force to proceed.`
  );
}

async function confirmDestructiveOperations(operations, options) {
  const destructive = operations.filter((op) => isDestructiveOperation(op));
  if (destructive.length === 0 || options.yes) {
    return;
  }

  if (!isInteractiveSession()) {
    throw new Error(
      "Destructive migration operations detected in non-interactive mode. Re-run with --yes to proceed."
    );
  }

  ui.warn(`Destructive operations detected: ${destructive.length}`);
  for (const op of destructive) {
    ui.bullet(`${op.type} ${op.table || op.collection || ""}`);
  }

  const answer = await prompts({
    type: "confirm",
    name: "confirmed",
    message: "Continue with destructive migration operations?",
    initial: false
  });

  if (!answer.confirmed) {
    throw new Error("Migration aborted by user.");
  }
}

export async function migrationUpCommand(options = {}) {
  ui.section("Migration Up");

  const config = loadConfig({ allowMissing: false, env: options.env });
  const database = pickDatabase(config, options.db);
  const lockTimeoutMs = parseLockTimeout(options);

  if (!database) {
    throw new Error("No configured database found.");
  }

  if (String(database.connectionUrl || "").startsWith("${")) {
    throw new Error(
      `Connection URL for '${database.alias}' is unresolved. Set environment variable and retry.`
    );
  }

  const state = loadMigrationState();
  const aliasState = state.aliases?.[database.alias] || { applied: [] };
  const migrations = listMigrations({ alias: database.alias });
  const pending = migrations.filter((migration) => !aliasState.applied.includes(migration.id));

  const count = options.count ? Number(options.count) : pending.length;
  const selected = pending.slice(0, Math.max(0, count));

  if (selected.length === 0) {
    ui.info("No pending migrations.");
    return;
  }

  ui.info(`Selected ${selected.length} migration(s) for up.`);
  for (const migration of selected) {
    ui.bullet(`${migration.id} (${migration.name})`);
    for (const op of migration.up) {
      ui.bullet(`  ${op.type} ${op.table || op.collection || ""}`);
    }
  }

  if (!options.apply) {
    ui.warn("Dry-run only. Re-run with --apply to execute and persist state.");
    return;
  }

  await runDriftPreflight(database, options);
  await confirmDestructiveOperations(selected.flatMap((migration) => migration.up || []), options);

  const releaseLock = await acquireMigrationFileLock({ timeoutMs: lockTimeoutMs });

  try {
    for (const migration of selected) {
      const result = await executeOperations(database, migration.up, {
        useTransaction: true,
        lockKey: `dbplug:migration:${database.alias}`,
        lockTimeoutSeconds: Math.ceil(lockTimeoutMs / 1000)
      });
      ui.success(
        `Applied ${migration.id}: ${result.applied.length} operation(s), ${result.skipped.length} skipped.`
      );
      aliasState.applied.push(migration.id);
    }
  } finally {
    await releaseLock();
  }

  state.aliases = state.aliases || {};
  state.aliases[database.alias] = aliasState;
  saveMigrationState(state);
}
