import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { z } from "zod";
import { DBPlugError } from "./errors.js";

const SUPPORTED_DATABASES = ["mongodb", "postgresql", "mysql"];
const SUPPORTED_ENVIRONMENTS = ["local", "staging", "production"];

const profileSchema = z
  .object({
    connectionUrl: z.string().optional(),
    ssl: z.union([z.boolean(), z.record(z.any())]).optional()
  })
  .strict();

const dbSchema = z.object({
  alias: z.string().min(1),
  type: z.enum(["mongodb", "postgresql", "mysql"]),
  connectionUrl: z.string().min(1),
  autoConnect: z.boolean().default(true),
  schema: z.string().min(1),
  ssl: z.union([z.boolean(), z.record(z.any())]).optional(),
  profiles: z
    .object({
      local: profileSchema.optional(),
      staging: profileSchema.optional(),
      production: profileSchema.optional()
    })
    .optional()
});

const configSchema = z.object({
  version: z.string().default("1.0"),
  javascript: z.boolean().default(true),
  telemetry: z.boolean().default(false),
  outputDir: z.string().default("./db"),
  defaultEnvironment: z.enum(["local", "staging", "production"]).default("local"),
  databases: z.array(dbSchema).default([])
});

export function getConfigPath(cwd = process.cwd()) {
  return path.join(cwd, "db", "dbplug.config.json");
}

export function defaultConfig() {
  return {
    version: "1.0",
    javascript: true,
    telemetry: false,
    outputDir: "./db",
    defaultEnvironment: "local",
    databases: []
  };
}

export function getSupportedEnvironments() {
  return [...SUPPORTED_ENVIRONMENTS];
}

export function isSupportedDatabase(database) {
  return SUPPORTED_DATABASES.includes(String(database || "").toLowerCase());
}

export function getDefaultEnvVarName(database, alias) {
  const db = String(database || "").toUpperCase();
  const normalizedAlias = String(alias || "MAIN").toUpperCase();
  return `${normalizedAlias}_${db}_URL`;
}

export function getProfileEnvVarName(database, alias, env) {
  const base = getDefaultEnvVarName(database, alias);
  const normalizedEnv = String(env || "local").toUpperCase();
  return `${base}_${normalizedEnv}`;
}

export function expandEnv(input) {
  if (typeof input !== "string") {
    return input;
  }

  const variable = input.match(/^\$\{([A-Z0-9_]+)\}$/i);
  if (!variable) {
    return input;
  }

  return process.env[variable[1]] || input;
}

export function applyEnvironmentToDatabases(databases, env) {
  return databases.map((db) => {
    const profile = db.profiles?.[env] || {};
    const merged = {
      ...db,
      connectionUrl: profile.connectionUrl || db.connectionUrl,
      ssl: profile.ssl !== undefined ? profile.ssl : db.ssl
    };

    return {
      ...merged,
      connectionUrl: expandEnv(merged.connectionUrl)
    };
  });
}

export function loadConfig({ cwd = process.cwd(), allowMissing = true, env } = {}) {
  const selectedEnv = String(env || "").toLowerCase();
  if (selectedEnv && !SUPPORTED_ENVIRONMENTS.includes(selectedEnv)) {
    throw new DBPlugError(
      "INVALID_ENVIRONMENT",
      `Unsupported environment '${env}'.`,
      "Use one of: local, staging, production."
    );
  }

  dotenv.config({ path: path.join(cwd, ".env") });
  dotenv.config({ path: path.join(cwd, ".env.local") });
  if (selectedEnv) {
    dotenv.config({ path: path.join(cwd, `.env.${selectedEnv}`) });
    dotenv.config({ path: path.join(cwd, `.env.${selectedEnv}.local`) });
  }

  const filePath = getConfigPath(cwd);
  if (!fs.existsSync(filePath)) {
    if (allowMissing) {
      return defaultConfig();
    }
    throw new DBPlugError(
      "CONFIG_NOT_FOUND",
      "dbplug config not found.",
      "Run `dbplug init` from your project root first."
    );
  }

  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const validated = configSchema.parse(raw);
  const activeEnv = selectedEnv || validated.defaultEnvironment || "local";

  return {
    ...validated,
    activeEnvironment: activeEnv,
    databases: applyEnvironmentToDatabases(validated.databases, activeEnv)
  };
}

export function saveConfig(config, { cwd = process.cwd() } = {}) {
  const filePath = getConfigPath(cwd);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const validated = configSchema.parse(config);
  fs.writeFileSync(filePath, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
  return filePath;
}
