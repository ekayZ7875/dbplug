import { createAdapter } from "../adapters/index.js";
import { wrapError } from "./errors.js";

export function createConnectionManager(config) {
  return {
    async testConnections() {
      let failed = 0;
      let skipped = 0;
      const details = [];

      for (const db of config.databases) {
        const url = String(db.connectionUrl || "");
        if (url.startsWith("${") && url.endsWith("}")) {
          skipped += 1;
          process.stdout.write(`skip ${db.alias} (${db.type}) unresolved env value ${url}\n`);
          continue;
        }

        const adapter = createAdapter(db.type);
        try {
          const ok = await adapter.testConnection(db);
          if (!ok) {
            failed += 1;
            const detail = {
              alias: db.alias,
              type: db.type,
              code: "CONNECTION_FAILED",
              message: "Connection check returned false."
            };
            details.push(detail);
            process.stdout.write(`x ${db.alias} (${db.type}) failed\n`);
            continue;
          }

          process.stdout.write(`ok ${db.alias} (${db.type})\n`);
        } catch (error) {
          failed += 1;
          const mapped = wrapError(error, "CONNECTION_FAILED");
          details.push({
            alias: db.alias,
            type: db.type,
            code: mapped.code,
            message: mapped.message,
            suggestion: mapped.suggestion
          });
          process.stdout.write(`x ${db.alias} (${db.type}) failed\n`);
        }
      }

      return {
        total: config.databases.length,
        failed,
        skipped,
        details
      };
    }
  };
}
