import fs from "node:fs";
import path from "node:path";
import { createAdapter } from "../adapters/index.js";

function ensureMigrationDirs(cwd = process.cwd()) {
  const root = path.join(cwd, "db", "data-migrations");
  const progressRoot = path.join(root, "progress");
  fs.mkdirSync(progressRoot, { recursive: true });
  return { root, progressRoot };
}

export function getDataMigrationPaths({ cwd = process.cwd(), runId, table } = {}) {
  const dirs = ensureMigrationDirs(cwd);
  const statePath = path.join(dirs.root, ".data-migration-state.json");
  const runProgressDir = runId ? path.join(dirs.progressRoot, runId) : null;
  const tableProgressPath = runId && table
    ? path.join(runProgressDir, `${sanitizeName(table)}.json`)
    : null;

  return {
    rootDir: dirs.root,
    progressRootDir: dirs.progressRoot,
    statePath,
    runProgressDir,
    tableProgressPath
  };
}

export function loadDataMigrationState({ cwd = process.cwd() } = {}) {
  const { statePath } = getDataMigrationPaths({ cwd });
  if (!fs.existsSync(statePath)) {
    return {
      version: "1.0",
      runs: {}
    };
  }

  return JSON.parse(fs.readFileSync(statePath, "utf8"));
}

export function saveDataMigrationState(state, { cwd = process.cwd() } = {}) {
  const { statePath } = getDataMigrationPaths({ cwd });
  fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  return statePath;
}

function sanitizeName(value) {
  return String(value || "unknown").replace(/[^a-zA-Z0-9_.-]+/g, "_");
}

function nowIso() {
  return new Date().toISOString();
}

function createRunId() {
  return `run-${new Date().toISOString().replace(/[.:TZ-]/g, "").slice(0, 14)}`;
}

function normalizeToken(token) {
  if (token === undefined) return null;
  return token;
}

function persistTableProgress({ cwd, runId, table, progress }) {
  const { runProgressDir, tableProgressPath } = getDataMigrationPaths({ cwd, runId, table });
  fs.mkdirSync(runProgressDir, { recursive: true });
  fs.writeFileSync(tableProgressPath, `${JSON.stringify(progress, null, 2)}\n`, "utf8");
}

function findLatestRunId(state, sourceAlias, targetAlias) {
  const runs = Object.entries(state.runs || {})
    .filter(([, run]) => run.sourceAlias === sourceAlias && run.targetAlias === targetAlias)
    .sort((a, b) => String(b[1].startedAt || "").localeCompare(String(a[1].startedAt || "")));

  return runs[0]?.[0] || null;
}

function ensureRunRecord(state, runId, sourceConfig, targetConfig, options) {
  state.runs = state.runs || {};
  state.runs[runId] = state.runs[runId] || {
    runId,
    sourceAlias: sourceConfig.alias,
    sourceType: sourceConfig.type,
    targetAlias: targetConfig.alias,
    targetType: targetConfig.type,
    tables: {},
    options: {
      batchSize: options.batchSize,
      conflictStrategy: options.conflictStrategy,
      preserveIds: options.preserveIds
    },
    startedAt: nowIso(),
    updatedAt: nowIso(),
    status: "running"
  };

  return state.runs[runId];
}

