/**
 * Error taxonomy shared by the data layer and the API routes.
 *
 * The point of these classes is that a route handler can map a failure to the
 * right HTTP status and a user-facing message without inspecting driver
 * internals, and the UI can render a specific empty/error state rather than a
 * generic "something went wrong".
 */

export type AppErrorKind =
  | "not_configured"
  | "unavailable"
  | "unauthorized"
  | "timeout"
  | "bad_request"
  | "not_found"
  | "query_failed";

/**
 * Kinds whose hint describes *server configuration* rather than something the
 * person reading it can do.
 *
 * "Set COGNODB_URI and COGNODB_PASSWORD in the environment" is exactly what an
 * operator needs and exactly what a visitor to a public deployment cannot act
 * on — it names internal environment variables to an audience that has no
 * business seeing them. These hints stay in the logs and in development, and
 * are withheld from production responses.
 */
const OPERATOR_ONLY_HINTS = new Set<AppErrorKind>(["not_configured", "unauthorized"]);

export class AppError extends Error {
  readonly kind: AppErrorKind;
  readonly status: number;
  /** Safe to show a non-technical user. */
  readonly userMessage: string;
  /** What the operator should do about it, when there is something to do. */
  readonly hint?: string;

  constructor(
    kind: AppErrorKind,
    status: number,
    userMessage: string,
    opts: { hint?: string; cause?: unknown } = {},
  ) {
    super(userMessage, { cause: opts.cause });
    this.name = "AppError";
    this.kind = kind;
    this.status = status;
    this.userMessage = userMessage;
    this.hint = opts.hint;
  }

  /**
   * The hint as it may be shown to whoever triggered the error.
   *
   * `hint` itself is always the full operator-facing text, so logging keeps
   * the detail; only what crosses the wire in production is trimmed.
   */
  get publicHint(): string | undefined {
    if (process.env.NODE_ENV === "production" && OPERATOR_ONLY_HINTS.has(this.kind)) {
      return undefined;
    }
    return this.hint;
  }

  static notConfigured(cause?: unknown) {
    return new AppError(
      "not_configured",
      503,
      "The application is not connected to a database yet.",
      {
        hint: "Set COGNODB_URI and COGNODB_PASSWORD in the environment, then restart.",
        cause,
      },
    );
  }

  static unavailable(cause?: unknown) {
    return new AppError(
      "unavailable",
      503,
      "Can't reach the graph database right now.",
      {
        hint: "The CognoDB instance may be paused, restarting, or unreachable from here. Try again in a moment.",
        cause,
      },
    );
  }

  static unauthorized(cause?: unknown) {
    return new AppError(
      "unauthorized",
      503,
      "The database rejected our credentials.",
      { hint: "Check COGNODB_USER and COGNODB_PASSWORD.", cause },
    );
  }

  static timeout(cause?: unknown, hint?: string) {
    return new AppError("timeout", 504, "That query took too long to finish.", {
      hint: hint ?? "Try a narrower search, or a smaller maximum path length.",
      cause,
    });
  }

  static badRequest(message: string) {
    return new AppError("bad_request", 400, message);
  }

  static notFound(message: string) {
    return new AppError("not_found", 404, message);
  }

  static queryFailed(cause?: unknown) {
    return new AppError("query_failed", 500, "That query failed to run.", {
      cause,
    });
  }
}

/**
 * Translates a driver-level failure into an `AppError`.
 *
 * The Neo4j driver signals connectivity problems through `code` strings and,
 * for lower-level socket failures, through Node's `errno`-style codes on the
 * cause chain. We match on both so that a genuinely unreachable database is
 * never reported to the user as an internal server error.
 */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;

  const code = extractCode(err);
  const message = err instanceof Error ? err.message : String(err);

  if (code === "Neo.ClientError.Security.Unauthorized" || code === "Neo.ClientError.Security.AuthenticationRateLimit") {
    return AppError.unauthorized(err);
  }
  if (
    code === "ServiceUnavailable" ||
    code === "SessionExpired" ||
    code === "Neo.TransientError.General.DatabaseUnavailable" ||
    /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT/.test(message)
  ) {
    return AppError.unavailable(err);
  }
  if (code === "Neo.ClientError.Transaction.TransactionTimedOut" || /timed out/i.test(message)) {
    return AppError.timeout(err);
  }

  return AppError.queryFailed(err);
}

function extractCode(err: unknown): string | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (typeof current === "object" && current !== null && "code" in current) {
      const code = (current as { code?: unknown }).code;
      if (typeof code === "string") return code;
    }
    current = (current as { cause?: unknown })?.cause;
  }
  return undefined;
}
