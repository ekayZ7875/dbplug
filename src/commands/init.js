import fs from "node:fs";
import path from "node:path";
import prompts from "prompts";
import {
  defaultConfig,
  getDefaultEnvVarName,
  getProfileEnvVarName,
  isSupportedDatabase,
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

export async function initCommand(options = {}) {
  ui.section("dbplug Init");

  const forceJs = Boolean(options.js);
  const forceTs = Boolean(options.ts);
  const alias = options.alias || "main";

  let language = "js";
  if (!forceJs && !forceTs) {
    const answer = await prompts({
      type: "select",
      name: "language",
      message: "Choose project runtime mode",
      choices: [
        { title: "JavaScript (default)", value: "js" },
        { title: "TypeScript", value: "ts" }
      ],
      initial: 0
    });
    language = answer.language || "js";
  } else {
    language = forceTs ? "ts" : "js";
  }

  let database = options.db ? String(options.db).toLowerCase() : "";
  if (!database) {
    const dbAnswer = await prompts({
      type: "select",
      name: "db",
      message: "Pick your first database",
      choices: [
        { title: "MongoDB", value: "mongodb" },
        { title: "PostgreSQL", value: "postgresql" },
        { title: "MySQL", value: "mysql" }
      ],
      initial: 0
    });
    database = dbAnswer.db || "mongodb";
  }

  if (!isSupportedDatabase(database)) {
    throw new Error(`Unsupported database: ${database}`);
  }

  ui.step(`Configuring project for ${database} (${alias})`);

  const base = defaultConfig();
  base.javascript = language === "js";
  const envVar = getDefaultEnvVarName(database, alias);
  const localVar = getProfileEnvVarName(database, alias, "local");
  const stagingVar = getProfileEnvVarName(database, alias, "staging");
  const productionVar = getProfileEnvVarName(database, alias, "production");

  const next = addDatabaseToConfig(base, {
    alias,
    type: database,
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

  const configPath = saveConfig(next);
  ensureProjectFiles(next, { cwd: process.cwd() });

  const envPath = path.join(process.cwd(), ".env.local");
  const envStagingPath = path.join(process.cwd(), ".env.staging.local");
  const envProductionPath = path.join(process.cwd(), ".env.production.local");

  ensureEnvVar(envPath, envVar);
  ensureEnvVar(envPath, localVar);
  ensureEnvVar(envStagingPath, stagingVar);
  ensureEnvVar(envProductionPath, productionVar);

  ui.success(`Initialized config at ${configPath}`);
  ui.info(`Default database: ${alias} (${database})`);
  ui.hint("Set connection strings in .env.local, .env.staging.local, and .env.production.local");
}
