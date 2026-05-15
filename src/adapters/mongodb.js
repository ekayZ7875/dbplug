import { MongoClient, ObjectId } from "mongodb";
import { DBPlugError } from "../core/errors.js";

function isMongoUrl(url) {
  return url.startsWith("mongodb://") || url.startsWith("mongodb+srv://");
}

function maybeObjectId(value) {
  if (typeof value === "string" && ObjectId.isValid(value)) {
    return new ObjectId(value);
  }
  return value;
}

function mapMongoError(error) {
  const message = String(error?.message || "MongoDB connection failed");
  const lower = message.toLowerCase();

  if (lower.includes("authentication") || lower.includes("auth")) {
    return new DBPlugError(
      "AUTH_FAILED",
      `MongoDB authentication failed: ${message}`,
      "Verify username/password in MONGODB URL and user permissions."
    );
  }

  if (lower.includes("getaddrinfo") || lower.includes("enotfound") || lower.includes("econnrefused")) {
    return new DBPlugError(
      "NETWORK_UNREACHABLE",
      `MongoDB network error: ${message}`,
      "Check host/port and that MongoDB is running and reachable."
    );
  }

  return new DBPlugError(
    "CONNECTION_FAILED",
    `MongoDB connection failed: ${message}`,
    "Check MongoDB URL format and connectivity."
  );
}

export const mongodbAdapter = {
  name: "mongodb",
  driverPackage: "mongodb",
  validateConnectionUrl(url) {
    return isMongoUrl(String(url || ""));
  },
  async testConnection(databaseConfig) {
    const url = String(databaseConfig.connectionUrl || "");
    if (!isMongoUrl(url)) {
      throw new DBPlugError(
        "INVALID_URL",
        `Invalid MongoDB URL: ${url}`,
        "MongoDB URL must start with mongodb:// or mongodb+srv://"
      );
    }

    const client = new MongoClient(url, {
      serverSelectionTimeoutMS: 4000
    });

    try {
      await client.connect();
      await client.db("admin").command({ ping: 1 });
      return true;
    } catch (error) {
      throw mapMongoError(error);
    } finally {
      await client.close().catch(() => undefined);
    }
  },

  async createReader(databaseConfig, options = {}) {
    const entity = String(options.entity || "");
    const batchSize = Number(options.batchSize || 500);
    const client = new MongoClient(databaseConfig.connectionUrl);
    await client.connect();
    const collection = client.db().collection(entity);
    let lastToken = options.resumeToken ?? null;

    return {
      async readBatch() {
        const filter = lastToken === null || lastToken === undefined
          ? {}
          : { _id: { $gt: maybeObjectId(lastToken) } };

        const rows = await collection
          .find(filter)
          .sort({ _id: 1 })
          .limit(batchSize)
          .toArray();

        if (rows.length > 0) {
          const next = rows[rows.length - 1]._id;
          lastToken = typeof next?.toHexString === "function" ? next.toHexString() : next;
        }

        return {
          rows,
          nextToken: lastToken,
          done: rows.length < batchSize
        };
      },

      async close() {
        await client.close().catch(() => undefined);
      }
    };
  },

  async createWriter(databaseConfig, options = {}) {
    const entity = String(options.entity || "");
    const preserveIds = options.preserveIds !== false;
    const defaultConflict = String(options.conflictStrategy || "skip");
    const client = new MongoClient(databaseConfig.connectionUrl);
    await client.connect();
    const collection = client.db().collection(entity);

    return {
      async writeBatch(rows, writeOptions = {}) {
        if (!Array.isArray(rows) || rows.length === 0) {
          return { written: 0, skipped: 0 };
        }

        const conflictStrategy = String(writeOptions.conflictStrategy || defaultConflict);
        const docs = preserveIds ? rows : rows.map((row) => {
          const next = { ...row };
          delete next._id;
          return next;
        });

        if (conflictStrategy === "replace") {
          let written = 0;
          for (const doc of docs) {
            if (doc._id === undefined) {
              await collection.insertOne(doc);
              written += 1;
              continue;
            }

            const result = await collection.updateOne(
              { _id: doc._id },
              { $set: doc },
              { upsert: true }
            );
            written += Number(result?.upsertedCount || 0) + Number(result?.modifiedCount || 0);
          }
          return { written, skipped: 0 };
        }

        try {
          const result = await collection.insertMany(docs, { ordered: false });
          const written = Number(result?.insertedCount || 0);
          return { written, skipped: Math.max(0, docs.length - written) };
        } catch (error) {
          const written = Number(error?.result?.nInserted || 0);
          const skipped = Math.max(0, docs.length - written);
          return { written, skipped };
        }
      },

      async close() {
        await client.close().catch(() => undefined);
      }
    };
  },

  async getRowCount(databaseConfig, collection, filter = {}) {
    const { MongoClient } = (await import("mongodb")).default;
    const client = new MongoClient(databaseConfig.connectionUrl);
    try {
      await client.connect();
      const db = client.db();
      const coll = db.collection(String(collection || ""));
      const count = await coll.countDocuments(filter);
      return count;
    } finally {
      await client.close().catch(() => undefined);
    }
  },

  async getPrimaryKeyForTable(databaseConfig, collection) {
    // MongoDB uses _id as the primary key by default
    return "_id";
  },

  async createTableFromSource(targetConfig, sourceConfig, collection) {
    // MongoDB is schema-less, so we just ensure the collection exists
    const { MongoClient } = (await import("mongodb")).default;
    const targetClient = new MongoClient(targetConfig.connectionUrl);
    
    try {
      await targetClient.connect();
      const db = targetClient.db();
      
      // Create collection if it doesn't exist by creating it explicitly
      // In MongoDB, collections are created automatically on first write,
      // but we can be explicit here
      const collections = await db.listCollections().toArray();
      const collectionNames = collections.map(c => c.name);
      
      if (!collectionNames.includes(String(collection || ""))) {
        // Create empty collection
        await db.createCollection(String(collection || ""));
      }
    } finally {
      await targetClient.close().catch(() => undefined);
    }
  }
};
