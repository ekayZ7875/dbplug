import fs from "node:fs";
import path from "node:path";
import { DBPlugError } from "./errors.js";

export function addDatabaseToConfig(config, database) {
  const exists = config.databases.some((db) => db.alias === database.alias);
  if (exists) {
    throw new DBPlugError(
      "ALIAS_EXISTS",
      `Database alias '${database.alias}' already exists.`,
      "Use a unique alias with --alias."
    );
  }

  const schemaPath = `./db/schemas/${database.alias}.schema.${config.javascript ? "js" : "ts"}`;
  return {
    ...config,
    databases: [
      ...config.databases,
      {
        alias: database.alias,
        type: database.type,
        connectionUrl: database.connectionUrl,
        ssl: database.ssl,
        profiles: database.profiles,
        autoConnect: true,
        schema: schemaPath
      }
    ]
  };
}

export function ensureProjectFiles(config, { cwd = process.cwd() } = {}) {
  const outputDir = path.join(cwd, "db");
  const schemaDir = path.join(outputDir, "schemas");
  fs.mkdirSync(schemaDir, { recursive: true });

  for (const database of config.databases) {
    const absoluteSchemaPath = path.join(cwd, database.schema.replace("./", ""));
    if (!fs.existsSync(absoluteSchemaPath)) {
      const content = config.javascript
        ? "export default {\n  models: {}\n};\n"
        : "const schema = {\n  models: {}\n};\n\nexport default schema;\n";
      fs.writeFileSync(absoluteSchemaPath, content, "utf8");
    }
  }

  const indexPath = path.join(outputDir, `index.${config.javascript ? "js" : "ts"}`);
  if (!fs.existsSync(indexPath)) {
    const content = config.javascript
      ? "import { loadConfig, createConnectionManager } from \"dbplug\";\n\nconst config = loadConfig();\nexport const db = createConnectionManager(config);\n"
      : "import { loadConfig, createConnectionManager } from \"dbplug\";\n\nconst config = loadConfig();\nexport const db = createConnectionManager(config);\n";
    fs.writeFileSync(indexPath, content, "utf8");
  }
}
