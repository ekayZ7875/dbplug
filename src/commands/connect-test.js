import { createConnectionManager } from "../core/connection-manager.js";
import { loadConfig } from "../core/config.js";
import { ui } from "../core/ui.js";

export async function connectTestCommand(options = {}) {
  ui.section("Connection Test");

  const config = loadConfig({ allowMissing: false, env: options.env });
  const manager = createConnectionManager(config);
  const result = await manager.testConnections();

  if (result.failed > 0) {
    for (const detail of result.details) {
      ui.error(`${detail.alias} (${detail.type}) [${detail.code}]: ${detail.message}`);
      if (detail.suggestion) {
        ui.hint(detail.suggestion);
      }
    }

    ui.warn(`Tested ${result.total} connection(s): ${result.failed} failed, ${result.skipped} skipped.`);
    process.exitCode = 1;
    return;
  }

  ui.success(
    `Connection checks complete: ${result.total - result.skipped} passed, ${result.skipped} skipped.`
  );
}
