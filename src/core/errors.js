export class DBPlugError extends Error {
  constructor(code, message, suggestion) {
    super(message);
    this.name = "dbplugError";
    this.code = code;
    this.suggestion = suggestion;
  }
}

export function wrapError(error, fallbackCode = "UNKNOWN_ERROR") {
  if (error instanceof DBPlugError) {
    return error;
  }

  return new DBPlugError(
    fallbackCode,
    error?.message || "Unexpected error",
    "Re-run with valid config and environment variables."
  );
}
