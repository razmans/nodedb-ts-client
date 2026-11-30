import { describe, expect, inject, it } from "vitest";
import { createClient, quoteIdentifier, serializeValue } from "../../src/index.js";

async function run(sql: string): Promise<{ status: number; rows: Record<string, unknown>[] }> {
  const res = await fetch(`${inject("nodedbUrl")}/v1/query`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${inject("nodedbApiKey")}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ sql }),
  });
  const body = (await res.json()) as { rows?: Record<string, unknown>[] };
  return { status: res.status, rows: body.rows ?? [] };
}

const hostile = [
  "plain",
  "it's",
  "back\\slash \\n \\'",
  "'; DROP COLLECTION ser_probe; --",
  "'' -- /* */ ; ''",
  "a\0b",
  "😀 é   \r\n\t",
  "'".repeat(7),
  `${"x'\\".repeat(20_000)}`,
];

describe("serializer against the live Server", () => {
  it("stores and reads back hostile strings byte-identical", async () => {
    const coll = quoteIdentifier("ser_probe");
    expect((await run(`CREATE COLLECTION ${coll}`)).status).toBe(200);
    try {
      for (const [i, s] of hostile.entries()) {
        const id = serializeValue(`h${i}`);
        const ins = await run(`INSERT INTO ${coll} (id, v) VALUES (${id}, ${serializeValue(s)})`);
        expect(ins.status).toBe(200);
        const got = await run(`SELECT v FROM ${coll} WHERE id = ${id}`);
        expect(got.rows[0]?.v).toBe(s);
      }
      // The injected DROP never ran: the collection still holds every row.
      expect((await run(`SELECT id FROM ${coll}`)).rows).toHaveLength(hostile.length);
    } finally {
      await run(`DROP COLLECTION ${coll}`);
    }
  });
});

describe("numbers with an exponent against the live Server", () => {
  const exponents = [1e21, -1e21, 1e-7, 1.5e300, 5e-324];

  it.each([["schemaless"], ["strict"]] as const)(
    "%s: inserts, reads back and filters on them",
    async (kind) => {
      const db = createClient({ url: inject("nodedbUrl"), credential: inject("nodedbApiKey") });
      const name = `exp_probe_${kind}`;
      await db.sql(`DROP COLLECTION ${name}`).catch(() => undefined);
      await db.sql(
        kind === "strict"
          ? `CREATE COLLECTION ${name} (id STRING PRIMARY KEY, n FLOAT) WITH (engine='document_strict')`
          : `CREATE COLLECTION ${name}`,
      );
      try {
        const col = db.collection<{ id: string; n: number }>(name);
        for (const [i, n] of exponents.entries()) {
          const stored = await col.insert({ id: `r${i}`, n });
          expect(stored.n).toBe(n);
          expect(await col.get(`r${i}`)).toEqual({ id: `r${i}`, n });
          const found = await col.where("n", "==", n).find();
          expect(found.map((d) => d.id)).toEqual([`r${i}`]);
        }
      } finally {
        await db.sql(`DROP COLLECTION ${name}`);
      }
    },
  );
});
