import test from "node:test";
import assert from "node:assert/strict";
import { buildSchemaDiff } from "../src/core/schema-diff.js";

test("buildSchemaDiff detects create model and add field", () => {
  const schema = {
    models: {
      users: {
        fields: {
          id: { type: "integer", nullable: false, primaryKey: true },
          email: { type: "string", nullable: false }
        }
      },
      posts: {
        fields: {
          id: { type: "integer", nullable: false }
        }
      }
    }
  };

  const liveReport = {
    source: "main",
    type: "postgresql",
    tables: [
      {
        name: "users",
        columns: [{ name: "id", type: "integer", nullable: false, primaryKey: true }]
      }
    ]
  };

  const diff = buildSchemaDiff({ schema, liveReport });

  assert.equal(diff.summary.createModel, 1);
  assert.equal(diff.summary.addField, 1);
  assert.ok(diff.operations.some((op) => op.action === "create_model" && op.model === "posts"));
  assert.ok(
    diff.operations.some(
      (op) => op.action === "add_field" && op.model === "users" && op.field === "email"
    )
  );
});

test("buildSchemaDiff detects defaults unique indexes foreign keys and enums", () => {
  const schema = {
    models: {
      users: {
        fields: {
          id: { type: "uuid", nullable: false, primaryKey: true },
          email: { type: "string", nullable: false, unique: true },
          status: { type: "string", nullable: false, default: "active", enum: ["active", "disabled"] }
        },
        indexes: [{ name: "idx_users_email", fields: ["email"], unique: true }],
        relations: [
          {
            name: "fk_users_org_id",
            fromField: "org_id",
            toModel: "orgs",
            toField: "id",
            onDelete: "CASCADE"
          }
        ],
        enums: {
          users_status_enum: { values: ["active", "disabled"] }
        }
      }
    }
  };

  const liveReport = {
    source: "main",
    type: "postgresql",
    tables: [
      {
        name: "users",
        columns: [
          { name: "id", type: "uuid", nullable: false, primaryKey: true, unique: false },
          { name: "email", type: "string", nullable: false, primaryKey: false, unique: false },
          {
            name: "status",
            type: "string",
            nullable: false,
            primaryKey: false,
            unique: false,
            default: null,
            enumValues: ["active"]
          }
        ],
        indexes: [],
        foreignKeys: [],
        enums: []
      }
    ]
  };

  const diff = buildSchemaDiff({ schema, liveReport });

  assert.ok(diff.operations.some((op) => op.action === "alter_unique" && op.field === "email"));
  assert.ok(diff.operations.some((op) => op.action === "alter_default" && op.field === "status"));
  assert.ok(diff.operations.some((op) => op.action === "add_index" && op.model === "users"));
  assert.ok(diff.operations.some((op) => op.action === "add_foreign_key" && op.model === "users"));
  assert.ok(diff.operations.some((op) => op.action === "add_enum" && op.model === "users"));
  assert.ok(diff.operations.some((op) => op.action === "alter_enum_values" && op.field === "status"));
});
