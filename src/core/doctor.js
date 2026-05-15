import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { createAdapter } from "../adapters/index.js";
import { wrapError } from "./errors.js";

const require = createRequire(import.meta.url);

function extractEnvVar(value) {
  const match = String(value || "").match(/^\$\{([A-Z0-9_]+)\}$/i);
  return match ? match[1] : null;
}

function major(version) {
  const cleaned = String(version || "").replace(/^[^0-9]*/, "");
  const parsed = Number(cleaned.split(".")[0]);
  return Number.isFinite(parsed) ? parsed : null;
}

function readRootPackageJson(cwd = process.cwd()) {
  const packagePath = path.join(cwd, "package.json");
  if (!fs.existsSync(packagePath)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(packagePath, "utf8"));
}

function readdbplugPackageJson() {
  try {
    const packageJsonPath = require.resolve("../../package.json");
    return JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
  } catch {
    return null;
  }
}

function getInstalledDriverVersion(packageName) {
  try {
    const packageJsonPath = require.resolve(`${packageName}/package.json`);
    return JSON.parse(fs.readFileSync(packageJsonPath, "utf8")).version;
  } catch {
    return null;
  }
}

export async function runDoctor(config, { cwd = process.cwd() } = {}) {
  const projectPackage = readRootPackageJson(cwd);
  const dbplugPackage = readdbplugPackageJson();
  const expectedVersions = {
    ...(dbplugPackage?.dependencies || {}),
    ...(projectPackage?.dependencies || {})
  };

  const checks = [];

  for (const db of config.databases) {
    const adapter = createAdapter(db.type);
    const issues = [];
    const suggestions = [];

    const rawEnvVar = extractEnvVar(db.connectionUrl);
    const unresolvedPlaceholder = String(db.connectionUrl || "").startsWith("${");

    if (rawEnvVar && !process.env[rawEnvVar]) {
      issues.push(`Missing env var: ${rawEnvVar}`);
      suggestions.push(`Set ${rawEnvVar} in your selected environment file.`);
    }

    const isValidUrl = adapter.validateConnectionUrl
      ? adapter.validateConnectionUrl(db.connectionUrl)
      : true;

    if (!isValidUrl) {
      issues.push("Invalid URL format");
      suggestions.push("Use the correct URL scheme for this driver.");
    }

    if (!unresolvedPlaceholder && isValidUrl) {
      try {
        await adapter.testConnection(db);
      } catch (error) {
        const mapped = wrapError(error, "CONNECTION_FAILED");
        issues.push(`Network reachability/auth check failed: [${mapped.code}] ${mapped.message}`);
        if (mapped.suggestion) {
          suggestions.push(mapped.suggestion);
        }
      }
    } else if (unresolvedPlaceholder) {
      issues.push("Network reachability check skipped due to unresolved URL placeholder");
      suggestions.push("Resolve environment variables first and re-run doctor.");
    }

    const packageName = adapter.driverPackage;
    if (packageName) {
      const installedVersion = getInstalledDriverVersion(packageName);
      const expectedRange = expectedVersions[packageName];
      if (!installedVersion) {
        issues.push(`Driver package not installed: ${packageName}`);
        suggestions.push(`Install with npm install ${packageName}`);
      } else if (expectedRange) {
        const expectedMajor = major(expectedRange);
        const installedMajor = major(installedVersion);
        if (expectedMajor !== null && installedMajor !== null && expectedMajor !== installedMajor) {
          issues.push(
            `Driver version mismatch for ${packageName} (expected ${expectedRange}, installed ${installedVersion})`
          );
          suggestions.push("Run npm install to align installed driver versions with package.json.");
        }
      }
    }

    checks.push({
      alias: db.alias,
      type: db.type,
      ok: issues.length === 0,
      issues,
      suggestions
    });
  }

  return {
    env: config.activeEnvironment || "local",
    ok: checks.every((check) => check.ok),
    checks
  };
}
