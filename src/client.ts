import {
  type AnyDocument,
  type Collection,
  type CollectionOptions,
  createCollection,
  type DocumentId,
} from "./collection.js";
import {
  AuthenticationError,
  ConnectionError,
  NodeDbError,
  type NodeDbErrorInit,
  ProtocolError,
  QueryError,
  RateLimitError,
  type RateLimitInfo,
  ValidationError,
} from "./errors.js";
import { createFetchTransport, type Transport, type TransportResponse } from "./transport.js";

const ACCEPT = "application/vnd.nodedb.v1+json";
const DEFAULT_TIMEOUT_MS = 30_000;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A token, or a sync/async function returning one. Functions are called on every request and never cached. */
export type Credential = string | (() => string | Promise<string>);

export type ReadConsistency = "strong" | "eventual" | `bounded_staleness:${number}`;

export interface ClientOptions {
  /** Base URL of the Server, e.g. `https://db.example.com:6480`. */
  url: string;
  credential: Credential;
  /** Default Database for every request (sent as `X-NodeDB-Database`). */
  database?: string;
  /** Replaces the default fetch-based Transport. */
  transport?: Transport;
  /** Allow plain `http://` to hosts other than localhost, 127.0.0.1 and ::1. Off by default. */
  allowInsecure?: boolean;
  /** Per-request timeout in milliseconds. Default 30000. */
  timeoutMs?: number;
  /** Attach the failing Raw SQL to thrown errors as `sql`. Off by default; the SQL may hold sensitive values. */
  debug?: boolean;
}

export interface SqlOptions {
  /** Overrides the client's default Database for this call. */
  database?: string;
  readConsistency?: ReadConsistency;
  /** Cancels this call; it then fails with a `ConnectionError` whose `reason` is `"aborted"`. */
  signal?: AbortSignal;
}

export interface Client {
  /** Runs Raw SQL as-is and returns the rows the Server sends back. */
  sql<T = Record<string, unknown>>(sql: string, options?: SqlOptions): Promise<T[]>;
  /**
   * A typed handle on a Collection. `T` is the Document type and must have an `id`. Pass
   * `G = true` with `{ generatedId: true }` when the Server generates ids, so `insert` may omit it.
   */
  collection<T extends { id: DocumentId } = AnyDocument, G extends boolean = false>(
    name: string,
    options?: CollectionOptions<G>,
  ): Collection<T, G>;
}

function parseErrorBody(body: string): { message: string; code?: string } {
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === "object" && "error" in parsed) {
      const { error, code } = parsed as { error: unknown; code?: unknown };
      if (typeof error === "string") {
        return typeof code === "string" ? { message: error, code } : { message: error };
      }
    }
  } catch {
    // not JSON: fall through to the raw text
  }
  return { message: body };
}

function validateUrl(url: string, allowInsecure: boolean): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ValidationError("Invalid Server url");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ValidationError(`Unsupported url scheme "${parsed.protocol}"; use https or http`);
  }
  if (parsed.protocol === "http:" && !allowInsecure && !LOCAL_HOSTS.has(parsed.hostname)) {
    throw new ValidationError(
      `Refusing plain http to ${parsed.hostname}: the Credential would travel unencrypted. Use https, or pass allowInsecure: true.`,
    );
  }
  return parsed;
}

