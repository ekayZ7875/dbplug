function normalizeSchemaModels(schema) {
  const models = schema?.models || {};
  const result = {};

  for (const [modelName, modelDef] of Object.entries(models)) {
    const fieldSource =
      modelDef?.fields && typeof modelDef.fields === "object" ? modelDef.fields : modelDef;
    const normalizedFields = {};
    for (const [fieldName, fieldDef] of Object.entries(fieldSource || {})) {
      if (["fields", "indexes", "enums", "relations", "foreignKeys"].includes(fieldName)) {
        continue;
      }

      normalizedFields[fieldName] = {
        type: fieldDef?.type || "string",
        nullable: fieldDef?.nullable !== undefined ? Boolean(fieldDef.nullable) : true,
        primaryKey: Boolean(fieldDef?.primaryKey),
        unique: Boolean(fieldDef?.unique),
        default: fieldDef?.default,
        enum: Array.isArray(fieldDef?.enum) ? fieldDef.enum.map((value) => String(value)) : undefined,
        references:
          fieldDef?.references && typeof fieldDef.references === "object"
            ? {
                model: String(fieldDef.references.model || fieldDef.references.toModel || ""),
                field: String(fieldDef.references.field || fieldDef.references.toField || "id"),
                onDelete: fieldDef.references.onDelete
                  ? String(fieldDef.references.onDelete).toUpperCase()
                  : undefined,
                onUpdate: fieldDef.references.onUpdate
                  ? String(fieldDef.references.onUpdate).toUpperCase()
                  : undefined
              }
            : undefined
      };
    }

    const indexes = Array.isArray(modelDef?.indexes)
      ? modelDef.indexes.map((indexDef, idx) => ({
          name: String(indexDef?.name || `idx_${modelName}_${idx + 1}`),
          fields: Array.isArray(indexDef?.fields)
            ? indexDef.fields.map((value) => String(value))
            : [],
          unique: Boolean(indexDef?.unique)
        }))
      : [];

    const enums = {};
    if (modelDef?.enums && typeof modelDef.enums === "object") {
      for (const [enumName, enumDef] of Object.entries(modelDef.enums)) {
        enums[enumName] = {
          name: String(enumDef?.name || enumName),
          values: Array.isArray(enumDef?.values)
            ? enumDef.values.map((value) => String(value))
            : Array.isArray(enumDef)
              ? enumDef.map((value) => String(value))
              : []
        };
      }
    }

    const relationForeignKeys = Array.isArray(modelDef?.relations)
      ? modelDef.relations
          .filter((relation) => relation && typeof relation === "object")
          .map((relation, idx) => ({
            name: String(relation.name || `fk_${modelName}_${idx + 1}`),
            column: String(relation.fromField || relation.column || ""),
            references: {
              model: String(relation.toModel || relation.model || ""),
              field: String(relation.toField || relation.field || "id")
            },
            onDelete: relation.onDelete ? String(relation.onDelete).toUpperCase() : undefined,
            onUpdate: relation.onUpdate ? String(relation.onUpdate).toUpperCase() : undefined
          }))
          .filter((value) => value.column && value.references.model)
      : [];

    const fieldForeignKeys = Object.entries(normalizedFields)
      .filter(([, fieldDef]) => fieldDef.references?.model)
      .map(([fieldName, fieldDef]) => ({
        name: `fk_${modelName}_${fieldName}`,
        column: fieldName,
        references: {
          model: fieldDef.references.model,
          field: fieldDef.references.field || "id"
        },
        onDelete: fieldDef.references.onDelete,
        onUpdate: fieldDef.references.onUpdate
      }));

    const fkMap = new Map();
    for (const fk of [...fieldForeignKeys, ...relationForeignKeys]) {
      const key = `${fk.column}:${fk.references.model}:${fk.references.field}`;
      if (!fkMap.has(key)) {
        fkMap.set(key, fk);
      }
    }

    result[modelName] = {
      fields: normalizedFields,
      indexes,
      foreignKeys: Array.from(fkMap.values()),
      enums
    };
  }

  return result;
}

