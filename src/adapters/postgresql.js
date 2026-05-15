import pg from "pg";
import { DBPlugError } from "../core/errors.js";

const { Client } = pg;

function quotePgIdent(value) {
  return `"${String(value || "").replace(/"/g, '""')}"`;
}

function quotePgTable(value) {
  return String(value || "")
    .split(".")
    .map((part) => quotePgIdent(part))
    .join(".");
}

async function getPrimaryKey(client, table) {
  const q = `SELECT a.attname as col
    FROM pg_index i
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
    WHERE i.indrelid = $1::regclass AND i.indisprimary
    ORDER BY a.attnum ASC`;
  try {
    const res = await client.query(q, [table]);
    if (res.rows.length === 1) return res.rows[0].col;
    if (res.rows.length > 1) return res.rows.map(r => r.col); // composite PK
    return null;
  } catch (err) {
    throw err;
  }
}

async function getTableSchema(client, table) {
  // Parse schema.table
  const [schema, tableName] = table.includes('.') ? table.split('.') : ['public', table];
  
  // Get columns and types
  const colsQuery = `
    SELECT column_name, data_type, is_nullable
    FROM information_schema.columns
    WHERE table_schema = $1 AND table_name = $2
    ORDER BY ordinal_position
  `;
  const colsRes = await client.query(colsQuery, [schema, tableName]);
  
  // Get primary key
  const pkQuery = `
    SELECT a.attname
    FROM pg_index i
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
    WHERE i.indrelid = $1::regclass AND i.indisprimary
    ORDER BY a.attnum ASC
  `;
  const pkRes = await client.query(pkQuery, [table]);
  const pkCols = pkRes.rows.map(r => r.attname);
  
  return { schema, tableName, columns: colsRes.rows, primaryKey: pkCols };
}

function buildInsertQuery(table, cols, rowCount, pk, conflictStrategy) {
  const tableSql = quotePgTable(table);
  const colSql = cols.map((col) => quotePgIdent(col)).join(", ");
  const groups = [];
  let i = 1;
  for (let row = 0; row < rowCount; row++) {
    const placeholders = [];
    for (let col = 0; col < cols.length; col++) {
      placeholders.push(`$${i++}`);
    }
    groups.push(`(${placeholders.join(", ")})`);
  }

  let sql = `INSERT INTO ${tableSql} (${colSql}) VALUES ${groups.join(", ")}`;
  if (pk && conflictStrategy === "skip") {
    sql += ` ON CONFLICT (${quotePgIdent(pk)}) DO NOTHING`;
  } else if (pk && conflictStrategy === "replace") {
    const updates = cols
      .filter((col) => col !== pk)
      .map((col) => `${quotePgIdent(col)} = EXCLUDED.${quotePgIdent(col)}`)
      .join(", ");
    if (updates) {
      sql += ` ON CONFLICT (${quotePgIdent(pk)}) DO UPDATE SET ${updates}`;
    } else {
      sql += ` ON CONFLICT (${quotePgIdent(pk)}) DO NOTHING`;
    }
  }

  return sql;
}

function isPostgresUrl(url) {
  return url.startsWith("postgres://") || url.startsWith("postgresql://");
}

function mapPostgresError(error) {
  const message = String(error?.message || "PostgreSQL connection failed");
  const lower = message.toLowerCase();

  if (lower.includes("password authentication failed") || lower.includes("auth")) {
    return new DBPlugError(
      "AUTH_FAILED",
      `PostgreSQL authentication failed: ${message}`,
      "Verify username/password and database grants in your PostgreSQL URL."
    );
  }

  if (lower.includes("enotfound") || lower.includes("econnrefused") || lower.includes("timeout")) {
    return new DBPlugError(
      "NETWORK_UNREACHABLE",
      `PostgreSQL network error: ${message}`,
      "Check host/port and that PostgreSQL is running and reachable."
    );
  }

  return new DBPlugError(
    "CONNECTION_FAILED",
    `PostgreSQL connection failed: ${message}`,
    "Check PostgreSQL URL format and connectivity."
  );
}

