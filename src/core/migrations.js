import fs from "node:fs";
import path from "node:path";
import { MongoClient } from "mongodb";
import pg from "pg";
import mysql from "mysql2/promise";
import { DBPlugError } from "./errors.js";

const { Client } = pg;

function ensureMigrationDirs(cwd = process.cwd()) {
  const dir = path.join(cwd, "db", "migrations");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getStatePath(cwd = process.cwd()) {
  return path.join(ensureMigrationDirs(cwd), ".migration-state.json");
}

function getLockPath(cwd = process.cwd()) {
  return path.join(ensureMigrationDirs(cwd), ".migration.lock");
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function acquireMigrationFileLock({
  cwd = process.cwd(),
  timeoutMs = 30000,
  pollIntervalMs = 200
} = {}) {
  const lockPath = getLockPath(cwd);
  const started = Date.now();

  while (Date.now() - started <= timeoutMs) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      const meta = {
        pid: process.pid,
        createdAt: new Date().toISOString()
      };
      fs.writeFileSync(fd, `${JSON.stringify(meta)}\n`, "utf8");

      return async () => {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close failures on cleanup
        }
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // ignore missing lock file on cleanup
        }
      };
    } catch (error) {
      if (error?.code !== "EEXIST") {
        throw error;
      }
      await wait(pollIntervalMs);
    }
  }

  throw new DBPlugError(
    "MIGRATION_LOCK_TIMEOUT",
    `Timed out waiting for migration lock after ${timeoutMs}ms.`,
    "Another migration process may be running. Retry later or increase --lock-timeout."
  );
}

export function loadMigrationState({ cwd = process.cwd() } = {}) {
  const statePath = getStatePath(cwd);
  if (!fs.existsSync(statePath)) {
    return {
      version: "1.0",
      aliases: {}
    };
  }

  return JSON.parse(fs.readFileSync(statePath, "utf8"));
}

