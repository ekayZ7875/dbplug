import path from "node:path";
import { pathToFileURL } from "node:url";
import { DBPlugError } from "./errors.js";

function normalizeEnumDefinition(name, definition) {
  if (Array.isArray(definition)) {
    return {
      name: String(name),
      values: definition.map((value) => String(value))
    };
  }

  if (!definition || typeof definition !== "object") {
    return {
      name: String(name),
      values: []
    };
  }

  return {
    name: String(definition.name || name),
    values: Array.isArray(definition.values)
      ? definition.values.map((value) => String(value))
      : []
  };
}

function normalizeRelation(definition) {
  if (!definition || typeof definition !== "object") {
    return null;
  }

  const toModel = String(definition.toModel || definition.model || "");
  const toField = String(definition.toField || definition.field || "id");
  const fromField = String(definition.fromField || definition.column || "");

  if (!toModel || !fromField) {
    return null;
  }

  return {
    name: String(definition.name || `${fromField}_to_${toModel}`),
    fromField,
    toModel,
    toField,
    onDelete: definition.onDelete ? String(definition.onDelete).toUpperCase() : undefined,
    onUpdate: definition.onUpdate ? String(definition.onUpdate).toUpperCase() : undefined
  };
}

function normalizeReference(references, fieldName) {
  if (!references || typeof references !== "object") {
    return undefined;
  }

  const model = String(references.model || references.toModel || "");
  const field = String(references.field || references.toField || "id");

  if (!model) {
    return undefined;
  }

  return {
    name: String(references.name || `fk_${fieldName}_${model}`),
    model,
    field,
    onDelete: references.onDelete ? String(references.onDelete).toUpperCase() : undefined,
    onUpdate: references.onUpdate ? String(references.onUpdate).toUpperCase() : undefined
  };
}

function normalizeField(definition) {
  if (typeof definition === "string") {
    return {
      type: definition,
      nullable: true,
      primaryKey: false,
      unique: false,
      default: undefined,
      enum: undefined,
      references: undefined,
      relation: undefined
    };
  }

  if (!definition || typeof definition !== "object") {
    return {
      type: "string",
      nullable: true,
      primaryKey: false,
      unique: false,
      default: undefined,
      enum: undefined,
      references: undefined,
      relation: undefined
    };
  }

  const enumValues = Array.isArray(definition.enum)
    ? definition.enum.map((value) => String(value))
    : undefined;
  const references = normalizeReference(definition.references, definition.name || "field");
  const relation = normalizeRelation(definition.relation);

  return {
    type: definition.type || "string",
    nullable: definition.nullable !== undefined ? Boolean(definition.nullable) : !definition.required,
    primaryKey: Boolean(definition.primaryKey),
    unique: Boolean(definition.unique),
    default: definition.default,
    enum: enumValues,
    references,
    relation
  };
}

function normalizeModelDefinition(modelName, rawModel) {
  if (!rawModel || typeof rawModel !== "object") {
    return null;
  }

  const fieldSource =
    rawModel.fields && typeof rawModel.fields === "object" ? rawModel.fields : rawModel;

  const normalizedFields = {};
  for (const [fieldName, fieldDef] of Object.entries(fieldSource)) {
    if (["fields", "indexes", "enums", "relations", "foreignKeys"].includes(fieldName)) {
      continue;
    }

    normalizedFields[fieldName] = normalizeField({
      ...(fieldDef && typeof fieldDef === "object" ? fieldDef : { type: fieldDef }),
      name: fieldName
    });
  }

  const indexes = Array.isArray(rawModel.indexes)
    ? rawModel.indexes
        .filter((indexDef) => indexDef && typeof indexDef === "object")
        .map((indexDef, idx) => ({
          name: String(indexDef.name || `idx_${modelName}_${idx + 1}`),
          fields: Array.isArray(indexDef.fields)
            ? indexDef.fields.map((field) => String(field))
            : [],
          unique: Boolean(indexDef.unique)
        }))
    : [];

  const relationDefs = Array.isArray(rawModel.relations)
    ? rawModel.relations.map((relation) => normalizeRelation(relation)).filter(Boolean)
    : [];

  const enumDefs = {};
  if (rawModel.enums && typeof rawModel.enums === "object") {
    for (const [enumName, enumDef] of Object.entries(rawModel.enums)) {
      enumDefs[enumName] = normalizeEnumDefinition(enumName, enumDef);
    }
  }

  // Promote field-level enums into model enum registry for diffing/migrations.
  for (const [fieldName, field] of Object.entries(normalizedFields)) {
    if (Array.isArray(field.enum) && field.enum.length > 0) {
      const enumName = `${modelName}_${fieldName}_enum`;
      if (!enumDefs[enumName]) {
        enumDefs[enumName] = {
          name: enumName,
          values: [...field.enum]
        };
      }
    }
  }

  return {
    fields: normalizedFields,
    indexes,
    enums: enumDefs,
    relations: relationDefs
  };
}

export function normalizeSchemaObject(raw) {
  const root = raw?.default && typeof raw.default === "object" ? raw.default : raw;
  const models = root?.models && typeof root.models === "object" ? root.models : root;

  if (!models || typeof models !== "object") {
    return { models: {} };
  }

  const normalizedModels = {};
  for (const [modelName, modelDef] of Object.entries(models)) {
    const normalizedModel = normalizeModelDefinition(modelName, modelDef);
    if (normalizedModel) {
      normalizedModels[modelName] = normalizedModel;
    }
  }

  return { models: normalizedModels };
}

export async function loadSchemaDefinition(databaseConfig, { cwd = process.cwd() } = {}) {
  const schemaPath = path.join(cwd, databaseConfig.schema.replace("./", ""));

  if (schemaPath.endsWith(".ts")) {
    throw new DBPlugError(
      "SCHEMA_TS_UNSUPPORTED",
      `TypeScript schema files are not supported at runtime: ${databaseConfig.schema}`,
      "Use JavaScript schemas for now or transpile TS before running dbplug commands."
    );
  }

  if (!schemaPath.endsWith(".js")) {
    throw new DBPlugError(
      "SCHEMA_INVALID_PATH",
      `Unsupported schema file extension for ${databaseConfig.schema}`,
      "Schema file must be a .js file."
    );
  }

  const moduleUrl = `${pathToFileURL(schemaPath).href}?t=${Date.now()}`;
  const loaded = await import(moduleUrl);
  return normalizeSchemaObject(loaded);
}
