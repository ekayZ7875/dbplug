import { loadConfig, createConnectionManager } from "dbplug";

const config = loadConfig();
export const db = createConnectionManager(config);