export function saveMigrationState(state, { cwd = process.cwd() } = {}) {
  const statePath = getStatePath(cwd);
  fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function slugify(value) {
  return String(value || "migration")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function mapTypeToSql(fieldDef, dbType) {
  const type = typeof fieldDef === "string" ? fieldDef : fieldDef?.type;
  const lower = String(type || "string").toLowerCase();

  if (Array.isArray(fieldDef?.enum) && fieldDef.enum.length > 0) {
    if (dbType === "mysql") {
      const values = fieldDef.enum
        .map((value) => `'${String(value).replace(/'/g, "''")}'`)
        .join(", ");
      return `ENUM(${values})`;
    }
    return "TEXT";
  }

  if (lower.includes("uuid")) {
    return "UUID";
  }

  if (lower.includes("int") || lower === "number") {
    return "INTEGER";
  }

  if (lower.includes("bool")) {
    return dbType === "mysql" ? "BOOLEAN" : "BOOLEAN";
  }

  if (lower.includes("time") || lower.includes("date")) {
    return "TIMESTAMP";
  }

  return dbType === "mysql" ? "VARCHAR(255)" : "TEXT";
}

function reverseOperation(operation) {
  switch (operation.type) {
    case "create_table":
      return { type: "drop_table", table: operation.table };
    case "drop_table":
      return {
        type: "create_table",
        table: operation.table,
        fields: operation.fields || { id: { type: "integer", nullable: false } }
      };
    case "add_column":
      return { type: "drop_column", table: operation.table, column: operation.column };
    case "drop_column":
      return {
        type: "add_column",
        table: operation.table,
        column: operation.column,
        dataType: operation.dataType || "TEXT",
        nullable: operation.nullable !== undefined ? operation.nullable : true
      };
    case "alter_nullability":
      return {
        ...operation,
        nullable: !operation.nullable
      };
    case "alter_unique":
      return {
        ...operation,
        unique: !operation.unique
      };
    case "alter_default":
      return {
        ...operation,
        defaultValue: operation.previousDefault
      };
    case "add_index":
      return {
        type: "drop_index",
        table: operation.table,
        name: operation.name,
        fields: operation.fields,
        unique: operation.unique
      };
    case "drop_index":
      return {
        type: "add_index",
        table: operation.table,
        name: operation.name,
        fields: operation.fields,
        unique: operation.unique
      };
    case "add_foreign_key":
      return {
        type: "drop_foreign_key",
        table: operation.table,
        name: operation.name,
        column: operation.column,
        references: operation.references
      };
    case "drop_foreign_key":
      return {
        type: "add_foreign_key",
        table: operation.table,
        name: operation.name,
        column: operation.column,
        references: operation.references,
        onDelete: operation.onDelete,
        onUpdate: operation.onUpdate
      };
    case "add_enum":
      return {
        type: "drop_enum",
        name: operation.name,
        values: operation.values
      };
    case "drop_enum":
      return {
        type: "add_enum",
        name: operation.name,
        values: operation.values
      };
    case "alter_enum":
      return {
        ...operation,
        values: operation.previousValues
      };
    case "create_collection":
      return { type: "drop_collection", collection: operation.collection };
    case "drop_collection":
      return { type: "create_collection", collection: operation.collection };
    default:
      return { ...operation, unsupported: true };
  }
}

export function isDestructiveOperation(operation) {
  const type = String(operation?.type || "");
  return type === "drop_table" || type === "drop_column" || type === "drop_collection";
}

function hashLockKey(input) {
  const value = String(input || "dbplug:migration");
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0;
  }

  const positive = Math.abs(hash);
  return positive === 0 ? 1 : positive;
}

function mapDiffToOperation(diffOperation, databaseType) {
  const isSql = databaseType === "postgresql" || databaseType === "mysql";
  const isMongo = databaseType === "mongodb";

  if (diffOperation.action === "create_model") {
    if (isSql) {
      return {
        type: "create_table",
        table: diffOperation.model,
        fields: diffOperation.fields
      };
    }

    if (isMongo) {
      return {
        type: "create_collection",
        collection: diffOperation.model
      };
    }
  }

  if (diffOperation.action === "drop_model") {
    if (isSql) {
      return {
        type: "drop_table",
        table: diffOperation.model,
        fields: diffOperation.fields
      };
    }

    if (isMongo) {
      return {
        type: "drop_collection",
        collection: diffOperation.model
      };
    }
  }

  if (diffOperation.action === "add_field" && isSql) {
    return {
      type: "add_column",
      table: diffOperation.model,
      column: diffOperation.field,
      dataType: mapTypeToSql(diffOperation.to, databaseType),
      nullable: diffOperation.to?.nullable !== undefined ? Boolean(diffOperation.to.nullable) : true,
      defaultValue: diffOperation.to?.default,
      unique: Boolean(diffOperation.to?.unique)
    };
  }

  if (diffOperation.action === "drop_field" && isSql) {
    return {
      type: "drop_column",
      table: diffOperation.model,
      column: diffOperation.field,
      dataType: mapTypeToSql(diffOperation.from, databaseType),
      nullable: diffOperation.from?.nullable !== undefined ? Boolean(diffOperation.from.nullable) : true
    };
  }

  if (diffOperation.action === "alter_nullability" && isSql) {
    return {
      type: "alter_nullability",
      table: diffOperation.model,
      column: diffOperation.field,
      nullable: Boolean(diffOperation.to?.nullable),
      dataType: mapTypeToSql(diffOperation.to, databaseType)
    };
  }

  if (diffOperation.action === "alter_unique" && isSql) {
    return {
      type: "alter_unique",
      table: diffOperation.model,
      column: diffOperation.field,
      unique: Boolean(diffOperation.to?.unique)
    };
  }

  if (diffOperation.action === "alter_default" && isSql) {
    return {
      type: "alter_default",
      table: diffOperation.model,
      column: diffOperation.field,
      defaultValue: diffOperation.to?.default,
      previousDefault: diffOperation.from?.default
    };
  }

  if (diffOperation.action === "add_index" && isSql) {
    const index = diffOperation.to || {};
    return {
      type: "add_index",
      table: diffOperation.model,
      name: index.name || `idx_${diffOperation.model}_${(index.fields || []).join("_")}`,
      fields: Array.isArray(index.fields) ? index.fields : [],
      unique: Boolean(index.unique)
    };
  }

  if (diffOperation.action === "drop_index" && isSql) {
    const index = diffOperation.from || {};
    return {
      type: "drop_index",
      table: diffOperation.model,
      name: index.name || `idx_${diffOperation.model}_${(index.fields || []).join("_")}`,
      fields: Array.isArray(index.fields) ? index.fields : [],
      unique: Boolean(index.unique)
    };
  }

  if (diffOperation.action === "add_foreign_key" && isSql) {
    const from = diffOperation.to || {};
    return {
      type: "add_foreign_key",
      table: diffOperation.model,
      name: from.name || `fk_${diffOperation.model}_${from.column || diffOperation.field || "id"}`,
      column: from.column || diffOperation.field,
      references: from.references || {
        model: from.model,
        field: from.field || "id"
      },
      onDelete: from.onDelete,
      onUpdate: from.onUpdate
    };
  }

  if (diffOperation.action === "drop_foreign_key" && isSql) {
    const from = diffOperation.from || {};
    return {
      type: "drop_foreign_key",
      table: diffOperation.model,
      name: from.name || `fk_${diffOperation.model}_${from.column || diffOperation.field || "id"}`,
      column: from.column || diffOperation.field,
      references: from.references || {
        model: from.model,
        field: from.field || "id"
      },
      onDelete: from.onDelete,
      onUpdate: from.onUpdate
    };
  }

  if (diffOperation.action === "add_enum" && databaseType === "postgresql") {
    return {
      type: "add_enum",
      name: diffOperation.to?.name,
      values: diffOperation.to?.values || []
    };
  }

  if (diffOperation.action === "drop_enum" && databaseType === "postgresql") {
    return {
      type: "drop_enum",
      name: diffOperation.from?.name,
      values: diffOperation.from?.values || []
    };
  }

  if (diffOperation.action === "alter_enum" && databaseType === "postgresql") {
    return {
      type: "alter_enum",
      name: diffOperation.to?.name,
      values: diffOperation.to?.values || [],
      previousValues: diffOperation.from?.values || []
    };
  }

  return {
    type: "unsupported",
    reason: `Unsupported diff operation '${diffOperation.action}' for ${databaseType}`
  };
}

export function buildMigrationFromDiff({ alias, databaseType, name, diff }) {
  const up = diff.operations.map((op) => mapDiffToOperation(op, databaseType));
  const down = [...up].reverse().map((operation) => reverseOperation(operation));

  const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const slug = slugify(name);
  const id = `${timestamp}-${slug}`;

  return {
    id,
    name,
    alias,
    databaseType,
    createdAt: new Date().toISOString(),
    dryRunDefault: true,
    summary: diff.summary,
    up,
    down
  };
}

export function writeMigrationFile(migration, { cwd = process.cwd() } = {}) {
  const dir = ensureMigrationDirs(cwd);
  const fileName = `${migration.id}.json`;
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, `${JSON.stringify(migration, null, 2)}\n`, "utf8");
  return filePath;
}

