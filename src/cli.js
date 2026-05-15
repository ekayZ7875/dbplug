import { Command } from "commander";
import { initCommand } from "./commands/init.js";
import { addCommand } from "./commands/add.js";
import { configCommand } from "./commands/config.js";
import { connectTestCommand } from "./commands/connect-test.js";
import { generateSchemaCommand } from "./commands/generate-schema.js";
import { introspectCommand } from "./commands/introspect.js";
import { doctorCommand } from "./commands/doctor.js";
import { migrationCreateCommand } from "./commands/migration-create.js";
import { migrationUpCommand } from "./commands/migration-up.js";
import { migrationDownCommand } from "./commands/migration-down.js";
import { migrationStatusCommand } from "./commands/migration-status.js";
import { seedCreateCommand } from "./commands/seed-create.js";
import { seedRunCommand } from "./commands/seed-run.js";
import { seedStatusCommand } from "./commands/seed-status.js";
import { seedResetCommand } from "./commands/seed-reset.js";
import { dataMigrateCommand } from "./commands/data-migrate.js";

export async function runCli(argv = process.argv) {
  const program = new Command();

  program
    .name("dbplug")
    .description("Databases as Packages")
    .version("0.1.0");

  program
    .command("init")
    .description("Initialize dbplug in the current project")
    .option("--js", "Generate JavaScript runtime files")
    .option("--ts", "Generate TypeScript runtime files")
    .option("--db <database>", "Default database (mongodb, postgresql, mysql)")
    .option("--alias <alias>", "Default database alias", "main")
    .action(async (options) => initCommand(options));

  program
    .command("add <database>")
    .description("Add a new database config (mongodb, postgresql, mysql)")
    .option("--alias <alias>", "Database alias", "main")
    .action(async (database, options) => addCommand(database, options));

  program
    .command("install <database>")
    .description("Alias for add")
    .option("--alias <alias>", "Database alias", "main")
    .action(async (database, options) => addCommand(database, options));

  program
    .command("config")
    .description("Read or update dbplug config")
    .option("--show", "Print current config")
    .option("--env <profile>", "Environment profile (local, staging, production)")
    .action(async (options) => configCommand(options));

  const connectCmd = program.command("connect").description("Database connection helpers");

  connectCmd
    .command("test")
    .description("Test all configured database connections")
    .option("--env <profile>", "Environment profile (local, staging, production)")
    .action(async (options) => connectTestCommand(options));

  const generateCmd = program.command("generate").description("Code generation");

  generateCmd
    .command("schema")
    .description("Generate schema placeholders")
    .option("--db <alias>", "Target database alias")
    .action(async (options) => generateSchemaCommand(options));

  program
    .command("introspect")
    .description("Introspect configured database schema")
    .option("--db <alias>", "Target database alias")
    .option("--env <profile>", "Environment profile (local, staging, production)")
    .option("--format <mode>", "Output format: json, markdown, both", "json")
    .option("--diff", "Generate schema diff against local schema file")
    .action(async (options) => introspectCommand(options));

  program
    .command("doctor")
    .description("Run health and diagnostics checks")
    .option("--env <profile>", "Environment profile (local, staging, production)", "local")
    .action(async (options) => doctorCommand(options));

  const migrationCmd = program.command("migration").description("Migration engine");

  migrationCmd
    .command("create <name>")
    .description("Create a migration from schema diff")
    .option("--db <alias>", "Target database alias")
    .option("--env <profile>", "Environment profile (local, staging, production)")
    .action(async (name, options) => migrationCreateCommand(name, options));

  migrationCmd
    .command("up")
    .description("Run pending migrations (dry-run by default)")
    .option("--db <alias>", "Target database alias")
    .option("--env <profile>", "Environment profile (local, staging, production)")
    .option("--count <n>", "Number of migrations to process")
    .option("--apply", "Execute migrations and persist state")
    .option("--force", "Proceed even if preflight drift is detected")
    .option("--yes", "Skip destructive operation confirmation prompt")
    .option("--lock-timeout <ms>", "Migration lock timeout in milliseconds", "30000")
    .action(async (options) => migrationUpCommand(options));

  migrationCmd
    .command("down")
    .description("Roll back applied migrations (dry-run by default)")
    .option("--db <alias>", "Target database alias")
    .option("--env <profile>", "Environment profile (local, staging, production)")
    .option("--count <n>", "Number of migrations to roll back", "1")
    .option("--apply", "Execute rollback and persist state")
    .option("--force", "Proceed even if preflight drift is detected")
    .option("--yes", "Skip destructive operation confirmation prompt")
    .option("--lock-timeout <ms>", "Migration lock timeout in milliseconds", "30000")
    .action(async (options) => migrationDownCommand(options));

  migrationCmd
    .command("status")
    .description("Show migration status")
    .option("--db <alias>", "Target database alias")
    .option("--env <profile>", "Environment profile (local, staging, production)")
    .action(async (options) => migrationStatusCommand(options));

  const seedCmd = program.command("seed").description("Seed data workflow");

  seedCmd
    .command("create <name>")
    .description("Create a seed template")
    .option("--db <alias>", "Target database alias")
    .option("--env <profile>", "Environment profile (local, staging, production)")
    .option("--format <mode>", "Output format: text, json", "text")
    .action(async (name, options) => seedCreateCommand(name, options));

  seedCmd
    .command("run")
    .description("Run pending seeds (dry-run by default)")
    .option("--db <alias>", "Target database alias")
    .option("--env <profile>", "Environment profile (local, staging, production)")
    .option("--apply", "Execute seed operations and persist state")
    .option("--format <mode>", "Output format: text, json", "text")
    .action(async (options) => seedRunCommand(options));

  seedCmd
    .command("status")
    .description("Show seed status")
    .option("--db <alias>", "Target database alias")
    .option("--env <profile>", "Environment profile (local, staging, production)")
    .option("--format <mode>", "Output format: text, json", "text")
    .action(async (options) => seedStatusCommand(options));

  seedCmd
    .command("reset")
    .description("Reset seed history only (dry-run by default)")
    .option("--db <alias>", "Target database alias")
    .option("--env <profile>", "Environment profile (local, staging, production)")
    .option("--apply", "Clear seed history state")
    .option("--format <mode>", "Output format: text, json", "text")
    .action(async (options) => seedResetCommand(options));

  program
    .command("migrate")
    .description("Migrate data between configured databases")
    .option("--env <profile>", "Environment profile (local, staging, production)")
    .option("--source <alias>", "Source database alias")
    .option("--target <alias>", "Target database alias")
    .option("--tables <list>", "Comma-separated list of tables to migrate")
    .option("--batch-size <n>", "Batch size for reads", "500")
    .option("--conflict <strategy>", "Conflict strategy: skip|replace", "skip")
    .option("--preserve-ids <bool>", "Preserve source primary keys (true|false)", "true")
    .option("--where <filter>", "SQL WHERE clause to filter rows (e.g. \"status='active'\")")
    .option("--apply", "Apply writes to target (default is dry-run)")
    .option("--resume", "Resume from saved state for source-target run")
    .option("--run-id <id>", "Explicit run id for resume or grouping")
    .option("--parallel", "Migrate multiple tables in parallel")
    .option("--verify", "Verify row counts match before/after")
    .action(async (options) => dataMigrateCommand(options));

  await program.parseAsync(argv);
}
