import { MongoClient } from "mongodb";
import pg from "pg";
import mysql from "mysql2/promise";
import { DBPlugError } from "./errors.js";

const { Client } = pg;

function inferMongoType(value) {
  if (value === null || value === undefined) {
    return "null";
  }

  if (Array.isArray(value)) {
    return "array";
  }

  if (value && value._bsontype) {
    return String(value._bsontype).toLowerCase();
  }

  if (value instanceof Date) {
    return "date";
  }

  return typeof value;
}

async function introspectMongo(databaseConfig) {
  const client = new MongoClient(databaseConfig.connectionUrl, {
    serverSelectionTimeoutMS: 5000
  });

  try {
    await client.connect();
    const db = client.db();
    const listed = await db.listCollections({}, { nameOnly: true }).toArray();
    const collections = [];

    for (const entry of listed) {
      const collection = db.collection(entry.name);
      const sample = await collection.findOne();
      const indexesRaw = await collection.listIndexes().toArray();

      const fieldMap = new Map();
      if (sample && typeof sample === "object") {
        for (const [name, value] of Object.entries(sample)) {
          fieldMap.set(name, {
            name,
            type: inferMongoType(value),
            nullable: value === null,
            primaryKey: name === "_id"
          });
        }
      }

      if (!fieldMap.has("_id")) {
        fieldMap.set("_id", {
          name: "_id",
          type: "objectid",
          nullable: false,
          primaryKey: true
        });
      }

      const indexes = indexesRaw.map((idx) => ({
        name: idx.name,
        fields: Object.keys(idx.key || {}),
        unique: Boolean(idx.unique)
      }));

      collections.push({
        name: entry.name,
        fields: Array.from(fieldMap.values()),
        indexes
      });
    }

    return {
      source: databaseConfig.alias,
      type: "mongodb",
      timestamp: new Date().toISOString(),
      collections
    };
  } catch (error) {
    throw new DBPlugError(
      "INTROSPECTION_FAILED",
      `MongoDB introspection failed: ${error?.message || "Unknown error"}`,
      "Check MongoDB URL and ensure the database is reachable."
    );
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function introspectPostgresql(databaseConfig) {
  const client = new Client({
    connectionString: databaseConfig.connectionUrl,
    connectionTimeoutMillis: 5000
  });

  try {
    await client.connect();
    const tablesRes = await client.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       ORDER BY table_name`
    );

    const tables = [];

    for (const tableRow of tablesRes.rows) {
      const tableName = tableRow.table_name;
      const columnsRes = await client.query(
        `SELECT column_name, data_type, is_nullable, column_default, udt_name
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1
         ORDER BY ordinal_position`,
        [tableName]
      );

      const pkRes = await client.query(
        `SELECT kcu.column_name
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name
          AND tc.table_schema = kcu.table_schema
          AND tc.table_name = kcu.table_name
         WHERE tc.constraint_type = 'PRIMARY KEY'
           AND tc.table_schema = 'public'
           AND tc.table_name = $1
         ORDER BY kcu.ordinal_position`,
        [tableName]
      );

      const idxRes = await client.query(
        `SELECT indexname, indexdef
         FROM pg_indexes
         WHERE schemaname = 'public' AND tablename = $1`,
        [tableName]
      );

      const uniqueRes = await client.query(
        `SELECT kcu.column_name
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name
          AND tc.table_schema = kcu.table_schema
         WHERE tc.constraint_type = 'UNIQUE'
           AND tc.table_schema = 'public'
           AND tc.table_name = $1`,
        [tableName]
      );

      const fkRes = await client.query(
        `SELECT tc.constraint_name,
                kcu.column_name,
                ccu.table_name AS foreign_table_name,
                ccu.column_name AS foreign_column_name,
                rc.update_rule,
                rc.delete_rule
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name
          AND tc.table_schema = kcu.table_schema
         JOIN information_schema.constraint_column_usage ccu
           ON ccu.constraint_name = tc.constraint_name
          AND ccu.table_schema = tc.table_schema
         JOIN information_schema.referential_constraints rc
           ON rc.constraint_name = tc.constraint_name
          AND rc.constraint_schema = tc.table_schema
         WHERE tc.constraint_type = 'FOREIGN KEY'
           AND tc.table_schema = 'public'
           AND tc.table_name = $1`,
        [tableName]
      );

      const enumRes = await client.query(
        `SELECT t.typname AS enum_name,
                array_agg(e.enumlabel ORDER BY e.enumsortorder) AS enum_values
         FROM pg_type t
         JOIN pg_enum e ON e.enumtypid = t.oid
         JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE n.nspname = 'public'
         GROUP BY t.typname`
      );

      const primarySet = new Set(pkRes.rows.map((r) => r.column_name));
      const uniqueSet = new Set(uniqueRes.rows.map((r) => r.column_name));
      const enumMap = new Map(enumRes.rows.map((r) => [r.enum_name, r.enum_values || []]));
      const fkByColumn = new Map(
        fkRes.rows.map((fk) => [
          fk.column_name,
          {
            name: fk.constraint_name,
            model: fk.foreign_table_name,
            field: fk.foreign_column_name,
            onDelete: fk.delete_rule,
            onUpdate: fk.update_rule
          }
        ])
      );
      const columns = columnsRes.rows.map((col) => ({
        name: col.column_name,
        type: col.data_type,
        nullable: col.is_nullable === "YES",
        primaryKey: primarySet.has(col.column_name),
        unique: uniqueSet.has(col.column_name),
        default: col.column_default,
        enumValues: enumMap.get(col.udt_name),
        references: fkByColumn.get(col.column_name)
      }));

      const indexes = idxRes.rows.map((idx) => {
        const match = idx.indexdef.match(/\(([^)]+)\)/);
        const fields = match
          ? match[1]
              .split(",")
              .map((value) => value.trim().replace(/"/g, ""))
          : [];
        return {
          name: idx.indexname,
          fields,
          unique: idx.indexdef.toUpperCase().includes("UNIQUE")
        };
      });

      tables.push({
        name: tableName,
        columns,
        primaryKeys: Array.from(primarySet),
        indexes,
        foreignKeys: fkRes.rows.map((fk) => ({
          name: fk.constraint_name,
          column: fk.column_name,
          references: {
            model: fk.foreign_table_name,
            field: fk.foreign_column_name
          },
          onDelete: fk.delete_rule,
          onUpdate: fk.update_rule
        })),
        enums: enumRes.rows.map((enumDef) => ({
          name: enumDef.enum_name,
          values: enumDef.enum_values || []
        }))
      });
    }

    return {
      source: databaseConfig.alias,
      type: "postgresql",
      timestamp: new Date().toISOString(),
      tables
    };
  } catch (error) {
    throw new DBPlugError(
      "INTROSPECTION_FAILED",
      `PostgreSQL introspection failed: ${error?.message || "Unknown error"}`,
      "Check PostgreSQL URL and ensure the database is reachable."
    );
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function introspectMysql(databaseConfig) {
  let connection;
  try {
    connection = await mysql.createConnection({
      uri: databaseConfig.connectionUrl,
      connectTimeout: 5000
    });

    const [tablesRows] = await connection.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'
       ORDER BY table_name`
    );

    const tables = [];

    for (const row of tablesRows) {
      const tableName = row.table_name;

      const [columnsRows] = await connection.query(
        `SELECT column_name, column_type, is_nullable, column_default
         FROM information_schema.columns
         WHERE table_schema = DATABASE() AND table_name = ?
         ORDER BY ordinal_position`,
        [tableName]
      );

      const [pkRows] = await connection.query(
        `SELECT column_name
         FROM information_schema.key_column_usage
         WHERE table_schema = DATABASE()
           AND table_name = ?
           AND constraint_name = 'PRIMARY'
         ORDER BY ordinal_position`,
        [tableName]
      );

      const [idxRows] = await connection.query(
        `SELECT index_name,
                GROUP_CONCAT(column_name ORDER BY seq_in_index) AS columns_csv,
                CASE WHEN non_unique = 0 THEN 1 ELSE 0 END AS is_unique
         FROM information_schema.statistics
         WHERE table_schema = DATABASE() AND table_name = ?
         GROUP BY index_name, non_unique
         ORDER BY index_name`,
        [tableName]
      );

      const [fkRows] = await connection.query(
        `SELECT constraint_name,
                column_name,
                referenced_table_name,
                referenced_column_name
         FROM information_schema.key_column_usage
         WHERE table_schema = DATABASE()
           AND table_name = ?
           AND referenced_table_name IS NOT NULL`,
        [tableName]
      );

      const [enumRows] = await connection.query(
        `SELECT column_name, column_type
         FROM information_schema.columns
         WHERE table_schema = DATABASE()
           AND table_name = ?
           AND data_type = 'enum'`,
        [tableName]
      );

      const primarySet = new Set(pkRows.map((value) => value.column_name));
      const uniqueByColumn = new Set(
        idxRows
          .filter((idx) => Boolean(idx.is_unique))
          .flatMap((idx) => String(idx.columns_csv || "").split(","))
          .map((value) => value.trim())
          .filter(Boolean)
      );
      const fkByColumn = new Map(
        fkRows.map((fk) => [
          fk.column_name,
          {
            name: fk.constraint_name,
            model: fk.referenced_table_name,
            field: fk.referenced_column_name
          }
        ])
      );
      const enumByColumn = new Map(
        enumRows.map((row) => {
          const values = String(row.column_type || "")
            .replace(/^enum\(/i, "")
            .replace(/\)$/i, "")
            .split(",")
            .map((value) => value.trim().replace(/^'+|'+$/g, ""))
            .filter(Boolean);
          return [row.column_name, values];
        })
      );
      const columns = columnsRows.map((col) => ({
        name: col.column_name,
        type: col.column_type,
        nullable: col.is_nullable === "YES",
        primaryKey: primarySet.has(col.column_name),
        unique: uniqueByColumn.has(col.column_name),
        default: col.column_default,
        enumValues: enumByColumn.get(col.column_name),
        references: fkByColumn.get(col.column_name)
      }));

      const indexes = idxRows.map((idx) => ({
        name: idx.index_name,
        fields: String(idx.columns_csv || "")
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean),
        unique: Boolean(idx.is_unique)
      }));

      tables.push({
        name: tableName,
        columns,
        primaryKeys: Array.from(primarySet),
        indexes,
        foreignKeys: fkRows.map((fk) => ({
          name: fk.constraint_name,
          column: fk.column_name,
          references: {
            model: fk.referenced_table_name,
            field: fk.referenced_column_name
          }
        })),
        enums: enumRows.map((row) => ({
          name: `${tableName}_${row.column_name}_enum`,
          values: String(row.column_type || "")
            .replace(/^enum\(/i, "")
            .replace(/\)$/i, "")
            .split(",")
            .map((value) => value.trim().replace(/^'+|'+$/g, ""))
            .filter(Boolean)
        }))
      });
    }

    return {
      source: databaseConfig.alias,
      type: "mysql",
      timestamp: new Date().toISOString(),
      tables
    };
  } catch (error) {
    throw new DBPlugError(
      "INTROSPECTION_FAILED",
      `MySQL introspection failed: ${error?.message || "Unknown error"}`,
      "Check MySQL URL and ensure the database is reachable."
    );
  } finally {
    if (connection) {
      await connection.end().catch(() => undefined);
    }
  }
}

export async function introspectDatabase(databaseConfig) {
  if (!databaseConfig || !databaseConfig.type) {
    throw new DBPlugError("INVALID_DATABASE", "Database config is missing required fields.");
  }

  if (databaseConfig.type === "mongodb") {
    return introspectMongo(databaseConfig);
  }

  if (databaseConfig.type === "postgresql") {
    return introspectPostgresql(databaseConfig);
  }

  if (databaseConfig.type === "mysql") {
    return introspectMysql(databaseConfig);
  }

  throw new DBPlugError(
    "UNSUPPORTED_DATABASE",
    `Unsupported database type for introspection: ${databaseConfig.type}`
  );
}