export function listMigrations({ cwd = process.cwd(), alias } = {}) {
  const dir = ensureMigrationDirs(cwd);
  const entries = fs.readdirSync(dir);
  const migrations = [];

  for (const entry of entries) {
    if (!entry.endsWith(".json") || entry === ".migration-state.json") {
      continue;
    }

    const filePath = path.join(dir, entry);
    const migration = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!alias || migration.alias === alias) {
      migrations.push(migration);
    }
  }

  migrations.sort((a, b) => a.id.localeCompare(b.id));
  return migrations;
}

function quotePgIdent(value) {
  return `"${String(value || "").replace(/"/g, '""')}"`;
}

function quoteMysqlIdent(value) {
  return `\`${String(value || "").replace(/`/g, "``")}\``;
}

function toSqlLiteral(value) {
  if (value === null) {
    return "NULL";
  }
  if (value === undefined) {
    return "NULL";
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "NULL";
  }
  if (typeof value === "boolean") {
    return value ? "TRUE" : "FALSE";
  }
  return `'${String(value).replace(/'/g, "''")}'`;
}

function buildPgColumnDef(columnName, fieldDef = {}) {
  const parts = [quotePgIdent(columnName), mapTypeToSql(fieldDef, "postgresql")];

  if (fieldDef.nullable === false) {
    parts.push("NOT NULL");
  }

  if (fieldDef.default !== undefined) {
    parts.push(`DEFAULT ${toSqlLiteral(fieldDef.default)}`);
  }

  return parts.join(" ");
}