function mediaType(contentType: string | undefined): string {
  return (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

export function createClient(options: ClientOptions): Client {
  const base = validateUrl(options.url, options.allowInsecure === true);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!(timeoutMs > 0) || !Number.isFinite(timeoutMs)) {
    throw new ValidationError("timeoutMs must be a positive, finite number of milliseconds");
  }
  const transport = options.transport ?? createFetchTransport();
  const endpoint = `${base.origin}${base.pathname.replace(/\/+$/, "")}/v1/query`;

  const client: Client = {
    async sql<T = Record<string, unknown>>(
      sql: string,
      callOptions: SqlOptions = {},
    ): Promise<T[]> {
      const token =
        typeof options.credential === "function" ? await options.credential() : options.credential;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: ACCEPT,
      };
      const database = callOptions.database ?? options.database;
      if (database !== undefined) headers["X-NodeDB-Database"] = database;

      const payload: { sql: string; read_consistency?: ReadConsistency } = { sql };
      if (callOptions.readConsistency !== undefined)
        payload.read_consistency = callOptions.readConsistency;

      const failure: NodeDbErrorInit = options.debug ? { sql } : {};
      const redact = (text: string) =>
        token.length > 0 ? text.split(token).join("[REDACTED]") : text;

      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = callOptions.signal ? AbortSignal.any([callOptions.signal, timeout]) : timeout;

      let res: TransportResponse;
      try {
        signal.throwIfAborted();
        res = await transport.send({
          url: endpoint,
          method: "POST",
          headers,
          body: JSON.stringify(payload),
          signal,
        });
      } catch (cause) {
        if (cause instanceof NodeDbError) throw cause;
        if (callOptions.signal?.aborted) {
          throw new ConnectionError("NodeDB request was aborted", {
            ...failure,
            reason: "aborted",
            cause,
          });
        }
        if (timeout.aborted) {
          throw new ConnectionError(`NodeDB request timed out after ${timeoutMs} ms`, {
            ...failure,
            reason: "timeout",
            cause,
          });
        }
        throw new ConnectionError("Could not reach the NodeDB Server", {
          ...failure,
          reason: "network",
          cause,
        });
      }

      const { status } = res;
      if (status >= 300 && status < 400) {
        throw new ProtocolError(
          `NodeDB responded with a redirect (${status}); redirects are rejected so the Credential is never forwarded`,
          { ...failure, status },
        );
      }
      if (res.headers && mediaType(res.headers["content-type"]) !== ACCEPT) {
        throw new ProtocolError(
          `NodeDB response (${status}) has unexpected Content-Type "${res.headers["content-type"] ?? ""}"; expected ${ACCEPT}`,
          { ...failure, status, serverMessage: redact(res.body.slice(0, 500)) },
        );
      }

      if (status >= 200 && status < 300) {
        try {
          const parsed = JSON.parse(res.body) as { rows?: unknown };
          if (Array.isArray(parsed.rows)) return parsed.rows as T[];
        } catch {
          // fall through to the ProtocolError below
        }
        throw new ProtocolError(`NodeDB response (${status}) is not a { rows } body`, {
          ...failure,
          status,
        });
      }

      const parsedError = parseErrorBody(res.body);
      const serverMessage = redact(parsedError.message);
      const init: NodeDbErrorInit = {
        ...failure,
        status,
        serverMessage,
        ...(parsedError.code === undefined ? {} : { code: parsedError.code }),
      };
      const message = `NodeDB request failed (${status}): ${serverMessage}`;
      if (status === 401 || status === 403) throw new AuthenticationError(message, init);
      if (status === 429) {
        const h = res.headers ?? {};
        const retryAfter = Number(h["retry-after"]);
        const rateLimit: RateLimitInfo = {};
        if (h["x-ratelimit-limit"] !== undefined) rateLimit.limit = h["x-ratelimit-limit"];
        if (h["x-ratelimit-remaining"] !== undefined)
          rateLimit.remaining = h["x-ratelimit-remaining"];
        if (h["x-ratelimit-reset"] !== undefined) rateLimit.reset = h["x-ratelimit-reset"];
        throw new RateLimitError(message, {
          ...init,
          rateLimit,
          ...(h["retry-after"] !== undefined && Number.isFinite(retryAfter)
            ? { retryAfterSeconds: retryAfter }
            : {}),
        });
      }
      throw new QueryError(message, init);
    },
    collection<T extends { id: DocumentId } = AnyDocument, G extends boolean = false>(
      name: string,
      _options?: CollectionOptions<G>,
    ): Collection<T, G> {
      return createCollection<T, G>(name, (statement, callOptions) =>
        client.sql<Record<string, unknown>>(statement, callOptions),
      );
    },
  };
  return client;
}
