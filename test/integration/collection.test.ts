import { randomUUID } from "node:crypto";
import { describe, expect, inject, it } from "vitest";
import {
  type AnyDocument,
  type CollectionOptions,
  createClient,
  type DocumentId,
  QueryError,
  ValidationError,
} from "../../src/index.js";

const db = () => createClient({ url: inject("nodedbUrl"), credential: inject("nodedbApiKey") });
const uniqueName = (prefix: string) => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;

const HOSTILE = [
  "it's",
  "''",
  "\\",
  "\\'",
  "'; DROP COLLECTION victim; --",
  "') ; SELECT 1; --",
  '"quoted" and \\"escaped\\"',
  "line1\nline2\r\nline3",
  "emoji 😀 and é and 日本語",
  "$$ dollars $$",
  "/* comment */ -- trailing",
];

async function schemaless<T extends { id: DocumentId } = AnyDocument, G extends boolean = false>(
  prefix: string,
  options?: CollectionOptions<G>,
) {
  const name = uniqueName(prefix);
  await db().sql(`CREATE COLLECTION ${name}`);
  return db().collection<T, G>(name, options);
}

type Note = { id: string; text: string };

describe("collection().insert and get on a schemaless Collection", () => {
  it("inserts a Document with an id and reads it back", async () => {
    const notes = await schemaless<Note>("notes");
    const stored = await notes.insert({ id: "n1", text: "hello" });
    expect(stored).toEqual({ id: "n1", text: "hello" });
    expect(await notes.get("n1")).toEqual({ id: "n1", text: "hello" });
  });

  it("lets the Server generate the id when the Collection declares it", async () => {
    const notes = await schemaless<Note, true>("gen", { generatedId: true });
    const a = await notes.insert({ text: "first" });
    const b = await notes.insert({ text: "second" });
    expect(a.text).toBe("first");
    expect(a.id).toMatch(/^\d+$/);
    expect(b.id).not.toBe(a.id);
    expect(await notes.get(a.id)).toEqual(a);
  });

  it("returns null for a missing Document", async () => {
    const notes = await schemaless<Note>("missing");
    await notes.insert({ id: "present", text: "x" });
    expect(await notes.get("absent")).toBeNull();
  });

  it("round-trips hostile strings in values", async () => {
    const notes = await schemaless<Note>("hostile");
    for (const [i, text] of HOSTILE.entries()) {
      const stored = await notes.insert({ id: `h${i}`, text });
      expect(stored.text).toBe(text);
      expect((await notes.get(`h${i}`))?.text).toBe(text);
    }
  });

  it("round-trips hostile strings used as the id", async () => {
    const notes = await schemaless<Note>("hostileid");
    for (const [i, id] of HOSTILE.entries()) {
      await notes.insert({ id, text: `t${i}` });
      expect(await notes.get(id)).toEqual({ id, text: `t${i}` });
    }
  });

  it("a hostile id never matches other Documents", async () => {
    const notes = await schemaless<Note>("inject");
    await notes.insert({ id: "a", text: "secret" });
    expect(await notes.get("x' OR '1'='1")).toBeNull();
    expect(await notes.get("a' --")).toBeNull();
    expect(await notes.get("a'; DROP COLLECTION nothing; --")).toBeNull();
    expect(await notes.get("a")).toEqual({ id: "a", text: "secret" });
  });

  it("rejects a duplicate id with a QueryError (409)", async () => {
    const notes = await schemaless<Note>("dup");
    await notes.insert({ id: "d", text: "one" });
    const err = await notes.insert({ id: "d", text: "two" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QueryError);
    expect((err as QueryError).status).toBe(409);
    expect((await notes.get("d"))?.text).toBe("one");
  });

  it("a Server-side failure on a missing Collection is a QueryError", async () => {
    const notes = db().collection<Note>(uniqueName("never_created_get"));
    await expect(notes.get("a")).rejects.toBeInstanceOf(QueryError);
  });
});

describe("value support and read-back", () => {
  const rich = (id: string) => ({
    id,
    n: 42,
    flag: true,
    nothing: null,
    tags: ["x", "it's", "'; --"],
    meta: { a: 1, b: { c: 'it\'s \\ "q"' } },
    at: new Date("2024-01-02T03:04:05.678Z"),
    big: 9007199254740991n,
  });

  it("schemaless: scalars, arrays, Date and bigint round-trip; a nested object reads back as a JSON string", async () => {
    const c = await schemaless("rich");
    const stored = (await c.insert(rich("r1"))) as Record<string, unknown>;
    const got = (await c.get("r1")) as Record<string, unknown>;
    for (const doc of [stored, got]) {
      expect(doc.n).toBe(42);
      expect(doc.flag).toBe(true);
      expect(doc.nothing).toBeNull();
      expect(doc.tags).toEqual(["x", "it's", "'; --"]);
      expect(doc.at).toBe("2024-01-02T03:04:05.678Z");
      expect(doc.big).toBe(9007199254740991);
      // Server fact: not revived by the library (a string could be a real string).
      expect(typeof doc.meta).toBe("string");
      expect(JSON.parse(doc.meta as string)).toEqual({ a: 1, b: { c: 'it\'s \\ "q"' } });
    }
  });

  it("schemaless: a string that holds JSON is left alone, not parsed", async () => {
    const c = await schemaless<{ id: string; s: string }>("jsonstr");
    const s = '{"looks":"like json"}';
    expect((await c.insert({ id: "j", s })).s).toBe(s);
    expect((await c.get("j"))?.s).toBe(s);
  });

  it("schemaless: floats and objects inside arrays come back stringified (Server behaviour)", async () => {
    const c = await schemaless("floats");
    await c.insert({ id: "f", x: 2.5, arr: [1, 2.5, true, null, { k: "v" }] });
    const got = (await c.get("f")) as Record<string, unknown>;
    expect(got.x).toBe("2.5");
    expect(got.arr).toEqual([1, "2.5", true, null, '{"k":"v"}']);
  });

  it("strict: nested objects and arrays come back as real objects and arrays", async () => {
    const name = uniqueName("strict");
    await db().sql(
      `CREATE COLLECTION ${name} (id STRING PRIMARY KEY, n INT, flag BOOL, meta JSON, tags ARRAY, at STRING, f FLOAT) WITH (engine='document_strict')`,
    );
    const c = db().collection<{
      id: string;
      n: number;
      flag: boolean;
      meta: { a: number; b: { c: string } };
      tags: string[];
      at: string;
      f: number;
    }>(name);
    const doc = { ...rich("s1"), f: 2.5 };
    const stored = await c.insert({
      id: doc.id,
      n: doc.n,
      flag: doc.flag,
      meta: doc.meta,
      tags: doc.tags,
      at: doc.at as unknown as string,
      f: doc.f,
    });
    const got = await c.get("s1");
    expect(got).toEqual(stored);
    expect(got).toEqual({
      id: "s1",
      n: 42,
      flag: true,
      meta: { a: 1, b: { c: 'it\'s \\ "q"' } },
      tags: ["x", "it's", "'; --"],
      at: "2024-01-02T03:04:05.678Z",
      f: 2.5,
    });
  });

  it("hostile strings nested in objects and arrays round-trip (strict JSON column)", async () => {
    const name = uniqueName("nesthostile");
    await db().sql(
      `CREATE COLLECTION ${name} (id STRING PRIMARY KEY, meta JSON, tags ARRAY) WITH (engine='document_strict')`,
    );
    const c = db().collection<{ id: string; meta: unknown; tags: string[] }>(name);
    const meta = { list: HOSTILE, deep: { s: HOSTILE[4], [HOSTILE[0] as string]: 1 } };
    await c.insert({ id: "x", meta, tags: HOSTILE });
    expect(await c.get("x")).toEqual({ id: "x", meta, tags: HOSTILE });
  });

  it("an integer too large for a double is written exactly but read back as a double (raw JSON)", async () => {
    const c = await schemaless<{ id: string; big: number }>("big");
    const stored = await c.insert({ id: "b", big: 9007199254740993n as unknown as number });
    expect(stored.big).toBe(9007199254740992); // JSON.parse limit: 2^53 precision
  });

  it("rejects unsupported values with ValidationError before anything is written", async () => {
    const c = await schemaless<Record<string, unknown> & { id: string }>("reject");
    const bad: unknown[] = [
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      () => 1,
      Symbol("s"),
      new Map(),
      { nested: undefined },
      [Number.NaN],
      new Date(Number.NaN),
      "lone \ud83d surrogate",
    ];
    for (const v of bad) {
      await expect(c.insert({ id: "bad", v })).rejects.toBeInstanceOf(ValidationError);
    }
    expect(await c.get("bad")).toBeNull();
  });

  it("rejects invalid collection and field names with ValidationError", async () => {
    const client = db();
    expect(() => client.collection('users"; DROP COLLECTION x; --')).toThrow(ValidationError);
    expect(() => client.collection("")).toThrow(ValidationError);
    const c = client.collection<Record<string, unknown> & { id: string }>(uniqueName("fields"));
    await expect(c.insert({ id: "a", 'x" ) VALUES (1); --': 1 })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(c.insert({ id: "a", "bad name": 1 })).rejects.toBeInstanceOf(ValidationError);
    await expect(c.insert({} as never)).rejects.toBeInstanceOf(ValidationError);
    await expect(c.insert(null as never)).rejects.toBeInstanceOf(ValidationError);
    await expect(c.insert([] as never)).rejects.toBeInstanceOf(ValidationError);
    await expect(c.get({} as never)).rejects.toBeInstanceOf(ValidationError);
    await expect(c.get(null as never)).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("strict Collections and ids", () => {
  it("generates an id when the schema declares DEFAULT gen_uuid_v7()", async () => {
    const name = uniqueName("uuid");
    await db().sql(
      `CREATE COLLECTION ${name} (id UUID PRIMARY KEY DEFAULT gen_uuid_v7(), title STRING) WITH (engine='document_strict')`,
    );
    const c = db().collection<{ id: string; title: string }, true>(name, { generatedId: true });
    const a = await c.insert({ title: "t" });
    expect(a.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await c.get(a.id)).toEqual(a);
  });

  it("fails with a QueryError when a strict Collection has no default id and none is given", async () => {
    const name = uniqueName("noid");
    await db().sql(
      `CREATE COLLECTION ${name} (id STRING PRIMARY KEY, title STRING) WITH (engine='document_strict')`,
    );
    const c = db().collection<{ id: string; title: string }, true>(name, { generatedId: true });
    const err = await c.insert({ title: "t" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QueryError);
    expect((err as QueryError).status).toBe(409);
  });
});

describe("insertMany", () => {
  it("writes several Documents in one call and returns them in order", async () => {
    const c = await schemaless<Note>("many");
    const docs = [
      { id: "m1", text: "one" },
      { id: "m2", text: "two" },
      { id: "m3", text: "three" },
    ];
    expect(await c.insertMany(docs)).toEqual(docs);
    for (const d of docs) expect(await c.get(d.id)).toEqual(d);
  });

  it("assigns ids to Documents that have none, for a Collection that generates them", async () => {
    const c = await schemaless<Note, true>("manygen", { generatedId: true });
    const stored = await c.insertMany([{ text: "a" }, { text: "b" }, { text: "c" }]);
    expect(stored.map((d) => d.text)).toEqual(["a", "b", "c"]);
    expect(new Set(stored.map((d) => d.id)).size).toBe(3);
  });

  it("returns [] for an empty list without sending anything", async () => {
    const c = db().collection<Note>(uniqueName("never_created_many"));
    expect(await c.insertMany([])).toEqual([]);
  });

  it("round-trips hostile strings", async () => {
    const c = await schemaless<Note>("manyhostile");
    const docs = HOSTILE.map((text, i) => ({ id: `h${i}`, text }));
    expect(await c.insertMany(docs)).toEqual(docs);
    for (const d of docs) expect(await c.get(d.id)).toEqual(d);
  });

  it("requires every Document to have the same fields, and writes nothing otherwise", async () => {
    const c = await schemaless<{ id: string; a?: number; b?: number }>("shape");
    await expect(
      c.insertMany([
        { id: "1", a: 1 },
        { id: "2", b: 2 },
      ]),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(c.insertMany([{ id: "1", a: 1 }, { a: 1 } as never])).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(await c.get("1")).toBeNull();
    expect(
      await c.insertMany([
        { id: "1", a: 1 },
        { id: "2", a: 2 },
      ]),
    ).toHaveLength(2);
  });

  it("validates every Document before sending: a bad value late in the list writes nothing", async () => {
    const c = await schemaless<{ id: string; v: unknown }>("latebad");
    await c.insert({ id: "seed", v: 0 });
    await expect(
      c.insertMany([
        { id: "ok1", v: 1 },
        { id: "ok2", v: Number.NaN },
      ]),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(await c.get("ok1")).toBeNull();
  });

  it("is all-or-nothing for key conflicts on the pinned Server: nothing is written", async () => {
    const c = await schemaless<Note>("atomic");
    await c.insert({ id: "existing", text: "keep" });
    const err = await c
      .insertMany([
        { id: "new1", text: "a" },
        { id: "existing", text: "clash" },
        { id: "new2", text: "b" },
      ])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QueryError);
    expect((err as QueryError).status).toBe(409);
    expect(await c.get("new1")).toBeNull();
    expect(await c.get("new2")).toBeNull();
    expect(await c.get("existing")).toEqual({ id: "existing", text: "keep" });

    const dupInside = await c
      .insertMany([
        { id: "same", text: "a" },
        { id: "same", text: "b" },
      ])
      .catch((e: unknown) => e);
    expect(dupInside).toBeInstanceOf(QueryError);
    expect(await c.get("same")).toBeNull();
  });

  it("is all-or-nothing for a type mismatch on a strict Collection", async () => {
    const name = uniqueName("stricttypes");
    await db().sql(
      `CREATE COLLECTION ${name} (id STRING PRIMARY KEY, n INT NOT NULL) WITH (engine='document_strict')`,
    );
    const c = db().collection<{ id: string; n: number }>(name);
    await expect(
      c.insertMany([
        { id: "a", n: 1 },
        { id: "b", n: "oops" as unknown as number },
        { id: "c", n: 3 },
      ]),
    ).rejects.toBeInstanceOf(QueryError);
    expect(await c.get("a")).toBeNull();
  });
});

describe("per-call options", () => {
  it("honours an aborted signal", async () => {
    const c = db().collection<Note>("abort");
    const controller = new AbortController();
    controller.abort();
    await expect(c.get("a", { signal: controller.signal })).rejects.toMatchObject({
      reason: "aborted",
    });
  });
});

describe("types", () => {
  it("requires id unless the Collection declares generated ids", () => {
    const c = db().collection<Note>("types_a");
    const g = db().collection<Note, true>("types_b", { generatedId: true });
    const never = async () => {
      // @ts-expect-error id is required when the Collection does not generate ids
      await c.insert({ text: "x" });
      // @ts-expect-error unknown fields are rejected
      await c.insert({ id: "1", text: "x", extra: 1 });
      // @ts-expect-error text is still required
      await g.insert({});
      await g.insert({ text: "x" });
      await g.insert({ id: "1", text: "x" });
      const found: Note | null = await c.get("1");
      return found;
    };
    expect(never).toBeTypeOf("function");
  });
});