function buildMysqlColumnDef(columnName, fieldDef = {}) {
  const parts = [quoteMysqlIdent(columnName), mapTypeToSql(fieldDef, "mysql")];

  parts.push(fieldDef.nullable === false ? "NOT NULL" : "NULL");

  if (fieldDef.default !== undefined) {
    parts.push(`DEFAULT ${toSqlLiteral(fieldDef.default)}`);
  }

  return parts.join(" ");
}

async function executePostgres(databaseConfig, operations, options = {}) {
  const useTransaction = options.useTransaction !== false;
  const lockKey = options.lockKey;
  const client = new Client({ connectionString: databaseConfig.connectionUrl });
  await client.connect();
  const applied = [];
  const skipped = [];
  const advisoryKey = lockKey ? hashLockKey(lockKey) : null;
  let transactionOpen = false;

  try {
    if (advisoryKey !== null) {
      await client.query("SELECT pg_advisory_lock($1)", [advisoryKey]);
    }

    if (useTransaction) {
      await client.query("BEGIN");
      transactionOpen = true;
    }

    for (const op of operations) {
      if (op.type === "unsupported") {
        skipped.push(op);
        continue;
      }

      if (op.type === "create_table") {
        const fieldEntries = Object.entries(op.fields || {});
        const columnDefs =
          fieldEntries.length > 0
            ? fieldEntries.map(([columnName, fieldDef]) => buildPgColumnDef(columnName, fieldDef))
            : ["id SERIAL PRIMARY KEY"];
        await client.query(
          `CREATE TABLE IF NOT EXISTS ${quotePgIdent(op.table)} (${columnDefs.join(", ")})`
        );

        for (const [columnName, fieldDef] of fieldEntries) {
          if (fieldDef?.primaryKey) {
            await client.query(
              `ALTER TABLE ${quotePgIdent(op.table)} ADD PRIMARY KEY (${quotePgIdent(columnName)})`
            ).catch(() => undefined);
          }

          if (fieldDef?.unique) {
            const uniqueName = `uq_${op.table}_${columnName}`;
            await client.query(
              `ALTER TABLE ${quotePgIdent(op.table)} ADD CONSTRAINT ${quotePgIdent(uniqueName)} UNIQUE (${quotePgIdent(columnName)})`
            ).catch(() => undefined);
          }
        }
        applied.push(op);
        continue;
      }

      if (op.type === "drop_table") {
        await client.query(`DROP TABLE IF EXISTS ${quotePgIdent(op.table)}`);
        applied.push(op);
        continue;
      }

      if (op.type === "add_column") {
        const nullableClause = op.nullable ? "" : " NOT NULL";
        const defaultClause = op.defaultValue !== undefined ? ` DEFAULT ${toSqlLiteral(op.defaultValue)}` : "";
        await client.query(
          `ALTER TABLE ${quotePgIdent(op.table)} ADD COLUMN IF NOT EXISTS ${quotePgIdent(op.column)} ${op.dataType}${nullableClause}${defaultClause}`
        );

        if (op.unique) {
          const uniqueName = `uq_${op.table}_${op.column}`;
          await client.query(
            `ALTER TABLE ${quotePgIdent(op.table)} ADD CONSTRAINT ${quotePgIdent(uniqueName)} UNIQUE (${quotePgIdent(op.column)})`
          ).catch(() => undefined);
        }
        applied.push(op);
        continue;
      }

      if (op.type === "drop_column") {
        await client.query(
          `ALTER TABLE ${quotePgIdent(op.table)} DROP COLUMN IF EXISTS ${quotePgIdent(op.column)}`
        );
        applied.push(op);
        continue;
      }

      if (op.type === "alter_nullability") {
        const clause = op.nullable ? "DROP" : "SET";
        await client.query(
          `ALTER TABLE ${quotePgIdent(op.table)} ALTER COLUMN ${quotePgIdent(op.column)} ${clause} NOT NULL`
        );
        applied.push(op);
        continue;
      }

      if (op.type === "alter_unique") {
        const uniqueName = `uq_${op.table}_${op.column}`;
        if (op.unique) {
          await client.query(
            `ALTER TABLE ${quotePgIdent(op.table)} ADD CONSTRAINT ${quotePgIdent(uniqueName)} UNIQUE (${quotePgIdent(op.column)})`
          ).catch(() => undefined);
        } else {
          await client.query(
            `ALTER TABLE ${quotePgIdent(op.table)} DROP CONSTRAINT IF EXISTS ${quotePgIdent(uniqueName)}`
          );
        }
        applied.push(op);
        continue;
      }

      if (op.type === "alter_default") {
        if (op.defaultValue === undefined || op.defaultValue === null) {
          await client.query(
            `ALTER TABLE ${quotePgIdent(op.table)} ALTER COLUMN ${quotePgIdent(op.column)} DROP DEFAULT`
          );
        } else {
          await client.query(
            `ALTER TABLE ${quotePgIdent(op.table)} ALTER COLUMN ${quotePgIdent(op.column)} SET DEFAULT ${toSqlLiteral(op.defaultValue)}`
          );
        }
        applied.push(op);
        continue;
      }

      if (op.type === "add_index") {
        const fields = (op.fields || []).map((field) => quotePgIdent(field)).join(", ");
        const uniqueClause = op.unique ? "UNIQUE " : "";
        await client.query(
          `CREATE ${uniqueClause}INDEX IF NOT EXISTS ${quotePgIdent(op.name)} ON ${quotePgIdent(op.table)} (${fields})`
        );
        applied.push(op);
        continue;
      }

      if (op.type === "drop_index") {
        await client.query(`DROP INDEX IF EXISTS ${quotePgIdent(op.name)}`);
        applied.push(op);
        continue;
      }

      if (op.type === "add_foreign_key") {
        const references = op.references || {};
        const onDeleteClause = op.onDelete ? ` ON DELETE ${op.onDelete}` : "";
        const onUpdateClause = op.onUpdate ? ` ON UPDATE ${op.onUpdate}` : "";
        await client.query(
          `ALTER TABLE ${quotePgIdent(op.table)} ADD CONSTRAINT ${quotePgIdent(op.name)} FOREIGN KEY (${quotePgIdent(op.column)}) REFERENCES ${quotePgIdent(references.model)} (${quotePgIdent(references.field || "id")})${onDeleteClause}${onUpdateClause}`
        ).catch(() => undefined);
        applied.push(op);
        continue;
      }

      if (op.type === "drop_foreign_key") {
        await client.query(
          `ALTER TABLE ${quotePgIdent(op.table)} DROP CONSTRAINT IF EXISTS ${quotePgIdent(op.name)}`
        );
        applied.push(op);
        continue;
      }

      if (op.type === "add_enum") {
        const valuesSql = (op.values || []).map((value) => toSqlLiteral(value)).join(", ");
        await client.query(
          `DO $$ BEGIN CREATE TYPE ${quotePgIdent(op.name)} AS ENUM (${valuesSql}); EXCEPTION WHEN duplicate_object THEN null; END $$;`
        );
        applied.push(op);
        continue;
      }

      if (op.type === "drop_enum") {
        await client.query(`DROP TYPE IF EXISTS ${quotePgIdent(op.name)}`);
        applied.push(op);
        continue;
      }

      if (op.type === "alter_enum") {
        for (const value of op.values || []) {
          await client.query(
            `DO $$ BEGIN ALTER TYPE ${quotePgIdent(op.name)} ADD VALUE IF NOT EXISTS ${toSqlLiteral(value)}; EXCEPTION WHEN duplicate_object THEN null; END $$;`
          );
        }
        applied.push(op);
        continue;
      }

      skipped.push({ ...op, reason: "Unsupported PostgreSQL operation" });
    }
    if (transactionOpen) {
      await client.query("COMMIT");
      transactionOpen = false;
    }
  } catch (error) {
    if (transactionOpen) {
      await client.query("ROLLBACK").catch(() => undefined);
    }
    throw error;
  } finally {
    if (advisoryKey !== null) {
      await client.query("SELECT pg_advisory_unlock($1)", [advisoryKey]).catch(() => undefined);
    }
    await client.end().catch(() => undefined);
  }

  return { applied, skipped };
}

