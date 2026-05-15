import mysql from "mysql2/promise";
import { DBPlugError } from "../core/errors.js";

function isMySqlUrl(url) {
  return url.startsWith("mysql://");
}

function quoteMysqlIdent(value) {
  return `\`${String(value || "").replace(/`/g, "``")}\``;
}

function parseMysqlTable(entity) {
  const parts = String(entity || "").split(".");
  if (parts.length === 2) {
    return { schema: parts[0], table: parts[1] };
  }
  return { schema: null, table: parts[0] };
}

async function getPrimaryKey(connection, entity) {
  const parsed = parseMysqlTable(entity);
  const query = parsed.schema
    ? `SELECT COLUMN_NAME AS col
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_KEY = 'PRI'
       ORDER BY ORDINAL_POSITION`
    : `SELECT COLUMN_NAME AS col
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_KEY = 'PRI'
       ORDER BY ORDINAL_POSITION`;

  const params = parsed.schema ? [parsed.schema, parsed.table] : [parsed.table];
  const [rows] = await connection.query(query, params);
  if (rows.length === 1) return rows[0].col;
  if (rows.length > 1) return rows.map(r => r.col); // composite PK
  return null;
}

async function getTableSchema(connection, entity) {
  const parsed = parseMysqlTable(entity);
  const schema = parsed.schema || (await connection.query("SELECT DATABASE() as db"))[0][0].db;
  
  // Get columns and types
  const colsQuery = `
    SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
    ORDER BY ORDINAL_POSITION
  `;
  const [colsRes] = await connection.query(colsQuery, [schema, parsed.table]);
  
  // Get primary key
  const pkQuery = `
    SELECT COLUMN_NAME
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_KEY = 'PRI'
    ORDER BY ORDINAL_POSITION
  `;
  const [pkRes] = await connection.query(pkQuery, [schema, parsed.table]);
  const pkCols = pkRes.map(r => r.COLUMN_NAME);
  
  return { schema, tableName: parsed.table, columns: colsRes, primaryKey: pkCols };
}

function buildInsertQuery(entity, cols, rowCount, conflictStrategy) {
  const parsed = parseMysqlTable(entity);
  const tableSql = parsed.schema
    ? `${quoteMysqlIdent(parsed.schema)}.${quoteMysqlIdent(parsed.table)}`
    : quoteMysqlIdent(parsed.table);
  const colSql = cols.map((col) => quoteMysqlIdent(col)).join(", ");
  const valuesSql = [];
  for (let i = 0; i < rowCount; i++) {
    valuesSql.push(`(${cols.map(() => "?").join(", ")})`);
  }

  if (conflictStrategy === "skip") {
    return `INSERT IGNORE INTO ${tableSql} (${colSql}) VALUES ${valuesSql.join(", ")}`;
  }

  if (conflictStrategy === "replace") {
    const updates = cols
      .map((col) => `${quoteMysqlIdent(col)} = VALUES(${quoteMysqlIdent(col)})`)
      .join(", ");
    return `INSERT INTO ${tableSql} (${colSql}) VALUES ${valuesSql.join(", ")} ON DUPLICATE KEY UPDATE ${updates}`;
  }

  return `INSERT INTO ${tableSql} (${colSql}) VALUES ${valuesSql.join(", ")}`;
}

function mapMySqlError(error) {
  const message = String(error?.message || "MySQL connection failed");
  const lower = message.toLowerCase();

  if (lower.includes("access denied") || lower.includes("authentication")) {
    return new DBPlugError(
      "AUTH_FAILED",
      `MySQL authentication failed: ${message}`,
      "Verify username/password and permissions in your MySQL URL."
    );
  }

  if (lower.includes("enotfound") || lower.includes("econnrefused") || lower.includes("timeout")) {
    return new DBPlugError(
      "NETWORK_UNREACHABLE",
      `MySQL network error: ${message}`,
      "Check host/port and that MySQL is running and reachable."
    );
  }

  return new DBPlugError(
    "CONNECTION_FAILED",
    `MySQL connection failed: ${message}`,
    "Check MySQL URL format and connectivity."
  );
}

