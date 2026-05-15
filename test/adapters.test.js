import test from "node:test";
import assert from "node:assert/strict";
import { mongodbAdapter } from "../src/adapters/mongodb.js";
import { postgresqlAdapter } from "../src/adapters/postgresql.js";
import { mysqlAdapter } from "../src/adapters/mysql.js";

test("mongodb adapter rejects invalid URL", async () => {
  await assert.rejects(
    mongodbAdapter.testConnection({ connectionUrl: "http://localhost:27017" }),
    (error) => error?.code === "INVALID_URL"
  );
});

test("postgres adapter rejects invalid URL", async () => {
  await assert.rejects(
    postgresqlAdapter.testConnection({ connectionUrl: "http://localhost:5432" }),
    (error) => error?.code === "INVALID_URL"
  );
});

test("mysql adapter rejects invalid URL", async () => {
  await assert.rejects(
    mysqlAdapter.testConnection({ connectionUrl: "http://localhost:3306" }),
    (error) => error?.code === "INVALID_URL"
  );
});

test("all adapters expose IDataReader/IDataWriter factories", () => {
  assert.equal(typeof mongodbAdapter.createReader, "function");
  assert.equal(typeof mongodbAdapter.createWriter, "function");
  assert.equal(typeof postgresqlAdapter.createReader, "function");
  assert.equal(typeof postgresqlAdapter.createWriter, "function");
  assert.equal(typeof mysqlAdapter.createReader, "function");
  assert.equal(typeof mysqlAdapter.createWriter, "function");
});
