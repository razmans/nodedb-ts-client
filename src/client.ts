import { createFetchTransport, type Transport } from "./transport.js";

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
}

export interface SqlOptions {
  /** Overrides the client's default Database for this call. */
  database?: string;
  readConsistency?: ReadConsistency;
}

export interface Client {
  /** Runs Raw SQL as-is and returns the rows the Server sends back. */
  sql<T = Record<string, unknown>>(sql: string, options?: SqlOptions): Promise<T[]>;
}

function errorMessage(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      parsed &&
      typeof parsed === "object" &&
      "error" in parsed &&
      typeof parsed.error === "string"
    ) {
      return parsed.error;
    }
  } catch {
    // not JSON: fall through to the raw text
  }
  return body;
}

export function createClient(options: ClientOptions): Client {
  const transport = options.transport ?? createFetchTransport();
  const endpoint = `${options.url.replace(/\/+$/, "")}/v1/query`;

  return {
    async sql<T = Record<string, unknown>>(
      sql: string,
      callOptions: SqlOptions = {},
    ): Promise<T[]> {
      const token =
        typeof options.credential === "function" ? await options.credential() : options.credential;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      };
      const database = callOptions.database ?? options.database;
      if (database !== undefined) headers["X-NodeDB-Database"] = database;

      const payload: { sql: string; read_consistency?: ReadConsistency } = { sql };
      if (callOptions.readConsistency !== undefined)
        payload.read_consistency = callOptions.readConsistency;

      const res = await transport.send({
        url: endpoint,
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`NodeDB request failed (${res.status}): ${errorMessage(res.body)}`);
      }
      return (JSON.parse(res.body) as { rows: T[] }).rows;
    },
  };
}