export const postgresqlAdapter = {
  name: "postgresql",
  driverPackage: "pg",
  validateConnectionUrl(url) {
    return isPostgresUrl(String(url || ""));
  },
  async testConnection(databaseConfig) {
    const url = String(databaseConfig.connectionUrl || "");
    if (!isPostgresUrl(url)) {
      throw new DBPlugError(
        "INVALID_URL",
        `Invalid PostgreSQL URL: ${url}`,
        "PostgreSQL URL must start with postgres:// or postgresql://"
      );
    }

    const client = new Client({
      connectionString: url,
      connectionTimeoutMillis: 4000
    });

    try {
      await client.connect();
      await client.query("SELECT 1");
      return true;
    } catch (error) {
      throw mapPostgresError(error);
    } finally {
      await client.end().catch(() => undefined);
    }
  },

  async getPrimaryKeyForTable(databaseConfig, table) {
    const client = new Client({ connectionString: databaseConfig.connectionUrl });
    await client.connect();
    try {
      const pk = await getPrimaryKey(client, table);
      return pk;
    } finally {
      await client.end().catch(() => undefined);
    }
  },

  async createTableFromSource(targetConfig, sourceConfig, table) {
    const sourceClient = new Client({ connectionString: sourceConfig.connectionUrl });
    const targetClient = new Client({ connectionString: targetConfig.connectionUrl });
    
    await sourceClient.connect();
    await targetClient.connect();
    
    try {
      const schema = await getTableSchema(sourceClient, table);
      
      // Build CREATE TABLE statement
      const colDefs = schema.columns.map(col => {
        const notNull = col.is_nullable === 'NO' ? ' NOT NULL' : '';
        return `${quotePgIdent(col.column_name)} ${col.data_type}${notNull}`;
      }).join(',\n  ');
      
      let pkConstraint = '';
      if (schema.primaryKey.length > 0) {
        const pkCols = schema.primaryKey.map(quotePgIdent).join(', ');
        pkConstraint = `,\n  PRIMARY KEY (${pkCols})`;
      }
      
      const tableSql = quotePgTable(table);
      const createSql = `CREATE TABLE IF NOT EXISTS ${tableSql} (\n  ${colDefs}${pkConstraint}\n)`;
      
      await targetClient.query(createSql);
    } finally {
      await sourceClient.end().catch(() => undefined);
      await targetClient.end().catch(() => undefined);
    }
  },

  async createReader(databaseConfig, options = {}) {
    const entity = String(options.entity || "");
    const batchSize = Number(options.batchSize || 500);
    const filterWhere = String(options.filterWhere || "");
    const client = new Client({ connectionString: databaseConfig.connectionUrl });
    await client.connect();

    const pk = await getPrimaryKey(client, entity);
    if (!pk) {
      await client.end().catch(() => undefined);
      throw new DBPlugError(
        "UNSUPPORTED_PRIMARY_KEY",
        `Table '${entity}' must have a single-column primary key for batched migration.`
      );
    }

    let lastToken = options.resumeToken ?? null;

    return {
      async readBatch() {
        const tableSql = quotePgTable(entity);
        let rows;
        const whereClause = filterWhere ? ` WHERE ${filterWhere}` : "";
        if (lastToken === null || lastToken === undefined) {
          const sqlQuery = `SELECT * FROM ${tableSql}${whereClause} ORDER BY ${quotePgIdent(pk)} ASC LIMIT $1`;
          rows = (
            await client.query(sqlQuery, [batchSize])
          ).rows;
        } else {
          const sqlQuery = `SELECT * FROM ${tableSql}${whereClause} AND ${quotePgIdent(pk)} > $1 ORDER BY ${quotePgIdent(pk)} ASC LIMIT $2`;
          rows = (
            await client.query(sqlQuery, [lastToken, batchSize])
          ).rows;
        }

        if (rows.length > 0) {
          lastToken = rows[rows.length - 1][pk];
        }

        return {
          rows,
          nextToken: lastToken,
          done: rows.length < batchSize
        };
      },

      async close() {
        await client.end().catch(() => undefined);
      }
    };
  },

  async createWriter(databaseConfig, options = {}) {
    const entity = String(options.entity || "");
    const preserveIds = options.preserveIds !== false;
    const defaultConflict = String(options.conflictStrategy || "skip");
    const client = new Client({ connectionString: databaseConfig.connectionUrl });
    await client.connect();

    // For migrations, accept PK as an option to avoid querying target table
    let pk = String(options.primaryKey || "");
    if (!pk) {
      try {
        const pkResult = await getPrimaryKey(client, entity);
        pk = pkResult || "";
      } catch (err) {
        pk = "";
      }
    }

    return {
      async writeBatch(rows, writeOptions = {}) {
        if (!Array.isArray(rows) || rows.length === 0) {
          return { written: 0, skipped: 0 };
        }

        const conflictStrategy = String(writeOptions.conflictStrategy || defaultConflict);
        const allCols = Object.keys(rows[0]);
        const cols = preserveIds || !pk ? allCols : allCols.filter((col) => col !== pk);
        if (cols.length === 0) {
          return { written: 0, skipped: rows.length };
        }

        const values = [];
        for (const row of rows) {
          for (const col of cols) {
            values.push(row[col]);
          }
        }

        const sql = buildInsertQuery(entity, cols, rows.length, preserveIds ? pk : null, conflictStrategy);
        const res = await client.query(sql, values);
        const written = Number(res.rowCount || 0);
        const skipped = conflictStrategy === "skip" ? Math.max(0, rows.length - written) : 0;

        return { written, skipped };
      },

      async close() {
        await client.end().catch(() => undefined);
      }
    };
  },

  async getRowCount(databaseConfig, table, whereClause = "") {
    const client = new Client({ connectionString: databaseConfig.connectionUrl });
    await client.connect();
    try {
      const tableSql = quotePgTable(table);
      const where = whereClause ? ` WHERE ${whereClause}` : "";
      const res = await client.query(`SELECT COUNT(*) as count FROM ${tableSql}${where}`);
      return Number(res.rows[0]?.count || 0);
    } finally {
      await client.end().catch(() => undefined);
    }
  },
};
