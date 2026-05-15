import fs from "node:fs";
import path from "node:path";
import {
  getDefaultEnvVarName,
  getProfileEnvVarName,
  isSupportedDatabase,
  loadConfig,
  saveConfig
} from "../core/config.js";
import { addDatabaseToConfig, ensureProjectFiles } from "../core/project-bootstrap.js";
import { ui } from "../core/ui.js";

function ensureEnvVar(filePath, varName) {
  const envLine = `${varName}=\n`;
  const current = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
  if (!current.includes(`${varName}=`)) {
    fs.writeFileSync(
      filePath,
      `${current}${current.endsWith("\n") || current.length === 0 ? "" : "\n"}${envLine}`,
      "utf8"
    );
  }
}

export async function addCommand(database, options = {}) {
  ui.section("dbplug Add Database");

  const type = String(database || "").toLowerCase();
  if (!isSupportedDatabase(type)) {
    throw new Error(`Unsupported database '${database}'. Supported: mongodb, postgresql, mysql`);
  }

  const alias = options.alias || "main";
  const current = loadConfig({ allowMissing: false });
  const envVar = getDefaultEnvVarName(type, alias);
  const localVar = getProfileEnvVarName(type, alias, "local");
  const stagingVar = getProfileEnvVarName(type, alias, "staging");
  const productionVar = getProfileEnvVarName(type, alias, "production");

  const next = addDatabaseToConfig(current, {
    alias,
    type,
    connectionUrl: `\${${envVar}}`,
    ssl: false,
    profiles: {
      local: {
        connectionUrl: `\${${localVar}}`,
        ssl: false
      },
      staging: {
        connectionUrl: `\${${stagingVar}}`,
        ssl: { rejectUnauthorized: true }
      },
      production: {
        connectionUrl: `\${${productionVar}}`,
        ssl: { rejectUnauthorized: true }
      }
    }
  });
  saveConfig(next);
  ensureProjectFiles(next, { cwd: process.cwd() });

  const envPath = path.join(process.cwd(), ".env.local");
  const envStagingPath = path.join(process.cwd(), ".env.staging.local");
  const envProductionPath = path.join(process.cwd(), ".env.production.local");
  ensureEnvVar(envPath, envVar);
  ensureEnvVar(envPath, localVar);
  ensureEnvVar(envStagingPath, stagingVar);
  ensureEnvVar(envProductionPath, productionVar);

  ui.success(`Added ${type} as '${alias}'`);
  ui.hint("Set profile URLs in .env.local, .env.staging.local, and .env.production.local");
}
