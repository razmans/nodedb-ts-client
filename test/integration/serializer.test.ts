import { describe, expect, inject, it } from "vitest";
import { quoteIdentifier, serializeValue } from "../../src/index.js";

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
