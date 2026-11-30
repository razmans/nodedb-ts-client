import { randomUUID } from "node:crypto";
import { describe, expect, inject, it } from "vitest";
import { createClient } from "../../src/index.js";

// Repeatable record of the Server facts documented in docs/server-facts.md.
// Each test pins what the pinned image (farhansyah/nodedb:0.6.2) actually does.

const db = () => createClient({ url: inject("nodedbUrl"), credential: inject("nodedbApiKey") });
const uniqueName = (prefix: string) => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const schemaless = async (prefix: string) => {
  const name = uniqueName(prefix);
  await db().sql(`CREATE COLLECTION ${name}`);
  return name;
};
const strict = async (prefix: string, columns = "id TEXT PRIMARY KEY, name TEXT, n INT") => {
  const name = uniqueName(prefix);
  await db().sql(`CREATE COLLECTION ${name} (${columns}) WITH (engine='document_strict')`);
  return name;
};

describe("RETURNING", () => {
  it("works for INSERT, UPDATE and DELETE on a schemaless Collection", async () => {
    const c = await schemaless("ret_sl");
    expect(await db().sql(`INSERT INTO ${c} (id, name) VALUES ('a', 'x') RETURNING *`)).toEqual([
      { id: "a", name: "x" },
    ]);
    expect(
      await db().sql(`INSERT INTO ${c} (id, name) VALUES ('b', 'x') RETURNING id, name`),
    ).toEqual([{ id: "b", name: "x" }]);
    expect(await db().sql(`UPDATE ${c} SET name = 'y' WHERE id = 'a' RETURNING *`)).toEqual([
      { id: "a", name: "y" },
    ]);
    expect(await db().sql(`DELETE FROM ${c} WHERE id = 'a' RETURNING *`)).toEqual([
      { id: "a", name: "y" },
    ]);
  });

  it("works for INSERT, UPDATE and DELETE on a strict Collection", async () => {
    const c = await strict("ret_st");
    expect(
      await db().sql(`INSERT INTO ${c} (id, name, n) VALUES ('a', 'x', 1) RETURNING *`),
    ).toEqual([{ id: "a", name: "x", n: 1 }]);
    expect(await db().sql(`UPDATE ${c} SET n = 2 WHERE id = 'a' RETURNING *`)).toEqual([
      { id: "a", name: "x", n: 2 },
    ]);
    expect(await db().sql(`DELETE FROM ${c} WHERE id = 'a' RETURNING *`)).toEqual([
      { id: "a", name: "x", n: 2 },
    ]);
  });

  it("without RETURNING, writes report an affected count", async () => {
    const c = await schemaless("noret");
    expect(await db().sql(`INSERT INTO ${c} (id, name) VALUES ('a', 'x')`)).toEqual([
      { affected: 1 },
    ]);
    expect(await db().sql(`UPDATE ${c} SET name = 'y' WHERE id = 'a'`)).toEqual([{ affected: 1 }]);
    expect(await db().sql(`DELETE FROM ${c} WHERE id = 'a'`)).toEqual([{ affected: 1 }]);
  });
});

describe("zero-row UPDATE and DELETE", () => {
  // Quirk: a zero-row UPDATE ... RETURNING does NOT return []; it returns one row whose
  // `result` is the JSON text of the affected count. A zero-row DELETE ... RETURNING returns [].
  const ZERO_UPDATE_RETURNING = [{ result: '{"affected":0}' }];

  it("report affected 0 without RETURNING; with RETURNING UPDATE gives a quirk row, DELETE none (schemaless)", async () => {
    const c = await schemaless("zero_sl");
    expect(await db().sql(`UPDATE ${c} SET name = 'y' WHERE id = 'nope'`)).toEqual([
      { affected: 0 },
    ]);
    expect(await db().sql(`DELETE FROM ${c} WHERE id = 'nope'`)).toEqual([{ affected: 0 }]);
    expect(await db().sql(`UPDATE ${c} SET name = 'y' WHERE id = 'nope' RETURNING *`)).toEqual(
      ZERO_UPDATE_RETURNING,
    );
    expect(await db().sql(`DELETE FROM ${c} WHERE id = 'nope' RETURNING *`)).toEqual([]);
  });

  it("behave the same on a strict Collection", async () => {
    const c = await strict("zero_st");
    expect(await db().sql(`UPDATE ${c} SET n = 1 WHERE id = 'nope'`)).toEqual([{ affected: 0 }]);
    expect(await db().sql(`DELETE FROM ${c} WHERE id = 'nope'`)).toEqual([{ affected: 0 }]);
    expect(await db().sql(`UPDATE ${c} SET n = 1 WHERE id = 'nope' RETURNING *`)).toEqual(
      ZERO_UPDATE_RETURNING,
    );
    expect(await db().sql(`DELETE FROM ${c} WHERE id = 'nope' RETURNING *`)).toEqual([]);
  });
});

