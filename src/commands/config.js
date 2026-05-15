import { loadConfig } from "../core/config.js";

export async function configCommand(options) {
  const config = loadConfig({ allowMissing: false, env: options.env });

  if (options.show || !options.show) {
    process.stdout.write(`${JSON.stringify(config, null, 2)}\n`);
  }
}
