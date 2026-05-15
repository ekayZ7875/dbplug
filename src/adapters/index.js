import { mongodbAdapter } from "./mongodb.js";
import { postgresqlAdapter } from "./postgresql.js";
import { mysqlAdapter } from "./mysql.js";

export function createAdapter(type) {
  switch (type) {
    case "mongodb":
      return mongodbAdapter;
    case "postgresql":
      return postgresqlAdapter;
    case "mysql":
      return mysqlAdapter;
    default:
      throw new Error(`Unsupported adapter: ${type}`);
  }
}
