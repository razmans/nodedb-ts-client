import { describe, expect, inject, it } from "vitest";
import { AuthenticationError, ConnectionError, createClient, QueryError } from "../../src/index.js";

const url = () => inject("nodedbUrl");
const key = () => inject("nodedbApiKey");

describe("typed errors against a live Server", () => {
  it("accepts the live Server's v1 Content-Type and Accept handshake", async () => {
    const rows = await createClient({ url: url(), credential: key() }).sql("SELECT 1 AS x");
    expect(rows).toEqual([{ x: 1 }]);
  });

  it("throws AuthenticationError for an invalid Credential", async () => {
    const err = await createClient({ url: url(), credential: "ndb_not_a_real_key" })
      .sql("SELECT 1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AuthenticationError);
    expect((err as AuthenticationError).status).toBe(401);
    expect((err as AuthenticationError).serverMessage).toMatch(/token/i);
    expect(JSON.stringify(err)).not.toContain("ndb_not_a_real_key");
  });

  it("throws QueryError with status and Server message for bad SQL and unknown Collections", async () => {
    const db = createClient({ url: url(), credential: key() });
    const syntax = (await db.sql("SELEC 1").catch((e: unknown) => e)) as QueryError;
    expect(syntax).toBeInstanceOf(QueryError);
    expect(syntax.status).toBe(400);
    expect(syntax.serverMessage).toMatch(/parse error/);
    expect(syntax.sql).toBeUndefined();

    const missing = (await db
      .sql("SELECT * FROM nope_missing")
      .catch((e: unknown) => e)) as QueryError;
    expect(missing).toBeInstanceOf(QueryError);
    expect(missing.status).toBe(404);
  });

  it("attaches the SQL only with debug", async () => {
    const db = createClient({ url: url(), credential: key(), debug: true });
    const err = (await db.sql("SELEC 1").catch((e: unknown) => e)) as QueryError;
    expect(err.sql).toBe("SELEC 1");
  });

  it("throws ConnectionError when nothing listens", async () => {
    const err = await createClient({ url: "http://127.0.0.1:1", credential: key() })
      .sql("SELECT 1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectionError);
  });
});