function normalizeLiveModels(report) {
  const result = {};

  if (report.type === "mongodb") {
    for (const collection of report.collections || []) {
      const fields = {};
      for (const field of collection.fields || []) {
        fields[field.name] = {
          type: field.type || "string",
          nullable: Boolean(field.nullable),
          primaryKey: Boolean(field.primaryKey),
          unique: false,
          default: undefined,
          enum: undefined,
          references: undefined
        };
      }
      result[collection.name] = {
        fields,
        indexes: (collection.indexes || []).map((indexDef) => ({
          name: String(indexDef.name || ""),
          fields: Array.isArray(indexDef.fields) ? indexDef.fields.map((value) => String(value)) : [],
          unique: Boolean(indexDef.unique)
        })),
        foreignKeys: [],
        enums: {}
      };
    }
    return result;
  }

  for (const table of report.tables || []) {
    const fields = {};
    for (const column of table.columns || []) {
      fields[column.name] = {
        type: column.type || "string",
        nullable: Boolean(column.nullable),
        primaryKey: Boolean(column.primaryKey),
        unique: Boolean(column.unique),
        default: column.default,
        enum: Array.isArray(column.enumValues) ? column.enumValues.map((value) => String(value)) : undefined,
        references:
          column.references && column.references.model
            ? {
                model: String(column.references.model),
                field: String(column.references.field || "id"),
                onDelete: column.references.onDelete
                  ? String(column.references.onDelete).toUpperCase()
                  : undefined,
                onUpdate: column.references.onUpdate
                  ? String(column.references.onUpdate).toUpperCase()
                  : undefined
              }
            : undefined
      };
    }

    const indexes = (table.indexes || []).map((indexDef) => ({
      name: String(indexDef.name || ""),
      fields: Array.isArray(indexDef.fields) ? indexDef.fields.map((value) => String(value)) : [],
      unique: Boolean(indexDef.unique)
    }));

    const foreignKeys = (table.foreignKeys || []).map((fk) => ({
      name: String(fk.name || ""),
      column: String(fk.column || ""),
      references: {
        model: String(fk.references?.model || ""),
        field: String(fk.references?.field || "id")
      },
      onDelete: fk.onDelete ? String(fk.onDelete).toUpperCase() : undefined,
      onUpdate: fk.onUpdate ? String(fk.onUpdate).toUpperCase() : undefined
    }));

    const enums = {};
    for (const enumDef of table.enums || []) {
      const key = String(enumDef.name || "");
      if (!key) {
        continue;
      }
      enums[key] = {
        name: key,
        values: Array.isArray(enumDef.values) ? enumDef.values.map((value) => String(value)) : []
      };
    }

    result[table.name] = {
      fields,
      indexes,
      foreignKeys,
      enums
    };
  }

  return result;
}

function stableIndexKey(indexDef) {
  const fields = (indexDef.fields || []).join(",");
  return `${indexDef.unique ? "u" : "n"}:${fields}`;
}

function stableFkKey(fk) {
  return [
    String(fk.column || ""),
    String(fk.references?.model || ""),
    String(fk.references?.field || ""),
    String(fk.onDelete || ""),
    String(fk.onUpdate || "")
  ].join(":");
}

function stableEnumValues(values) {
  return JSON.stringify((values || []).map((value) => String(value)).sort());
}