export const mysqlAdapter = {
  name: "mysql",
  driverPackage: "mysql2",
  validateConnectionUrl(url) {
    return isMySqlUrl(String(url || ""));
  },
  async testConnection(databaseConfig) {
    const url = String(databaseConfig.connectionUrl || "");
    if (!isMySqlUrl(url)) {
      throw new DBPlugError(
        "INVALID_URL",
        `Invalid MySQL URL: ${url}`,
        "MySQL URL must start with mysql://"
      );
    }

    let connection;
    try {
      connection = await mysql.createConnection({
        uri: url,
        connectTimeout: 4000
      });
      await connection.query("SELECT 1");
      return true;
    } catch (error) {
      throw mapMySqlError(error);
    } finally {
      if (connection) {
        await connection.end().catch(() => undefined);
      }
    }
  },

  async createReader(databaseConfig, options = {}) {
    const entity = String(options.entity || "");
    const batchSize = Number(options.batchSize || 500);
    const parsed = parseMysqlTable(entity);
    const tableSql = parsed.schema
      ? `${quoteMysqlIdent(parsed.schema)}.${quoteMysqlIdent(parsed.table)}`
      : quoteMysqlIdent(parsed.table);
    const connection = await mysql.createConnection({ uri: databaseConfig.connectionUrl });
    const pk = await getPrimaryKey(connection, entity);
    if (!pk) {
      await connection.end().catch(() => undefined);
      throw new DBPlugError(
        "UNSUPPORTED_PRIMARY_KEY",
        `Table '${entity}' must have a single-column primary key for batched migration.`
      );
    }

    let lastToken = options.resumeToken ?? null;

    return {
      async readBatch() {
        let rows;
        if (lastToken === null || lastToken === undefined) {
          [rows] = await connection.query(
            `SELECT * FROM ${tableSql} ORDER BY ${quoteMysqlIdent(pk)} ASC LIMIT ?`,
            [batchSize]
          );
        } else {
          [rows] = await connection.query(
            `SELECT * FROM ${tableSql} WHERE ${quoteMysqlIdent(pk)} > ? ORDER BY ${quoteMysqlIdent(pk)} ASC LIMIT ?`,
            [lastToken, batchSize]
          );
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
        await connection.end().catch(() => undefined);
      }
    };
  },

  async createWriter(databaseConfig, options = {}) {
    const entity = String(options.entity || "");
    const preserveIds = options.preserveIds !== false;
    const defaultConflict = String(options.conflictStrategy || "skip");
    const connection = await mysql.createConnection({ uri: databaseConfig.connectionUrl });
    const pk = await getPrimaryKey(connection, entity);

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

        const sql = buildInsertQuery(entity, cols, rows.length, conflictStrategy);
        const [result] = await connection.query(sql, values);
        const written = Number(result?.affectedRows || 0);
        const skipped = conflictStrategy === "skip" ? Math.max(0, rows.length - written) : 0;
        return { written, skipped };
      },

      async close() {
        await connection.end().catch(() => undefined);
      }
    };
  },

  async getRowCount(databaseConfig, table, whereClause = "") {
    const connection = await mysql.createConnection({ uri: databaseConfig.connectionUrl });
    try {
      const parsed = parseMysqlTable(table);
      const tableSql = parsed.schema
        ? `${quoteMysqlIdent(parsed.schema)}.${quoteMysqlIdent(parsed.table)}`
        : quoteMysqlIdent(parsed.table);
      const where = whereClause ? ` WHERE ${whereClause}` : "";
      const [result] = await connection.query(`SELECT COUNT(*) as count FROM ${tableSql}${where}`);
      return Number(result[0]?.count || 0);
    } finally {
      await connection.end().catch(() => undefined);
    }
  },

  async getPrimaryKeyForTable(databaseConfig, table) {
    const connection = await mysql.createConnection({ uri: databaseConfig.connectionUrl });
    try {
      const pk = await getPrimaryKey(connection, table);
      return pk;
    } finally {
      await connection.end().catch(() => undefined);
    }
  },

  async createTableFromSource(targetConfig, sourceConfig, table) {
    const sourceConn = await mysql.createConnection({ uri: sourceConfig.connectionUrl });
    const targetConn = await mysql.createConnection({ uri: targetConfig.connectionUrl });
    
    try {
      await sourceConn.connect();
      await targetConn.connect();
      
      const schema = await getTableSchema(sourceConn, table);
      
      // Build CREATE TABLE statement
      const colDefs = schema.columns.map(col => {
        const notNull = col.IS_NULLABLE === 'NO' ? ' NOT NULL' : '';
        return `${quoteMysqlIdent(col.COLUMN_NAME)} ${col.COLUMN_TYPE}${notNull}`;
      }).join(',\n  ');
      
      let pkConstraint = '';
      if (schema.primaryKey.length > 0) {
        const pkCols = schema.primaryKey.map(quoteMysqlIdent).join(', ');
        pkConstraint = `,\n  PRIMARY KEY (${pkCols})`;
      }
      
      const targetParsed = parseMysqlTable(table);
      const targetDb = targetParsed.schema || 'default';
      const targetTable = quoteMysqlIdent(targetParsed.table);
      const createSql = `CREATE TABLE IF NOT EXISTS ${targetTable} (\n  ${colDefs}${pkConstraint}\n)`;
      
      await targetConn.query(createSql);
    } finally {
      await sourceConn.end().catch(() => undefined);
      await targetConn.end().catch(() => undefined);
    }
  }
};