async function migrateEntity({
  sourceConfig,
  targetConfig,
  table,
  batchSize,
  dryRun,
  preserveIds,
  conflictStrategy,
  logger,
  resumeToken,
  adapterFactory,
  onBatchProgress,
  filterWhere,
  verify
}) {
  const sourceAdapter = adapterFactory(sourceConfig.type);
  const targetAdapter = adapterFactory(targetConfig.type);

  if (typeof sourceAdapter.createReader !== "function") {
    throw new Error(`Adapter '${sourceConfig.type}' does not implement createReader()`);
  }

  if (typeof targetAdapter.createWriter !== "function") {
    throw new Error(`Adapter '${targetConfig.type}' does not implement createWriter()`);
  }

  // Auto-create target table from source schema if not in dry-run and method exists
  if (!dryRun && typeof targetAdapter.createTableFromSource === "function") {
    try {
      await targetAdapter.createTableFromSource(targetConfig, sourceConfig, table);
    } catch (err) {
      logger.warn(`Could not auto-create table: ${err.message}`);
    }
  }

  // For Postgres adapters, try to get the source PK and pass it to the writer
  let sourcePrimaryKey = null;
  if (typeof sourceAdapter.getPrimaryKeyForTable === "function") {
    try {
      sourcePrimaryKey = await sourceAdapter.getPrimaryKeyForTable(sourceConfig, table);
    } catch (err) {
      // continue without PK info
    }
  }

  const reader = await sourceAdapter.createReader(sourceConfig, {
    entity: table,
    batchSize,
    resumeToken,
    filterWhere
  });
  const writer = await targetAdapter.createWriter(targetConfig, {
    entity: table,
    conflictStrategy,
    preserveIds,
    primaryKey: sourcePrimaryKey
  });

  let totalRead = 0;
  let totalWritten = 0;
  let totalSkipped = 0;
  let batches = 0;
  let lastToken = normalizeToken(resumeToken);

  try {
    while (true) {
      const result = await reader.readBatch();
      const rows = result?.rows || [];
      if (rows.length === 0) {
        break;
      }

      batches += 1;
      totalRead += rows.length;
      lastToken = normalizeToken(result?.nextToken);

      if (dryRun) {
        logger.info(`[dry-run] ${table}: batch=${batches}, rows=${rows.length}`);
      } else {
        const writeResult = await writer.writeBatch(rows, {
          conflictStrategy,
          preserveIds
        });
        totalWritten += Number(writeResult?.written || 0);
        totalSkipped += Number(writeResult?.skipped || 0);
      }

      if (typeof onBatchProgress === "function") {
        await onBatchProgress({
          table,
          batches,
          totalRead,
          totalWritten,
          totalSkipped,
          lastToken
        });
      }

      if (result?.done) {
        break;
      }
    }
  } finally {
    await reader.close().catch(() => undefined);
    await writer.close().catch(() => undefined);
  }

  // Verify row counts if requested
  let verifyResult = null;
  if (verify && !dryRun && typeof sourceAdapter.getRowCount === "function" && typeof targetAdapter.getRowCount === "function") {
    try {
      const sourceCount = await sourceAdapter.getRowCount(sourceConfig, table, filterWhere);
      const targetCount = await targetAdapter.getRowCount(targetConfig, table, "");
      verifyResult = {
        sourceCount,
        targetCount,
        match: sourceCount === targetCount
      };
    } catch (err) {
      logger.warn(`Verification failed for ${table}: ${err.message}`);
    }
  }

  return {
    table,
    batches,
    totalRead,
    totalWritten,
    totalSkipped,
    lastToken,
    dryRun,
    verifyResult
  };
}

export async function migrateData({
  sourceConfig,
  targetConfig,
  tables,
  batchSize = 500,
  dryRun = true,
  preserveIds = true,
  conflictStrategy = "skip",
  resume = false,
  runId,
  cwd = process.cwd(),
  logger = console,
  adapterFactory = createAdapter,
  filterWhere = "",
  parallel = false,
  verify = false
}) {
  if (!Array.isArray(tables) || tables.length === 0) {
    throw new Error("No tables provided for migration.");
  }

  const state = loadDataMigrationState({ cwd });
  const effectiveRunId = runId || (resume ? findLatestRunId(state, sourceConfig.alias, targetConfig.alias) : null) || createRunId();
  const run = ensureRunRecord(state, effectiveRunId, sourceConfig, targetConfig, {
    batchSize,
    conflictStrategy,
    preserveIds
  });

  saveDataMigrationState(state, { cwd });

  const results = [];

  if (parallel && tables.length > 1) {
    // Parallel execution
    const promises = tables.map(table =>
      migrateTableWithProgress(
        table,
        sourceConfig,
        targetConfig,
        run,
        {
          batchSize,
          dryRun,
          preserveIds,
          conflictStrategy,
          logger,
          resume,
          cwd,
          state,
          adapterFactory,
          filterWhere,
          verify
        }
      ).then(result => {
        results.push(result);
        return result;
      }).catch(error => {
        results.push({ table, status: "failed", error: error.message });
        throw error;
      })
    );

    try {
      await Promise.all(promises);
    } catch (error) {
      run.status = "failed";
      run.updatedAt = nowIso();
      saveDataMigrationState(state, { cwd });
    }
  } else {
    // Sequential execution
    for (const table of tables) {
      try {
        const result = await migrateTableWithProgress(
          table,
          sourceConfig,
          targetConfig,
          run,
          {
            batchSize,
            dryRun,
            preserveIds,
            conflictStrategy,
            logger,
            resume,
            cwd,
            state,
            adapterFactory,
            filterWhere,
            verify
          }
        );
        results.push(result);
      } catch (error) {
        results.push({ table, status: "failed", error: error.message });
        throw error;
      }
    }
  }

  run.status = "completed";
  run.updatedAt = nowIso();
  saveDataMigrationState(state, { cwd });

  return {
    runId: effectiveRunId,
    source: sourceConfig.alias,
    target: targetConfig.alias,
    dryRun,
    results
  };
}

