import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../core/config.js";

function getTemplate(databaseType, isJs) {
  const ext = isJs ? "js" : "ts";

  if (databaseType === "mongodb") {
    return {
      ext,
      content: "export default {\n  users: {\n    email: { type: \"string\", required: true, unique: true }\n  }\n};\n"
    };
  }

  return {
    ext,
    content: "export default {\n  users: {\n    id: { type: \"uuid\", primaryKey: true },\n    email: { type: \"string\", required: true, unique: true }\n  }\n};\n"
  };
}

export async function generateSchemaCommand(options = {}) {
  const config = loadConfig({ allowMissing: false });
  const targets = options.db
    ? config.databases.filter((db) => db.alias === options.db)
    : config.databases;

  if (targets.length === 0) {
    throw new Error("No matching databases found for schema generation.");
  }

  for (const db of targets) {
    const absoluteSchemaPath = path.join(process.cwd(), db.schema.replace("./", ""));
    if (!fs.existsSync(absoluteSchemaPath)) {
      const template = getTemplate(db.type, config.javascript);
      fs.mkdirSync(path.dirname(absoluteSchemaPath), { recursive: true });
      fs.writeFileSync(absoluteSchemaPath, template.content, "utf8");
    }
  }

  process.stdout.write(`Schema generation complete for ${targets.length} database(s).\n`);
}
