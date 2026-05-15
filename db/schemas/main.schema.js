export default {
  models: {
    users: {
      fields: {
        id: { type: "uuid", primaryKey: true, nullable: false },
        email: { type: "string", nullable: false, unique: true },
        display_name: { type: "string", nullable: false },
        role: { type: "string", nullable: false },
        created_at: { type: "timestamp", nullable: false }
      }
    },
    projects: {
      fields: {
        id: { type: "uuid", primaryKey: true, nullable: false },
        owner_id: { type: "uuid", nullable: false },
        name: { type: "string", nullable: false },
        status: { type: "string", nullable: false },
        budget: { type: "number", nullable: true },
        created_at: { type: "timestamp", nullable: false }
      }
    },
    tasks: {
      fields: {
        id: { type: "uuid", primaryKey: true, nullable: false },
        project_id: { type: "uuid", nullable: false },
        assignee_id: { type: "uuid", nullable: true },
        title: { type: "string", nullable: false },
        priority: { type: "integer", nullable: false },
        due_at: { type: "timestamp", nullable: true },
        done: { type: "boolean", nullable: false }
      }
    },
    audit_logs: {
      fields: {
        id: { type: "uuid", primaryKey: true, nullable: false },
        actor_id: { type: "uuid", nullable: true },
        action: { type: "string", nullable: false },
        entity: { type: "string", nullable: false },
        entity_id: { type: "uuid", nullable: false },
        metadata: { type: "json", nullable: true },
        created_at: { type: "timestamp", nullable: false }
      }
    }
  }
};