async function executeMysql(databaseConfig, operations, options = {}) {
  const useTransaction = options.useTransaction !== false;
  const lockKey = options.lockKey;
  const lockTimeoutSeconds =
    options.lockTimeoutSeconds !== undefined ? Number(options.lockTimeoutSeconds) : 30;
  const connection = await mysql.createConnection({ uri: databaseConfig.connectionUrl });
  const applied = [];
  const skipped = [];
  let transactionOpen = false;

  try {
    if (lockKey) {
      const [rows] = await connection.query("SELECT GET_LOCK(?, ?) AS lock_ok", [
        String(lockKey),
        Math.max(1, lockTimeoutSeconds)
      ]);

      if (!rows?.[0]?.lock_ok) {
        throw new DBPlugError(
          "MIGRATION_LOCK_TIMEOUT",
          "Timed out waiting for MySQL migration lock.",
          "Another migration process may be running for this database alias."
        );
      }
    }

    if (useTransaction) {
      await connection.beginTransaction();
      transactionOpen = true;
    }

    for (const op of operations) {
      if (op.type === "unsupported") {
        skipped.push(op);
        continue;
      }

      if (op.type === "create_table") {
        const fieldEntries = Object.entries(op.fields || {});
        const columnDefs =
          fieldEntries.length > 0
            ? fieldEntries.map(([columnName, fieldDef]) => buildMysqlColumnDef(columnName, fieldDef))
            : ["id BIGINT AUTO_INCREMENT PRIMARY KEY"];
        await connection.query(
          `CREATE TABLE IF NOT EXISTS ${quoteMysqlIdent(op.table)} (${columnDefs.join(", ")})`
        );

        for (const [columnName, fieldDef] of fieldEntries) {
          if (fieldDef?.primaryKey) {
            await connection.query(
              `ALTER TABLE ${quoteMysqlIdent(op.table)} ADD PRIMARY KEY (${quoteMysqlIdent(columnName)})`
            ).catch(() => undefined);
          }

          if (fieldDef?.unique) {
            const uniqueName = `uq_${op.table}_${columnName}`;
            await connection.query(
              `ALTER TABLE ${quoteMysqlIdent(op.table)} ADD CONSTRAINT ${quoteMysqlIdent(uniqueName)} UNIQUE (${quoteMysqlIdent(columnName)})`
            ).catch(() => undefined);
          }
        }
        applied.push(op);
        continue;
      }

      if (op.type === "drop_table") {
        await connection.query(`DROP TABLE IF EXISTS ${quoteMysqlIdent(op.table)}`);
        applied.push(op);
        continue;
      }

      if (op.type === "add_column") {
        const nullableClause = op.nullable ? "NULL" : "NOT NULL";
        const defaultClause = op.defaultValue !== undefined ? ` DEFAULT ${toSqlLiteral(op.defaultValue)}` : "";
        await connection.query(
          `ALTER TABLE ${quoteMysqlIdent(op.table)} ADD COLUMN ${quoteMysqlIdent(op.column)} ${op.dataType} ${nullableClause}${defaultClause}`
        );

        if (op.unique) {
          const uniqueName = `uq_${op.table}_${op.column}`;
          await connection.query(
            `ALTER TABLE ${quoteMysqlIdent(op.table)} ADD CONSTRAINT ${quoteMysqlIdent(uniqueName)} UNIQUE (${quoteMysqlIdent(op.column)})`
          ).catch(() => undefined);
        }
        applied.push(op);
        continue;
      }

      if (op.type === "drop_column") {
        await connection.query(
          `ALTER TABLE ${quoteMysqlIdent(op.table)} DROP COLUMN ${quoteMysqlIdent(op.column)}`
        );
        applied.push(op);
        continue;
      }

      if (op.type === "alter_nullability") {
        const nullableClause = op.nullable ? "NULL" : "NOT NULL";
        await connection.query(
          `ALTER TABLE ${quoteMysqlIdent(op.table)} MODIFY COLUMN ${quoteMysqlIdent(op.column)} ${op.dataType} ${nullableClause}`
        );
        applied.push(op);
        continue;
      }

      if (op.type === "alter_unique") {
        const uniqueName = `uq_${op.table}_${op.column}`;
        if (op.unique) {
          await connection.query(
            `ALTER TABLE ${quoteMysqlIdent(op.table)} ADD CONSTRAINT ${quoteMysqlIdent(uniqueName)} UNIQUE (${quoteMysqlIdent(op.column)})`
          ).catch(() => undefined);
        } else {
          await connection.query(
            `ALTER TABLE ${quoteMysqlIdent(op.table)} DROP INDEX ${quoteMysqlIdent(uniqueName)}`
          ).catch(() => undefined);
        }
        applied.push(op);
        continue;
      }

      if (op.type === "alter_default") {
        if (op.defaultValue === undefined || op.defaultValue === null) {
          await connection.query(
            `ALTER TABLE ${quoteMysqlIdent(op.table)} ALTER ${quoteMysqlIdent(op.column)} DROP DEFAULT`
          ).catch(() => undefined);
        } else {
          await connection.query(
            `ALTER TABLE ${quoteMysqlIdent(op.table)} ALTER ${quoteMysqlIdent(op.column)} SET DEFAULT ${toSqlLiteral(op.defaultValue)}`
          ).catch(() => undefined);
        }
        applied.push(op);
        continue;
      }

      if (op.type === "add_index") {
        const fields = (op.fields || []).map((field) => quoteMysqlIdent(field)).join(", ");
        const uniqueClause = op.unique ? "UNIQUE " : "";
        await connection.query(
          `CREATE ${uniqueClause}INDEX ${quoteMysqlIdent(op.name)} ON ${quoteMysqlIdent(op.table)} (${fields})`
        );
        applied.push(op);
        continue;
      }

      if (op.type === "drop_index") {
        await connection.query(
          `DROP INDEX ${quoteMysqlIdent(op.name)} ON ${quoteMysqlIdent(op.table)}`
        ).catch(() => undefined);
        applied.push(op);
        continue;
      }

      if (op.type === "add_foreign_key") {
        const references = op.references || {};
        const onDeleteClause = op.onDelete ? ` ON DELETE ${op.onDelete}` : "";
        const onUpdateClause = op.onUpdate ? ` ON UPDATE ${op.onUpdate}` : "";
        await connection.query(
          `ALTER TABLE ${quoteMysqlIdent(op.table)} ADD CONSTRAINT ${quoteMysqlIdent(op.name)} FOREIGN KEY (${quoteMysqlIdent(op.column)}) REFERENCES ${quoteMysqlIdent(references.model)} (${quoteMysqlIdent(references.field || "id")})${onDeleteClause}${onUpdateClause}`
        ).catch(() => undefined);
        applied.push(op);
        continue;
      }

      if (op.type === "drop_foreign_key") {
        await connection.query(
          `ALTER TABLE ${quoteMysqlIdent(op.table)} DROP FOREIGN KEY ${quoteMysqlIdent(op.name)}`
        ).catch(() => undefined);
        applied.push(op);
        continue;
      }

      skipped.push({ ...op, reason: "Unsupported MySQL operation" });
    }
    if (transactionOpen) {
      await connection.commit();
      transactionOpen = false;
    }
  } catch (error) {
    if (transactionOpen) {
      await connection.rollback().catch(() => undefined);
    }
    throw error;
  } finally {
    if (lockKey) {
      await connection.query("SELECT RELEASE_LOCK(?)", [String(lockKey)]).catch(() => undefined);
    }
    await connection.end().catch(() => undefined);
  }

  return { applied, skipped };
}