describe("id generation", () => {
  it("schemaless: the Server assigns a numeric string id when omitted", async () => {
    const c = await schemaless("id_sl");
    const [row] = await db().sql<{ id: string }>(
      `INSERT INTO ${c} (name) VALUES ('x') RETURNING *`,
    );
    expect(row?.id).toMatch(/^\d+$/);
    // Without RETURNING the id is not reported.
    expect(await db().sql(`INSERT INTO ${c} (name) VALUES ('y')`)).toEqual([{ affected: 1 }]);
    const [brace] = await db().sql<{ id: string }>(`INSERT INTO ${c} { name: 'z' } RETURNING *`);
    expect(brace?.id).toMatch(/^\d+$/);
    expect(brace?.id).not.toBe(row?.id);
  });

  it("strict TEXT or BIGINT primary key without a default: omitting id is rejected", async () => {
    const t = await strict("id_st_text");
    await expect(db().sql(`INSERT INTO ${t} (name) VALUES ('x')`)).rejects.toThrow(
      /primary key 'id' cannot be NULL or omitted/,
    );
    const b = await strict("id_st_big", "id BIGINT PRIMARY KEY, name TEXT");
    await expect(db().sql(`INSERT INTO ${b} (name) VALUES ('x')`)).rejects.toThrow(
      /primary key 'id' cannot be NULL or omitted/,
    );
  });

  it("strict with DEFAULT gen_uuid_v7() on id: the Server generates a UUID", async () => {
    const c = await strict("id_st_uuid", "id UUID PRIMARY KEY DEFAULT gen_uuid_v7(), name TEXT");
    const [row] = await db().sql<{ id: string }>(
      `INSERT INTO ${c} (name) VALUES ('x') RETURNING *`,
    );
    expect(row?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("a duplicate primary key is rejected", async () => {
    const c = await strict("dup");
    await db().sql(`INSERT INTO ${c} (id, name) VALUES ('a', 'x')`);
    await expect(db().sql(`INSERT INTO ${c} (id, name) VALUES ('a', 'y')`)).rejects.toThrow(/409/);
  });
});

describe("nested objects and arrays", () => {
  const obj = { a: 1, b: { c: "d" } };

  it("INSERT brace form takes nested object and array literals (schemaless)", async () => {
    const c = await schemaless("brace_sl");
    const [row] = await db().sql(
      `INSERT INTO ${c} { id: 'o1', meta: {a: 1, b: {c: 'd'}}, tags: ['p','q'] } RETURNING *`,
    );
    expect(row).toMatchObject({ id: "o1", tags: ["p", "q"] });
    // Schemaless quirk: the nested object comes back as a JSON-encoded string.
    expect(typeof (row as { meta: unknown }).meta).toBe("string");
    expect(JSON.parse((row as { meta: string }).meta)).toEqual(obj);
  });

  it("INSERT VALUES: only a flat object literal parses; nested needs a JSON string literal", async () => {
    const c = await schemaless("values_sl");
    // A flat object literal is accepted (and stored as a JSON string on schemaless).
    const [flat] = await db().sql<{ meta: string }>(
      `INSERT INTO ${c} (id, meta) VALUES ('o1', {a: 1}) RETURNING *`,
    );
    expect(JSON.parse(flat?.meta ?? "null")).toEqual({ a: 1 });
    // A nested object literal is a parse error.
    await expect(
      db().sql(`INSERT INTO ${c} (id, meta) VALUES ('o3', {a: 1, b: {c: 'd'}})`),
    ).rejects.toThrow(/400/);
    // A JSON string literal handles any depth.
    const [row] = await db().sql<{ meta: string; tags: string[] }>(
      `INSERT INTO ${c} (id, meta, tags) VALUES ('o2', '${JSON.stringify(obj)}', ARRAY['p','q']) RETURNING *`,
    );
    expect(row?.tags).toEqual(["p", "q"]);
    expect(JSON.parse(row?.meta ?? "null")).toEqual(obj);
    // JSON path operators still see through the string.
    expect(await db().sql(`SELECT id FROM ${c} WHERE meta->'b'->>'c' = 'd'`)).toEqual([
      { id: "o2" },
    ]);
  });

  it("strict JSON and ARRAY columns read back as real objects and arrays", async () => {
    const c = await strict("json_st", "id TEXT PRIMARY KEY, meta JSON, tags ARRAY");
    const [viaBrace] = await db().sql(
      `INSERT INTO ${c} { id: 'b', meta: {a: 1, b: {c: 'd'}}, tags: ['x','y'] } RETURNING *`,
    );
    expect(viaBrace).toEqual({ id: "b", meta: obj, tags: ["x", "y"] });
    const [viaString] = await db().sql(
      `INSERT INTO ${c} (id, meta, tags) VALUES ('s', '${JSON.stringify(obj)}', ARRAY['x','y']) RETURNING *`,
    );
    expect(viaString).toEqual({ id: "s", meta: obj, tags: ["x", "y"] });
  });

  it("INSERT brace form allows only one object per statement", async () => {
    const c = await schemaless("brace_two");
    await expect(db().sql(`INSERT INTO ${c} { id: 'a' }, { id: 'b' }`)).rejects.toThrow(/400/);
  });

  it("UPDATE SET rejects an object literal; JSON string and ARRAY[] work", async () => {
    const c = await strict("upd_json", "id TEXT PRIMARY KEY, meta JSON, tags ARRAY");
    await db().sql(`INSERT INTO ${c} (id, meta) VALUES ('a', '{"a":1}')`);
    await expect(db().sql(`UPDATE ${c} SET meta = {z: 1} WHERE id = 'a'`)).rejects.toThrow(/400/);
    expect(
      await db().sql(
        `UPDATE ${c} SET meta = '{"z":{"y":1}}', tags = ARRAY['m','n'] WHERE id = 'a' RETURNING *`,
      ),
    ).toEqual([{ id: "a", meta: { z: { y: 1 } }, tags: ["m", "n"] }]);

    // Schemaless: the JSON string is stored and returned as a string.
    const s = await schemaless("upd_sl");
    await db().sql(`INSERT INTO ${s} (id) VALUES ('a')`);
    const [row] = await db().sql<{ meta: string }>(
      `UPDATE ${s} SET meta = '{"a":3}' WHERE id = 'a' RETURNING *`,
    );
    expect(JSON.parse(row?.meta ?? "null")).toEqual({ a: 3 });
  });

  it("QUIRK: floats and objects inside a brace-form array come back stringified", async () => {
    const c = await schemaless("mixed_arr");
    const [row] = await db().sql(
      `INSERT INTO ${c} { id: 'a', xs: [1, 2.5, true, null, {k: 'v'}] } RETURNING *`,
    );
    expect(row).toEqual({ id: "a", xs: [1, "2.5", true, null, '{"k":"v"}'] });
  });

  it("empty arrays round-trip", async () => {
    const c = await schemaless("empty_arr");
    const [row] = await db().sql(`INSERT INTO ${c} (id, tags) VALUES ('a', ARRAY[]) RETURNING *`);
    expect(row).toEqual({ id: "a", tags: [] });
  });
});

describe("string and identifier escaping", () => {
  it("doubling a single quote round-trips; backslash is literal", async () => {
    const c = await schemaless("esc");
    const text = 'it\'s a \\n back\\slash "q" ünï 😀\nline2';
    await db().sql(`INSERT INTO ${c} (id, t) VALUES ('a', '${text.replaceAll("'", "''")}')`);
    expect(await db().sql(`SELECT t FROM ${c} WHERE id = 'a'`)).toEqual([{ t: text }]);
  });

  it("E'' strings are unsupported", async () => {
    const c = await schemaless("estr");
    await expect(db().sql(`INSERT INTO ${c} (id, t) VALUES ('a', E'x')`)).rejects.toThrow(/400/);
  });

  it("unquoted identifiers fold to lowercase; quoted ones preserve case; embedded quote doubles", async () => {
    const base = uniqueName("Mixed");
    await db().sql(`CREATE COLLECTION "${base}"`);
    await db().sql(`INSERT INTO "${base}" (id) VALUES ('a')`);
    await expect(db().sql(`SELECT * FROM ${base}`)).rejects.toThrow(/404|does not exist/);
    expect(await db().sql(`SELECT id FROM "${base}"`)).toEqual([{ id: "a" }]);

    const c = await schemaless("quoted");
    await db().sql(`INSERT INTO ${c} (id, "we""ird col") VALUES ('a', 1)`);
    expect(await db().sql(`SELECT "we""ird col" FROM ${c}`)).toEqual([{ 'we"ird col': 1 }]);
  });

  it("schema-qualified names are rejected", async () => {
    await expect(db().sql(`SELECT * FROM a.b`)).rejects.toThrow(/400/);
  });

  it("comments are accepted and an empty statement is a 400", async () => {
    expect(await db().sql(`SELECT 1 AS x -- trailing`)).toEqual([{ x: 1 }]);
    expect(await db().sql(`/* c */ SELECT 1 AS x`)).toEqual([{ x: 1 }]);
    await expect(db().sql(``)).rejects.toThrow(/400/);
  });
});

describe("multiple statements in one request", () => {
  it("are accepted and their rows concatenated", async () => {
    const c = await schemaless("multi");
    const rows = await db().sql(
      `INSERT INTO ${c} (id) VALUES ('a'); INSERT INTO ${c} (id) VALUES ('b'); SELECT id FROM ${c} ORDER BY id;`,
    );
    expect(rows).toEqual([{ affected: 1 }, { affected: 1 }, { id: "a" }, { id: "b" }]);
  });

  it("a plan error in any statement rejects the whole request before anything runs", async () => {
    const c = await schemaless("multi_plan");
    await expect(
      db().sql(
        `INSERT INTO ${c} (id) VALUES ('a'); INSERT INTO ${uniqueName("missing")} (id) VALUES ('b')`,
      ),
    ).rejects.toThrow();
    expect(await db().sql(`SELECT id FROM ${c}`)).toEqual([]);
  });

  it("a runtime failure in a later statement does not roll back earlier ones (RECORDED, see docs)", async () => {
    const c = await strict("multi_rt");
    await db().sql(`INSERT INTO ${c} (id, name) VALUES ('dup', 'x')`);
    await expect(
      db().sql(
        `INSERT INTO ${c} (id, name) VALUES ('new', 'y'); INSERT INTO ${c} (id, name) VALUES ('dup', 'z')`,
      ),
    ).rejects.toThrow(/409/);
    const ids = (await db().sql<{ id: string }>(`SELECT id FROM ${c}`)).map((r) => r.id).sort();
    expect(ids).toEqual(["dup", "new"]);
  });
});

describe("multi-row INSERT and point lookups (found in ticket #7)", () => {
  it("a multi-row VALUES insert with RETURNING returns the rows in order", async () => {
    const c = await schemaless("mr_ret");
    expect(
      await db().sql(`INSERT INTO ${c} (id, n) VALUES ('a', 1), ('b', 2) RETURNING *`),
    ).toEqual([
      { id: "a", n: 1 },
      { id: "b", n: 2 },
    ]);
  });

  it("a multi-row insert is all-or-nothing for a duplicate key, on both kinds of Collection", async () => {
    for (const c of [await schemaless("mr_atom_sl"), await strict("mr_atom_st")]) {
      await db().sql(`INSERT INTO ${c} (id, n) VALUES ('old', 0)`);
      await expect(
        db().sql(`INSERT INTO ${c} (id, n) VALUES ('new', 1), ('old', 2), ('other', 3)`),
      ).rejects.toThrow(/409/);
      expect((await db().sql<{ id: string }>(`SELECT id FROM ${c}`)).map((r) => r.id)).toEqual([
        "old",
      ]);
    }
  });

  it("a multi-row insert is all-or-nothing for a type mismatch on a strict Collection", async () => {
    const c = await strict("mr_atom_ty");
    await expect(
      db().sql(`INSERT INTO ${c} (id, n) VALUES ('a', 1), ('b', 'oops'), ('c', 3)`),
    ).rejects.toThrow(/400/);
    expect(await db().sql(`SELECT id FROM ${c}`)).toEqual([]);
  });

  it("a multi-row insert stores NULL for an omitted-as-NULL field and a NULL id as a null id", async () => {
    const c = await schemaless("mr_null");
    expect(await db().sql(`INSERT INTO ${c} (id, n) VALUES (NULL, 7) RETURNING *`)).toEqual([
      { id: null, n: 7 },
    ]);
  });

  it("RETURNING * in a non-final statement swallows the rest of a multi-statement request", async () => {
    const c = await schemaless("ms_ret");
    await expect(
      db().sql(
        `INSERT INTO ${c} (id) VALUES ('a') RETURNING *; INSERT INTO ${c} (id) VALUES ('b')`,
      ),
    ).rejects.toThrow(/invalid RETURNING list/);
  });

  it("on a schemaless Collection a point lookup `id = x` drops a Server-generated id; `id IN (x)` keeps it", async () => {
    const c = await schemaless("pt_lookup");
    const id = (await db().sql<{ id: string }>(`INSERT INTO ${c} (t) VALUES ('x') RETURNING *`))[0]
      ?.id;
    expect(await db().sql(`SELECT * FROM ${c} WHERE "id" = '${id}'`)).toEqual([{ t: "x" }]);
    expect(await db().sql(`SELECT * FROM ${c} WHERE "id" IN ('${id}')`)).toEqual([{ id, t: "x" }]);
  });

  it("a float is stringified on a schemaless Collection and real on a strict one", async () => {
    const sl = await schemaless("fl_sl");
    const st = await strict("fl_st", "id TEXT PRIMARY KEY, f FLOAT");
    expect(await db().sql(`INSERT INTO ${sl} (id, f) VALUES ('a', 2.5) RETURNING *`)).toEqual([
      { id: "a", f: "2.5" },
    ]);
    expect(await db().sql(`INSERT INTO ${st} (id, f) VALUES ('a', 2.5) RETURNING *`)).toEqual([
      { id: "a", f: 2.5 },
    ]);
  });
});

describe("UPSERT, bracket arrays and primary-key updates (found in ticket #9)", () => {
  for (const kind of ["schemaless", "strict"] as const) {
    it(`UPSERT RETURNING * merges into an existing Document and inserts an absent one (${kind})`, async () => {
      const c =
        kind === "strict"
          ? await strict("up_st", "id TEXT PRIMARY KEY, name TEXT, n INT")
          : await schemaless("up_sl");
      await db().sql(`UPSERT INTO ${c} (id, name, n) VALUES ('u', 'A', 1)`);
      const merged = await db().sql(`UPSERT INTO ${c} (id, name) VALUES ('u', 'B') RETURNING *`);
      expect(merged).toEqual([{ id: "u", name: "B", n: 1 }]);
      const fresh = await db().sql(`UPSERT INTO ${c} (id, name) VALUES ('v', 'C') RETURNING *`);
      expect(fresh[0]).toMatchObject({ id: "v", name: "C" });
    });

    it(`UPSERT with a NULL id: strict rejects with 409, schemaless stores a null id (${kind})`, async () => {
      const c =
        kind === "strict"
          ? await strict("up_noid_st", "id TEXT PRIMARY KEY, name TEXT")
          : await schemaless("up_noid_sl");
      const attempt = db().sql(`UPSERT INTO ${c} (id, name) VALUES (NULL, 'x') RETURNING *`);
      if (kind === "strict") await expect(attempt).rejects.toMatchObject({ status: 409 });
      else expect(await attempt).toEqual([{ id: null, name: "x" }]);
    });
  }

  it("bracket-form arrays work in UPDATE SET, as does ARRAY[...]", async () => {
    const c = await strict("br_arr", "id TEXT PRIMARY KEY, tags ARRAY");
    await db().sql(`INSERT INTO ${c} (id) VALUES ('a')`);
    expect(await db().sql(`UPDATE ${c} SET tags = ['z'] WHERE id IN ('a') RETURNING *`)).toEqual([
      { id: "a", tags: ["z"] },
    ]);
    expect(
      await db().sql(`UPDATE ${c} SET tags = ARRAY['x','y'] WHERE id IN ('a') RETURNING *`),
    ).toEqual([{ id: "a", tags: ["x", "y"] }]);
  });

  it("UPDATE cannot change the primary key (409 primary_key_immutable)", async () => {
    const c = await schemaless("pk_imm");
    await db().sql(`INSERT INTO ${c} (id, n) VALUES ('a', 1)`);
    await expect(
      db().sql(`UPDATE ${c} SET id = 'b' WHERE id IN ('a') RETURNING *`),
    ).rejects.toMatchObject({ status: 409 });
  });
});