async function migrateTableWithProgress(
  table,
  sourceConfig,
  targetConfig,
  run,
  {
    batchSize,
    dryRun,
    preserveIds,
    conflictStrategy,
    logger,
    resume,
    cwd,
    state,
    adapterFactory,
    filterWhere,
    verify
  }
) {
  const previous = run.tables[table] || {};
  const tableProgress = {
    table,
    status: "running",
    startedAt: previous.startedAt || nowIso(),
    updatedAt: nowIso(),
    dryRun,
    batchSize,
    conflictStrategy,
    preserveIds,
    lastToken: previous.lastToken ?? null,
    batches: Number(previous.batches || 0),
    totalRead: Number(previous.totalRead || 0),
    totalWritten: Number(previous.totalWritten || 0),
    totalSkipped: Number(previous.totalSkipped || 0),
    error: null
  };

  run.tables[table] = tableProgress;
  run.updatedAt = nowIso();
  saveDataMigrationState(state, { cwd });
  persistTableProgress({ cwd, runId: run.runId, table, progress: tableProgress });

  try {
    const summary = await migrateEntity({
      sourceConfig,
      targetConfig,
      table,
      batchSize,
      dryRun,
      preserveIds,
      conflictStrategy,
      logger,
      resumeToken: resume ? tableProgress.lastToken : null,
      adapterFactory,
      onBatchProgress: async (batchSummary) => {
        tableProgress.updatedAt = nowIso();
        tableProgress.lastToken = batchSummary.lastToken;
        tableProgress.batches = Number(previous.batches || 0) + batchSummary.batches;
        tableProgress.totalRead = Number(previous.totalRead || 0) + batchSummary.totalRead;
        tableProgress.totalWritten = Number(previous.totalWritten || 0) + batchSummary.totalWritten;
        tableProgress.totalSkipped = Number(previous.totalSkipped || 0) + batchSummary.totalSkipped;
        run.tables[table] = tableProgress;
        run.updatedAt = nowIso();
        saveDataMigrationState(state, { cwd });
        persistTableProgress({ cwd, runId: run.runId, table, progress: tableProgress });
      },
      filterWhere,
      verify
    });

    tableProgress.status = "completed";
    tableProgress.updatedAt = nowIso();
    tableProgress.lastToken = summary.lastToken;
    tableProgress.batches = Number(previous.batches || 0) + summary.batches;
    tableProgress.totalRead = Number(previous.totalRead || 0) + summary.totalRead;
    tableProgress.totalWritten = Number(previous.totalWritten || 0) + summary.totalWritten;
    tableProgress.totalSkipped = Number(previous.totalSkipped || 0) + summary.totalSkipped;

    run.tables[table] = tableProgress;
    run.updatedAt = nowIso();
    saveDataMigrationState(state, { cwd });
    persistTableProgress({ cwd, runId: run.runId, table, progress: tableProgress });

    return { status: "ok", ...summary };
  } catch (error) {
    tableProgress.status = "failed";
    tableProgress.updatedAt = nowIso();
    tableProgress.error = error?.message || "Unknown error";
    run.tables[table] = tableProgress;
    run.status = "failed";
    run.updatedAt = nowIso();
    saveDataMigrationState(state, { cwd });
    persistTableProgress({ cwd, runId: run.runId, table, progress: tableProgress });

    return { table, status: "failed", error: tableProgress.error };
  }
}
