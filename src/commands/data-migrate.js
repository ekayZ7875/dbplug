import { loadConfig } from "../core/config.js";
import { ui } from "../core/ui.js";
import { migrateData } from "../core/data-migration.js";

function pickDatabaseByAlias(config, alias) {
  if (!alias) return null;
  return config.databases.find((db) => db.alias === alias);
}

export async function dataMigrateCommand(options = {}) {
  ui.section("Data Migration");

  const config = loadConfig({ allowMissing: false, env: options.env });
  const source = pickDatabaseByAlias(config, options.source);
  const target = pickDatabaseByAlias(config, options.target);

  if (!source) throw new Error(`Source database alias '${options.source}' not found in config.`);
  if (!target) throw new Error(`Target database alias '${options.target}' not found in config.`);

  if (String(source.connectionUrl || "").startsWith("${") || String(target.connectionUrl || "").startsWith("${")) {
    throw new Error("One or both connection URLs are unresolved environment variables.");
  }

  const tables = (options.tables || "").split(",").map((t) => t.trim()).filter(Boolean);
  if (tables.length === 0) throw new Error("No tables specified. Use --tables a,b,c");

  const batchSize = Number(options.batchSize || 500);
  const dryRun = options.apply ? false : true;
  const resume = Boolean(options.resume);
  const parallel = Boolean(options.parallel);
  const verify = Boolean(options.verify);
  const filterWhere = String(options.where || "").trim();
  const preserveIds = options.preserveIds === undefined ? true : options.preserveIds === "true" || options.preserveIds === true;
  const conflict = options.conflict || "skip";

  ui.info(`Source: ${source.alias} → ${target.alias}`);
  ui.info(`Tables: ${tables.join(", ")}`);
  ui.info(`Mode: ${dryRun ? "dry-run" : "apply"} | Batch: ${batchSize} | Parallel: ${parallel} | Verify: ${verify}`);
  if (filterWhere) {
    ui.info(`Filter: WHERE ${filterWhere}`);
  }

  const result = await migrateData({
    sourceConfig: source,
    targetConfig: target,
    tables,
    batchSize,
    dryRun,
    preserveIds,
    conflictStrategy: conflict,
    resume,
    runId: options.runId,
    logger: ui,
    filterWhere,
    parallel,
    verify
  });

  ui.success(`Run ID: ${result.runId}`);
  for (const entry of result.results) {
    if (entry.status === "ok") {
      const verify_msg = entry.verifyResult
        ? ` [verify: src=${entry.verifyResult.sourceCount}, tgt=${entry.verifyResult.targetCount}, ${entry.verifyResult.match ? "✓" : "✗"}]`
        : "";
      ui.success(
        `${entry.table}: batches=${entry.batches}, read=${entry.totalRead}, written=${entry.totalWritten}, skipped=${entry.totalSkipped}${verify_msg}`
      );
      continue;
    }
    ui.error(`${entry.table}: ${entry.error}`);
  }

  return result;
}
