import fs from "node:fs";
import path from "node:path";
import { MongoClient } from "mongodb";
import pg from "pg";
import mysql from "mysql2/promise";
import { DBPlugError } from "./errors.js";

const { Client } = pg;

function ensureSeedDirs(cwd = process.cwd()) {
  const dir = path.join(cwd, "db", "seeds");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getSeedStatePath(cwd = process.cwd()) {
  return path.join(ensureSeedDirs(cwd), ".seed-state.json");
}

function slugify(value) {
  return String(value || "seed")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function toSqlLiteral(value) {
  if (value === null || value === undefined) {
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

function quotePgIdent(value) {
  return `"${String(value || "").replace(/"/g, '""')}"`;
}

function quoteMysqlIdent(value) {
  return `\`${String(value || "").replace(/`/g, "``")}\``;
}

function ensureAliasDir(alias, { cwd = process.cwd() } = {}) {
  const dir = path.join(ensureSeedDirs(cwd), alias);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function loadSeedState({ cwd = process.cwd() } = {}) {
  const statePath = getSeedStatePath(cwd);
  if (!fs.existsSync(statePath)) {
    return {
      version: "1.0",
      aliases: {}
    };
  }

  return JSON.parse(fs.readFileSync(statePath, "utf8"));
}

export function saveSeedState(state, { cwd = process.cwd() } = {}) {
  const statePath = getSeedStatePath(cwd);
  fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

export function listSeeds({ cwd = process.cwd(), alias } = {}) {
  const rootDir = ensureSeedDirs(cwd);
  const aliases = alias ? [alias] : fs.readdirSync(rootDir).filter((entry) => {
    const fullPath = path.join(rootDir, entry);
    return fs.statSync(fullPath).isDirectory();
  });

  const seeds = [];

  for (const currentAlias of aliases) {
    const aliasDir = path.join(rootDir, currentAlias);
    if (!fs.existsSync(aliasDir) || !fs.statSync(aliasDir).isDirectory()) {
      continue;
    }

    const entries = fs.readdirSync(aliasDir).filter((entry) => entry.endsWith(".json"));
    for (const entry of entries) {
      const filePath = path.join(aliasDir, entry);
      const seed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      seeds.push(seed);
    }
  }

  seeds.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return seeds;
}

export function buildSeedTemplate({ alias, databaseType, name }) {
  const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const id = `${timestamp}-${slugify(name)}`;
  return {
    id,
    name,
    alias,
    databaseType,
    createdAt: new Date().toISOString(),
    operations: [
      {
        type: "insert",
        target: databaseType === "mongodb" ? "sample_collection" : "sample_table",
        data: {
          id: "replace-me",
          name: "example"
        }
      }
    ]
  };
}

export function writeSeedFile(seed, { cwd = process.cwd() } = {}) {
  const aliasDir = ensureAliasDir(seed.alias, { cwd });
  const filePath = path.join(aliasDir, `${seed.id}.json`);
  fs.writeFileSync(filePath, `${JSON.stringify(seed, null, 2)}\n`, "utf8");
  return filePath;
}

async function executePostgresSeed(databaseConfig, operations) {
  const client = new Client({ connectionString: databaseConfig.connectionUrl });
  await client.connect();
  const applied = [];
  const skipped = [];

  try {
    await client.query("BEGIN");

    for (const operation of operations || []) {
      if (operation.type === "insert") {
        const data = operation.data || {};
        const columns = Object.keys(data);
        if (columns.length === 0) {
          skipped.push({ ...operation, reason: "insert operation has no data" });
          continue;
        }

        const values = columns.map((column) => data[column]);
        const placeholders = columns.map((_, idx) => `$${idx + 1}`).join(", ");
        await client.query(
          `INSERT INTO ${quotePgIdent(operation.target)} (${columns.map((column) => quotePgIdent(column)).join(", ")}) VALUES (${placeholders})`,
          values
        );
        applied.push(operation);
        continue;
      }

      if (operation.type === "upsert") {
        const data = operation.data || {};
        const key = String(operation.key || "id");
        const columns = Object.keys(data);
        if (columns.length === 0 || !columns.includes(key)) {
          skipped.push({ ...operation, reason: "upsert requires data including key" });
          continue;
        }

        const values = columns.map((column) => data[column]);
        const placeholders = columns.map((_, idx) => `$${idx + 1}`).join(", ");
        const updates = columns
          .filter((column) => column !== key)
          .map((column) => `${quotePgIdent(column)} = EXCLUDED.${quotePgIdent(column)}`)
          .join(", ");
        await client.query(
          `INSERT INTO ${quotePgIdent(operation.target)} (${columns.map((column) => quotePgIdent(column)).join(", ")}) VALUES (${placeholders}) ON CONFLICT (${quotePgIdent(key)}) DO UPDATE SET ${updates}`,
          values
        );
        applied.push(operation);
        continue;
      }

      if (operation.type === "update") {
        const where = operation.where || {};
        const data = operation.data || {};
        const setColumns = Object.keys(data);
        const whereColumns = Object.keys(where);
        if (setColumns.length === 0 || whereColumns.length === 0) {
          skipped.push({ ...operation, reason: "update requires data and where" });
          continue;
        }

        const setSql = setColumns.map((column, idx) => `${quotePgIdent(column)} = $${idx + 1}`).join(", ");
        const whereSql = whereColumns
          .map((column, idx) => `${quotePgIdent(column)} = $${setColumns.length + idx + 1}`)
          .join(" AND ");
        const values = [...setColumns.map((column) => data[column]), ...whereColumns.map((column) => where[column])];
        await client.query(
          `UPDATE ${quotePgIdent(operation.target)} SET ${setSql} WHERE ${whereSql}`,
          values
        );
        applied.push(operation);
        continue;
      }

      if (operation.type === "delete") {
        const where = operation.where || {};
        const whereColumns = Object.keys(where);
        if (whereColumns.length === 0) {
          skipped.push({ ...operation, reason: "delete requires where" });
          continue;
        }

        const whereSql = whereColumns
          .map((column, idx) => `${quotePgIdent(column)} = $${idx + 1}`)
          .join(" AND ");
        const values = whereColumns.map((column) => where[column]);
        await client.query(`DELETE FROM ${quotePgIdent(operation.target)} WHERE ${whereSql}`, values);
        applied.push(operation);
        continue;
      }

      skipped.push({ ...operation, reason: "Unsupported seed operation for PostgreSQL" });
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }

  return { applied, skipped };
}

async function executeMysqlSeed(databaseConfig, operations) {
  const connection = await mysql.createConnection({ uri: databaseConfig.connectionUrl });
  const applied = [];
  const skipped = [];

  try {
    await connection.beginTransaction();

    for (const operation of operations || []) {
      if (operation.type === "insert") {
        const data = operation.data || {};
        const columns = Object.keys(data);
        if (columns.length === 0) {
          skipped.push({ ...operation, reason: "insert operation has no data" });
          continue;
        }

        const values = columns.map((column) => data[column]);
        const placeholders = columns.map(() => "?").join(", ");
        await connection.query(
          `INSERT INTO ${quoteMysqlIdent(operation.target)} (${columns.map((column) => quoteMysqlIdent(column)).join(", ")}) VALUES (${placeholders})`,
          values
        );
        applied.push(operation);
        continue;
      }

      if (operation.type === "upsert") {
        const data = operation.data || {};
        const columns = Object.keys(data);
        if (columns.length === 0) {
          skipped.push({ ...operation, reason: "upsert requires data" });
          continue;
        }

        const values = columns.map((column) => data[column]);
        const placeholders = columns.map(() => "?").join(", ");
        const updates = columns
          .map((column) => `${quoteMysqlIdent(column)} = VALUES(${quoteMysqlIdent(column)})`)
          .join(", ");
        await connection.query(
          `INSERT INTO ${quoteMysqlIdent(operation.target)} (${columns.map((column) => quoteMysqlIdent(column)).join(", ")}) VALUES (${placeholders}) ON DUPLICATE KEY UPDATE ${updates}`,
          values
        );
        applied.push(operation);
        continue;
      }

      if (operation.type === "update") {
        const where = operation.where || {};
        const data = operation.data || {};
        const setColumns = Object.keys(data);
        const whereColumns = Object.keys(where);
        if (setColumns.length === 0 || whereColumns.length === 0) {
          skipped.push({ ...operation, reason: "update requires data and where" });
          continue;
        }

        const setSql = setColumns.map((column) => `${quoteMysqlIdent(column)} = ?`).join(", ");
        const whereSql = whereColumns.map((column) => `${quoteMysqlIdent(column)} = ?`).join(" AND ");
        const values = [...setColumns.map((column) => data[column]), ...whereColumns.map((column) => where[column])];
        await connection.query(
          `UPDATE ${quoteMysqlIdent(operation.target)} SET ${setSql} WHERE ${whereSql}`,
          values
        );
        applied.push(operation);
        continue;
      }

      if (operation.type === "delete") {
        const where = operation.where || {};
        const whereColumns = Object.keys(where);
        if (whereColumns.length === 0) {
          skipped.push({ ...operation, reason: "delete requires where" });
          continue;
        }

        const whereSql = whereColumns.map((column) => `${quoteMysqlIdent(column)} = ?`).join(" AND ");
        const values = whereColumns.map((column) => where[column]);
        await connection.query(`DELETE FROM ${quoteMysqlIdent(operation.target)} WHERE ${whereSql}`, values);
        applied.push(operation);
        continue;
      }

      skipped.push({ ...operation, reason: "Unsupported seed operation for MySQL" });
    }

    await connection.commit();
  } catch (error) {
    await connection.rollback().catch(() => undefined);
    throw error;
  } finally {
    await connection.end().catch(() => undefined);
  }

  return { applied, skipped };
}

async function executeMongoSeed(databaseConfig, operations) {
  const client = new MongoClient(databaseConfig.connectionUrl);
  await client.connect();
  const db = client.db();
  const applied = [];
  const skipped = [];

  try {
    for (const operation of operations || []) {
      const collection = db.collection(operation.target);

      if (operation.type === "insert") {
        await collection.insertOne(operation.data || {});
        applied.push(operation);
        continue;
      }

      if (operation.type === "upsert") {
        const key = String(operation.key || "_id");
        const data = operation.data || {};
        if (data[key] === undefined) {
          skipped.push({ ...operation, reason: "upsert requires key in data" });
          continue;
        }

        await collection.updateOne({ [key]: data[key] }, { $set: data }, { upsert: true });
        applied.push(operation);
        continue;
      }

      if (operation.type === "update") {
        await collection.updateMany(operation.where || {}, { $set: operation.data || {} });
        applied.push(operation);
        continue;
      }

      if (operation.type === "delete") {
        await collection.deleteMany(operation.where || {});
        applied.push(operation);
        continue;
      }

      skipped.push({ ...operation, reason: "Unsupported seed operation for MongoDB" });
    }
  } finally {
    await client.close().catch(() => undefined);
  }

  return { applied, skipped };
}

export async function executeSeedOperations(databaseConfig, operations) {
  if (!databaseConfig || !databaseConfig.type) {
    throw new DBPlugError("INVALID_DATABASE", "Database config is missing required fields.");
  }

  if (databaseConfig.type === "postgresql") {
    return executePostgresSeed(databaseConfig, operations);
  }

  if (databaseConfig.type === "mysql") {
    return executeMysqlSeed(databaseConfig, operations);
  }

  if (databaseConfig.type === "mongodb") {
    return executeMongoSeed(databaseConfig, operations);
  }

  throw new DBPlugError(
    "UNSUPPORTED_DATABASE",
    `Unsupported database type for seed execution: ${databaseConfig.type}`
  );
}

export function previewSeedOperations(operations) {
  return (operations || []).map((operation) => ({
    type: operation.type,
    target: operation.target,
    keys: Object.keys(operation.data || {})
  }));
}