async function executeMongo(databaseConfig, operations) {
  const client = new MongoClient(databaseConfig.connectionUrl);
  await client.connect();
  const db = client.db();
  const applied = [];
  const skipped = [];

  try {
    for (const op of operations) {
      if (op.type === "create_collection") {
        const exists = await db.listCollections({ name: op.collection }).toArray();
        if (exists.length === 0) {
          await db.createCollection(op.collection);
        }
        applied.push(op);
        continue;
      }

      if (op.type === "drop_collection") {
        await db.collection(op.collection).drop().catch(() => undefined);
        applied.push(op);
        continue;
      }

      skipped.push({ ...op, reason: "Unsupported MongoDB operation" });
    }
  } finally {
    await client.close().catch(() => undefined);
  }

  return { applied, skipped };
}

export async function executeOperations(databaseConfig, operations, options = {}) {
  if (databaseConfig.type === "postgresql") {
    return executePostgres(databaseConfig, operations, options);
  }

  if (databaseConfig.type === "mysql") {
    return executeMysql(databaseConfig, operations, options);
  }

  if (databaseConfig.type === "mongodb") {
    return executeMongo(databaseConfig, operations);
  }

  throw new DBPlugError(
    "UNSUPPORTED_DATABASE",
    `Unsupported database type for migration execution: ${databaseConfig.type}`
  );
}
