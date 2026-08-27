/**
 * Connection configuration.
 *
 * Every credential is read from the environment. Nothing is defaulted to a
 * real value and nothing is committed to the repository — see `.env.example`
 * for the shape and `README.md` for how to obtain the values from CognoDB.
 *
 * This module is server-only. It is never imported from a Client Component,
 * so the password cannot leak into the browser bundle.
 */

export type DbConfig = {
  uri: string;
  user: string;
  password: string;
  database?: string;
};

export class ConfigError extends Error {
  readonly missing: string[];

  constructor(missing: string[]) {
    super(
      `Missing required environment variable(s): ${missing.join(", ")}. ` +
        `Copy .env.example to .env.local and fill in your CognoDB connection details.`,
    );
    this.name = "ConfigError";
    this.missing = missing;
  }
}

/**
 * Reads and validates the CognoDB connection settings.
 *
 * Throws `ConfigError` rather than returning a half-built config, so a
 * misconfigured deployment fails with an actionable message instead of a
 * confusing authentication error several layers down.
 */
export function readDbConfig(): DbConfig {
  const uri = process.env.COGNODB_URI?.trim();
  const user = process.env.COGNODB_USER?.trim() || "cognodb";
  const password = process.env.COGNODB_PASSWORD;
  const database = process.env.COGNODB_DATABASE?.trim() || undefined;

  const missing: string[] = [];
  if (!uri) missing.push("COGNODB_URI");
  if (!password) missing.push("COGNODB_PASSWORD");
  if (missing.length > 0) throw new ConfigError(missing);

  return { uri: uri!, user, password: password!, database };
}

/** True when the connection settings are present, without throwing. */
export function isDbConfigured(): boolean {
  try {
    readDbConfig();
    return true;
  } catch {
    return false;
  }
}
