import test from "node:test";
import assert from "node:assert/strict";
import {
  applyEnvironmentToDatabases,
  expandEnv,
  getDefaultEnvVarName,
  getProfileEnvVarName,
  isSupportedDatabase
} from "../src/core/config.js";

test("isSupportedDatabase accepts known adapters", () => {
  assert.equal(isSupportedDatabase("mongodb"), true);
  assert.equal(isSupportedDatabase("postgresql"), true);
  assert.equal(isSupportedDatabase("mysql"), true);
  assert.equal(isSupportedDatabase("sqlite"), false);
});

test("getDefaultEnvVarName is deterministic", () => {
  assert.equal(getDefaultEnvVarName("postgresql", "analytics"), "ANALYTICS_POSTGRESQL_URL");
});

test("expandEnv resolves variable placeholders", () => {
  process.env.TEST_dbplug_URL = "postgresql://demo";
  assert.equal(expandEnv("${TEST_dbplug_URL}"), "postgresql://demo");
  assert.equal(expandEnv("postgresql://raw"), "postgresql://raw");
});

test("getProfileEnvVarName appends environment", () => {
  assert.equal(
    getProfileEnvVarName("mongodb", "main", "staging"),
    "MAIN_MONGODB_URL_STAGING"
  );
});

test("applyEnvironmentToDatabases merges profile override", () => {
  process.env.MAIN_PG_URL_STAGING = "postgresql://staging-host";
  const databases = [
    {
      alias: "main",
      type: "postgresql",
      connectionUrl: "${MAIN_POSTGRESQL_URL}",
      profiles: {
        staging: {
          connectionUrl: "${MAIN_PG_URL_STAGING}",
          ssl: true
        }
      }
    }
  ];

  const merged = applyEnvironmentToDatabases(databases, "staging");
  assert.equal(merged[0].connectionUrl, "postgresql://staging-host");
  assert.equal(merged[0].ssl, true);
});