export function buildSchemaDiff({ schema, liveReport }) {
  const schemaModels = normalizeSchemaModels(schema);
  const liveModels = normalizeLiveModels(liveReport);

  const operations = [];

  for (const modelName of Object.keys(schemaModels)) {
    if (!liveModels[modelName]) {
      operations.push({
        action: "create_model",
        model: modelName,
        fields: schemaModels[modelName].fields,
        indexes: schemaModels[modelName].indexes,
        foreignKeys: schemaModels[modelName].foreignKeys,
        enums: schemaModels[modelName].enums
      });
      continue;
    }

    const schemaModel = schemaModels[modelName];
    const liveModel = liveModels[modelName];
    const schemaFields = schemaModel.fields || {};
    const liveFields = liveModel.fields || {};

    for (const fieldName of Object.keys(schemaFields)) {
      if (!liveFields[fieldName]) {
        operations.push({
          action: "add_field",
          model: modelName,
          field: fieldName,
          to: schemaFields[fieldName]
        });
        continue;
      }

      const current = liveFields[fieldName];
      const target = schemaFields[fieldName];

      if (String(current.type).toLowerCase() !== String(target.type).toLowerCase()) {
        operations.push({
          action: "alter_field_type",
          model: modelName,
          field: fieldName,
          from: current,
          to: target
        });
      }

      if (Boolean(current.nullable) !== Boolean(target.nullable)) {
        operations.push({
          action: "alter_nullability",
          model: modelName,
          field: fieldName,
          from: current,
          to: target
        });
      }

      if (Boolean(current.unique) !== Boolean(target.unique)) {
        operations.push({
          action: "alter_unique",
          model: modelName,
          field: fieldName,
          from: current,
          to: target
        });
      }

      if (JSON.stringify(current.default) !== JSON.stringify(target.default)) {
        operations.push({
          action: "alter_default",
          model: modelName,
          field: fieldName,
          from: current,
          to: target
        });
      }

      if (stableEnumValues(current.enum) !== stableEnumValues(target.enum)) {
        operations.push({
          action: "alter_enum_values",
          model: modelName,
          field: fieldName,
          from: current,
          to: target
        });
      }

      const currentRef = current.references || {};
      const targetRef = target.references || {};
      const currentRefKey = [
        String(currentRef.model || ""),
        String(currentRef.field || ""),
        String(currentRef.onDelete || ""),
        String(currentRef.onUpdate || "")
      ].join(":");
      const targetRefKey = [
        String(targetRef.model || ""),
        String(targetRef.field || ""),
        String(targetRef.onDelete || ""),
        String(targetRef.onUpdate || "")
      ].join(":");
      if (currentRefKey !== targetRefKey) {
        if (currentRef.model) {
          operations.push({
            action: "drop_foreign_key",
            model: modelName,
            field: fieldName,
            from: current
          });
        }
        if (targetRef.model) {
          operations.push({
            action: "add_foreign_key",
            model: modelName,
            field: fieldName,
            to: target
          });
        }
      }
    }

    for (const fieldName of Object.keys(liveFields)) {
      if (!schemaFields[fieldName]) {
        operations.push({
          action: "drop_field",
          model: modelName,
          field: fieldName,
          from: liveFields[fieldName]
        });
      }
    }

    const schemaIndexesByKey = new Map((schemaModel.indexes || []).map((idx) => [stableIndexKey(idx), idx]));
    const liveIndexesByKey = new Map((liveModel.indexes || []).map((idx) => [stableIndexKey(idx), idx]));

    for (const [key, indexDef] of schemaIndexesByKey.entries()) {
      if (!liveIndexesByKey.has(key)) {
        operations.push({
          action: "add_index",
          model: modelName,
          to: indexDef
        });
      }
    }

    for (const [key, indexDef] of liveIndexesByKey.entries()) {
      if (!schemaIndexesByKey.has(key)) {
        operations.push({
          action: "drop_index",
          model: modelName,
          from: indexDef
        });
      }
    }

    const schemaFkByKey = new Map((schemaModel.foreignKeys || []).map((fk) => [stableFkKey(fk), fk]));
    const liveFkByKey = new Map((liveModel.foreignKeys || []).map((fk) => [stableFkKey(fk), fk]));

    for (const [key, fk] of schemaFkByKey.entries()) {
      if (!liveFkByKey.has(key)) {
        operations.push({
          action: "add_foreign_key",
          model: modelName,
          to: fk
        });
      }
    }

    for (const [key, fk] of liveFkByKey.entries()) {
      if (!schemaFkByKey.has(key)) {
        operations.push({
          action: "drop_foreign_key",
          model: modelName,
          from: fk
        });
      }
    }

    const schemaEnums = schemaModel.enums || {};
    const liveEnums = liveModel.enums || {};

    for (const [enumName, enumDef] of Object.entries(schemaEnums)) {
      if (!liveEnums[enumName]) {
        operations.push({
          action: "add_enum",
          model: modelName,
          to: enumDef
        });
        continue;
      }

      if (stableEnumValues(enumDef.values) !== stableEnumValues(liveEnums[enumName].values)) {
        operations.push({
          action: "alter_enum",
          model: modelName,
          from: liveEnums[enumName],
          to: enumDef
        });
      }
    }

    for (const [enumName, enumDef] of Object.entries(liveEnums)) {
      if (!schemaEnums[enumName]) {
        operations.push({
          action: "drop_enum",
          model: modelName,
          from: enumDef
        });
      }
    }
  }

  for (const modelName of Object.keys(liveModels)) {
    if (!schemaModels[modelName]) {
      operations.push({
        action: "drop_model",
        model: modelName,
        fields: liveModels[modelName].fields,
        indexes: liveModels[modelName].indexes,
        foreignKeys: liveModels[modelName].foreignKeys,
        enums: liveModels[modelName].enums
      });
    }
  }

  const summary = {
    createModel: operations.filter((op) => op.action === "create_model").length,
    dropModel: operations.filter((op) => op.action === "drop_model").length,
    addField: operations.filter((op) => op.action === "add_field").length,
    dropField: operations.filter((op) => op.action === "drop_field").length,
    alterNullability: operations.filter((op) => op.action === "alter_nullability").length,
    alterFieldType: operations.filter((op) => op.action === "alter_field_type").length,
    alterUnique: operations.filter((op) => op.action === "alter_unique").length,
    alterDefault: operations.filter((op) => op.action === "alter_default").length,
    addIndex: operations.filter((op) => op.action === "add_index").length,
    dropIndex: operations.filter((op) => op.action === "drop_index").length,
    addForeignKey: operations.filter((op) => op.action === "add_foreign_key").length,
    dropForeignKey: operations.filter((op) => op.action === "drop_foreign_key").length,
    addEnum: operations.filter((op) => op.action === "add_enum").length,
    dropEnum: operations.filter((op) => op.action === "drop_enum").length,
    alterEnum: operations.filter((op) => op.action === "alter_enum").length
  };

  return {
    source: liveReport.source,
    type: liveReport.type,
    generatedAt: new Date().toISOString(),
    summary,
    operations
  };
}
