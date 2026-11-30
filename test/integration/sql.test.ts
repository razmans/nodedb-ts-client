import { randomUUID } from "node:crypto";
import { describe, expect, inject, it } from "vitest";
import { createClient } from "../../src/index.js";

const url = () => inject("nodedbUrl");
const key = () => inject("nodedbApiKey");
const uniqueName = (prefix: string) => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;

describe("sql() against a live Server", () => {
  it("returns typed rows for a SELECT", async () => {
    const db = createClient({ url: url(), credential: key() });
    const rows = await db.sql<{ x: number; y: string }>("SELECT 1 AS x, 'a' AS y");
    expect(rows).toEqual([{ x: 1, y: "a" }]);
    expect(rows[0]?.x).toBe(1);
  });

  it("round-trips a created Collection", async () => {
    const db = createClient({ url: url(), credential: key() });
    const name = uniqueName("raw");
    await db.sql(
      `CREATE COLLECTION ${name} (id STRING PRIMARY KEY, n INT) WITH (engine='document_strict')`,
    );
    await db.sql(`INSERT INTO ${name} (id, n) VALUES ('a', 1)`);
    const rows = await db.sql<{ id: string; n: number }>(`SELECT id, n FROM ${name}`);
    expect(rows).toEqual([{ id: "a", n: 1 }]);
  });

  it("calls a sync or async Credential function on every request", async () => {
    let calls = 0;
    const sync = createClient({
      url: url(),
      credential: () => {
        calls++;
        return key();
      },
    });
    await sync.sql("SELECT 1 AS x");
    await sync.sql("SELECT 1 AS x");
    expect(calls).toBe(2);

    let asyncCalls = 0;
    const asyncClient = createClient({
      url: url(),
      credential: async () => {
        asyncCalls++;
        return key();
      },
    });
    await asyncClient.sql("SELECT 1 AS x");
    await asyncClient.sql("SELECT 1 AS x");
    expect(asyncCalls).toBe(2);
  });

  it("routes by client default Database and per-call override", async () => {
    const admin = createClient({ url: url(), credential: key() });
    const other = uniqueName("db");
    await admin.sql(`CREATE DATABASE ${other}`);
    const name = uniqueName("scoped");
    const inOther = createClient({ url: url(), credential: key(), database: other });
    await inOther.sql(
      `CREATE COLLECTION ${name} (id STRING PRIMARY KEY) WITH (engine='document_strict')`,
    );

    // Default Database applies.
    expect(await inOther.sql(`SELECT * FROM ${name}`)).toEqual([]);
    // Per-call override reaches the Server: the Collection is absent in "default".
    await expect(inOther.sql(`SELECT * FROM ${name}`, { database: "default" })).rejects.toThrow(
      /does not exist/,
    );
    // And an override back into the other Database works from a default client.
    expect(await admin.sql(`SELECT * FROM ${name}`, { database: other })).toEqual([]);
    await expect(admin.sql(`SELECT * FROM ${name}`)).rejects.toThrow(/does not exist/);
  });

  it("accepts read_consistency", async () => {
    const db = createClient({ url: url(), credential: key() });
    for (const readConsistency of ["strong", "eventual", "bounded_staleness:5"] as const) {
      expect(await db.sql<{ x: number }>("SELECT 1 AS x", { readConsistency })).toEqual([{ x: 1 }]);
    }
  });
});
