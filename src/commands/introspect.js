import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../core/config.js";
import { introspectDatabase } from "../core/introspection.js";
import { loadSchemaDefinition } from "../core/schema-loader.js";
import { buildSchemaDiff } from "../core/schema-diff.js";
import { ui } from "../core/ui.js";

function renderMarkdown(report) {
  const lines = [];
  lines.push(`# dbplug Introspection Report: ${report.source}`);
  lines.push("");
  lines.push(`- Type: ${report.type}`);
  lines.push(`- Timestamp: ${report.timestamp || new Date().toISOString()}`);

  if (report.type === "mongodb") {
    const collections = report.collections || [];
    lines.push(`- Collections: ${collections.length}`);
    lines.push("");
    lines.push("## Collections Summary");
    lines.push("");
    lines.push("| Collection | Fields | Indexes |");
    lines.push("|---|---:|---:|");
    for (const collection of collections) {
      lines.push(
        `| ${collection.name} | ${(collection.fields || []).length} | ${(collection.indexes || []).length} |`
      );
    }

    for (const collection of collections) {
      lines.push("");
      lines.push(`### ${collection.name}`);
      lines.push("");
      lines.push("| Field | Type | Nullable | Primary Key |");
      lines.push("|---|---|---|---|");
      for (const field of collection.fields || []) {
        lines.push(
          `| ${field.name} | ${field.type} | ${field.nullable ? "yes" : "no"} | ${field.primaryKey ? "yes" : "no"} |`
        );
      }

      if ((collection.indexes || []).length > 0) {
        lines.push("");
        lines.push("Indexes:");
        lines.push("");
        lines.push("| Name | Fields | Unique |");
        lines.push("|---|---|---|");
        for (const index of collection.indexes) {
          lines.push(
            `| ${index.name} | ${(index.fields || []).join(", ")} | ${index.unique ? "yes" : "no"} |`
          );
        }
      }
    }

    return `${lines.join("\n")}\n`;
  }

  const tables = report.tables || [];
  lines.push(`- Tables: ${tables.length}`);
  lines.push("");
  lines.push("## Tables Summary");
  lines.push("");
  lines.push("| Table | Columns | Primary Keys | Indexes |");
  lines.push("|---|---:|---:|---:|");
  for (const table of tables) {
    lines.push(
      `| ${table.name} | ${(table.columns || []).length} | ${(table.primaryKeys || []).length} | ${(table.indexes || []).length} |`
    );
  }

  for (const table of tables) {
    lines.push("");
    lines.push(`### ${table.name}`);
    lines.push("");
    lines.push("| Column | Type | Nullable | Primary Key |");
    lines.push("|---|---|---|---|");
    for (const column of table.columns || []) {
      lines.push(
        `| ${column.name} | ${column.type} | ${column.nullable ? "yes" : "no"} | ${column.primaryKey ? "yes" : "no"} |`
      );
    }

    if ((table.indexes || []).length > 0) {
      lines.push("");
      lines.push("Indexes:");
      lines.push("");
      lines.push("| Name | Fields | Unique |");
      lines.push("|---|---|---|");
      for (const index of table.indexes) {
        lines.push(
          `| ${index.name} | ${(index.fields || []).join(", ")} | ${index.unique ? "yes" : "no"} |`
        );
      }
    }
  }

  return `${lines.join("\n")}\n`;
}

function parseFormat(mode) {
  const format = String(mode || "json").toLowerCase();
  if (!["json", "markdown", "both"].includes(format)) {
    throw new Error("Invalid --format value. Use json, markdown, or both.");
  }
  return format;
}

export async function introspectCommand(options = {}) {
  ui.section("Database Introspection");

  const config = loadConfig({ allowMissing: false, env: options.env });
  const format = parseFormat(options.format);
  const targets = options.db
    ? config.databases.filter((db) => db.alias === options.db)
    : config.databases;

  if (targets.length === 0) {
    throw new Error("No matching databases found for introspection.");
  }

  const outDir = path.join(process.cwd(), "db", "introspection");
  const docsDir = path.join(process.cwd(), "docs", "db-introspection");
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(docsDir, { recursive: true });

  for (const db of targets) {
    ui.step(`Reading metadata for ${db.alias} (${db.type})`);

    if (String(db.connectionUrl || "").startsWith("${")) {
      throw new Error(
        `Connection URL for '${db.alias}' is unresolved. Set your environment variable before introspection.`
      );
    }

    const report = await introspectDatabase(db);
    if (format === "json" || format === "both") {
      const outPath = path.join(outDir, `${db.alias}.introspection.json`);
      fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    }

    if (format === "markdown" || format === "both") {
      const markdown = renderMarkdown(report);
      const outPath = path.join(docsDir, `${db.alias}.introspection.md`);
      fs.writeFileSync(outPath, markdown, "utf8");
    }

    if (options.diff) {
      const schema = await loadSchemaDefinition(db);
      const diff = buildSchemaDiff({ schema, liveReport: report });
      const diffPath = path.join(outDir, `${db.alias}.diff.json`);
      fs.writeFileSync(diffPath, `${JSON.stringify(diff, null, 2)}\n`, "utf8");
    }
  }

  ui.success(
    `Introspection complete for ${targets.length} database(s) in '${config.activeEnvironment}' (format: ${format}).`
  );
  if (options.diff) {
    ui.info("Diff files generated under db/introspection.");
  }
}
