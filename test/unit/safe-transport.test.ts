import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AuthenticationError,
  ConnectionError,
  createClient,
  ProtocolError,
  QueryError,
  RateLimitError,
  ValidationError,
} from "../../src/index.js";
import { type FakeServer, json, startFakeServer } from "../support/fake-server.js";

let servers: FakeServer[] = [];
afterEach(async () => {
  await Promise.all(servers.map((s) => s.close()));
  servers = [];
  vi.restoreAllMocks();
});
async function fake(handler: Parameters<typeof startFakeServer>[0]): Promise<FakeServer> {
  const s = await startFakeServer(handler);
  servers.push(s);
  return s;
}
const ok = (res: Parameters<Parameters<typeof startFakeServer>[0]>[1]) =>
  json(res, 200, { status: "ok", rows: [{ x: 1 }] });

describe("secure connection", () => {
  it("refuses plain http to a remote host unless allowInsecure", () => {
    expect(() => createClient({ url: "http://db.example.com:6480", credential: "k" })).toThrow(
      ValidationError,
    );
    expect(() =>
      createClient({ url: "http://db.example.com:6480", credential: "k", allowInsecure: true }),
    ).not.toThrow();
  });

  it.each([
    "http://localhost:6480",
    "http://127.0.0.1:6480",
    "http://[::1]:6480",
    "https://db.example.com",
  ])("accepts %s", (url) => {
    expect(() => createClient({ url, credential: "k" })).not.toThrow();
  });

  it("rejects unparseable URLs and non-http schemes", () => {
    expect(() => createClient({ url: "nonsense", credential: "k" })).toThrow(ValidationError);
    expect(() => createClient({ url: "ftp://localhost", credential: "k" })).toThrow(
      ValidationError,
    );
  });

  it("rejects a redirect and never forwards Authorization", async () => {
    const target = await fake((_req, res) => ok(res));
    const origin = await fake((_req, res) => {
      res.writeHead(307, { location: `${target.url}/v1/query` });
      res.end();
    });
    const db = createClient({ url: origin.url, credential: "secret-token" });
    const err = await db.sql("SELECT 1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProtocolError);
    expect((err as ProtocolError).status).toBe(307);
    expect(target.requests).toHaveLength(0);
  });
});

describe("protocol", () => {
  it("always sends the v1 Accept header", async () => {
    const s = await fake((_req, res) => ok(res));
    await createClient({ url: s.url, credential: "k" }).sql("SELECT 1");
    expect(s.requests[0]?.headers.accept).toBe("application/vnd.nodedb.v1+json");
  });

  it("throws ProtocolError on a mismatched response Content-Type", async () => {
    const s = await fake((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html>captive portal</html>");
    });
    const err = await createClient({ url: s.url, credential: "k" })
      .sql("SELECT 1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProtocolError);
    expect((err as ProtocolError).status).toBe(200);
  });

  it("throws ProtocolError on a 2xx body that is not the expected shape", async () => {
    const s = await fake((_req, res) => json(res, 200, "not json"));
    await expect(createClient({ url: s.url, credential: "k" }).sql("SELECT 1")).rejects.toThrow(
      ProtocolError,
    );
  });
});

describe("typed errors", () => {
  it("maps 401 and 403 to AuthenticationError with status and Server message", async () => {
    for (const status of [401, 403]) {
      const s = await fake((_req, res) => json(res, status, { error: "invalid bearer token" }));
      const err = await createClient({ url: s.url, credential: "ndb_real_key" })
        .sql("SELECT 1")
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AuthenticationError);
      expect((err as AuthenticationError).status).toBe(status);
      expect((err as AuthenticationError).serverMessage).toBe("invalid bearer token");
      expect((err as Error).message).toMatch(new RegExp(`${status}.*invalid bearer token`));
    }
  });

  it("maps 429 to RateLimitError exposing the rate-limit headers as strings", async () => {
    const s = await fake((_req, res) =>
      json(
        res,
        429,
        { error: "rate limited" },
        {
          "retry-after": "7",
          "x-ratelimit-limit": "100",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "18446744073709551615",
        },
      ),
    );
    const err = await createClient({ url: s.url, credential: "k" })
      .sql("SELECT 1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    const e = err as RateLimitError;
    expect(e.status).toBe(429);
    expect(e.serverMessage).toBe("rate limited");
    expect(e.retryAfterSeconds).toBe(7);
    expect(e.rateLimit).toEqual({
      limit: "100",
      remaining: "0",
      reset: "18446744073709551615",
    });
    expect(s.requests).toHaveLength(1); // no automatic retry
  });

  it("maps 401, 403 and 429 from a gateway without the NodeDB media type, keeping the rate-limit data", async () => {
    for (const status of [401, 403, 429]) {
      const s = await fake((_req, res) => {
        res.writeHead(status, {
          "content-type": "text/html",
          "retry-after": "9",
          "x-ratelimit-remaining": "0",
        });
        res.end("<html>gateway says no, token=ndb_real_key</html>");
      });
      const err = await createClient({ url: s.url, credential: "ndb_real_key" })
        .sql("SELECT 1")
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(status === 429 ? RateLimitError : AuthenticationError);
      const e = err as AuthenticationError | RateLimitError;
      expect(e.status).toBe(status);
      expect(e.serverMessage).toContain("gateway says no");
      expect(e.serverMessage).not.toContain("ndb_real_key");
      expect(e.message).not.toContain("ndb_real_key");
      if (e instanceof RateLimitError) {
        expect(e.retryAfterSeconds).toBe(9);
        expect(e.rateLimit).toEqual({ remaining: "0" });
      }
    }
  });

  it("still maps a non-NodeDB 5xx, 4xx other than those three, and 2xx to ProtocolError", async () => {
    for (const status of [200, 404, 502, 503]) {
      const s = await fake((_req, res) => {
        res.writeHead(status, { "content-type": "text/html" });
        res.end("<html>proxy</html>");
      });
      const err = await createClient({ url: s.url, credential: "k" })
        .sql("SELECT 1")
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProtocolError);
      expect((err as ProtocolError).status).toBe(status);
    }
  });

  it("maps other failures to QueryError, including plain-text bodies and the Server code", async () => {
    const a = await fake((_req, res) =>
      json(res, 400, { error: "parse error: bad", code: "NDB-5001" }),
    );
    const e1 = await createClient({ url: a.url, credential: "k" })
      .sql("SELEC")
      .catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(QueryError);
    expect((e1 as QueryError).code).toBe("NDB-5001");
    expect((e1 as QueryError).serverMessage).toBe("parse error: bad");

    const b = await fake((_req, res) => json(res, 422, "missing field `sql`"));
    const e2 = await createClient({ url: b.url, credential: "k" })
      .sql("x")
      .catch((e: unknown) => e);
    expect(e2).toBeInstanceOf(QueryError);
    expect((e2 as QueryError).status).toBe(422);
    expect((e2 as QueryError).serverMessage).toBe("missing field `sql`");
  });

  it("does not retry a 5xx", async () => {
    const s = await fake((_req, res) => json(res, 503, { error: "overloaded" }));
    await expect(createClient({ url: s.url, credential: "k" }).sql("SELECT 1")).rejects.toThrow(
      QueryError,
    );
    expect(s.requests).toHaveLength(1);
  });

  it("maps a refused connection to ConnectionError", async () => {
    const s = await startFakeServer((_r, res) => ok(res));
    const url = s.url;
    await s.close();
    const err = await createClient({ url, credential: "k" })
      .sql("SELECT 1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectionError);
    expect((err as ConnectionError).reason).toBe("network");
    expect((err as ConnectionError).status).toBeUndefined();
  });
});

describe("timeouts and cancellation", () => {
  const slow = (_req: unknown, res: Parameters<Parameters<typeof startFakeServer>[0]>[1]) => {
    setTimeout(() => ok(res), 2000).unref();
  };

  it("fails with ConnectionError(timeout) after the client's timeoutMs", async () => {
    const s = await fake(slow);
    const err = await createClient({ url: s.url, credential: "k", timeoutMs: 100 })
      .sql("SELECT 1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectionError);
    expect((err as ConnectionError).reason).toBe("timeout");
  });

  it("honours a per-call AbortSignal", async () => {
    const s = await fake(slow);
    const db = createClient({ url: s.url, credential: "k" });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const err = await db.sql("SELECT 1", { signal: controller.signal }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectionError);
    expect((err as ConnectionError).reason).toBe("aborted");
  });

  it("rejects an already-aborted signal without sending", async () => {
    const s = await fake((_r, res) => ok(res));
    const controller = new AbortController();
    controller.abort();
    await expect(
      createClient({ url: s.url, credential: "k" }).sql("SELECT 1", { signal: controller.signal }),
    ).rejects.toThrow(ConnectionError);
    expect(s.requests).toHaveLength(0);
  });

  it("rejects an invalid timeoutMs", () => {
    expect(() => createClient({ url: "http://localhost", credential: "k", timeoutMs: 0 })).toThrow(
      ValidationError,
    );
  });
});

describe("sensitive data", () => {
  const SQL = "SELECT secret_column FROM vault";

  it("keeps the Credential out of errors even when the Server echoes it", async () => {
    const s = await fake((_req, res) => json(res, 401, { error: "bad token ndb_supersecret" }));
    const err = (await createClient({ url: s.url, credential: "ndb_supersecret" })
      .sql(SQL)
      .catch((e: unknown) => e)) as AuthenticationError;
    const dump = `${err.message}${err.serverMessage}${err.stack}${JSON.stringify(err)}`;
    expect(dump).not.toContain("ndb_supersecret");
    expect(dump).not.toContain("Bearer");
    expect(dump).not.toContain("secret_column");
    expect(err.sql).toBeUndefined();
  });

  it("includes the SQL only with debug: true", async () => {
    const s = await fake((_req, res) => json(res, 400, { error: "nope" }));
    const err = (await createClient({ url: s.url, credential: "k", debug: true })
      .sql(SQL)
      .catch((e: unknown) => e)) as QueryError;
    expect(err.sql).toBe(SQL);
  });

  it("logs nothing", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const s = await fake((_req, res) => json(res, 500, { error: "boom" }));
    await createClient({ url: s.url, credential: "k", debug: true })
      .sql(SQL)
      .catch(() => {});
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
