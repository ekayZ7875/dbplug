export function parseOutputMode(mode) {
  const value = String(mode || "text").toLowerCase();
  if (value !== "text" && value !== "json") {
    throw new Error("Invalid --format value. Use text or json.");
  }
  return value;
}

export function writeJson(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}
