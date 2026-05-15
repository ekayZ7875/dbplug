import { loadConfig } from "../core/config.js";
import { runDoctor } from "../core/doctor.js";
import { ui } from "../core/ui.js";

export async function doctorCommand(options = {}) {
  ui.section("dbplug Doctor");

  const config = loadConfig({ allowMissing: false, env: options.env });
  const result = await runDoctor(config);

  ui.info(`Environment: ${result.env}`);

  for (const check of result.checks) {
    if (check.ok) {
      ui.success(`${check.alias} (${check.type})`);
    } else {
      ui.error(`${check.alias} (${check.type})`);
    }
    for (const issue of check.issues) {
      ui.bullet(`issue: ${issue}`);
    }
    for (const suggestion of check.suggestions) {
      ui.bullet(`fix: ${suggestion}`);
    }
  }

  if (!result.ok) {
    ui.warn("Doctor found issues. Apply suggested fixes and rerun.");
    process.exitCode = 1;
    return;
  }

  ui.success("Doctor check passed. No issues found.");
}
