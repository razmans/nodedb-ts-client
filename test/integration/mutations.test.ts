import { randomUUID } from "node:crypto";
import { describe, expect, inject, it } from "vitest";
import {
  type AnyDocument,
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
  "'; DROP COLLECTION victim; --",
  "') ; SELECT 1; --",
  '"quoted" and \\"escaped\\"',
  "line1\nline2\r\nline3",
  "emoji 😀 and é and 日本語",
  "/* comment */ -- trailing",
];

type Note = { id: string; text: string; n?: number | null; tags?: string[] };

const kinds = {
  schemaless: async <T extends { id: DocumentId } = Note>() => {
    const name = uniqueName("mut_sl");
    await db().sql(`CREATE COLLECTION ${name}`);
    return db().collection<T>(name);
  },
  strict: async <T extends { id: DocumentId } = Note>() => {
    const name = uniqueName("mut_st");
    await db().sql(
      `CREATE COLLECTION ${name} (id TEXT PRIMARY KEY, text TEXT, n INT, tags ARRAY, meta JSON) WITH (engine='document_strict')`,
    );
    return db().collection<T>(name);
  },
};

describe.each(Object.entries(kinds))(
  "update, delete and upsert on a %s Collection",
  (_kind, make) => {
    it("update returns the updated Document and changes only the patched fields", async () => {
      const c = await make();
      await c.insert({ id: "a", text: "old", n: 1 });
      const updated = await c.update("a", { text: "new" });
      expect(updated).toMatchObject({ id: "a", text: "new", n: 1 });
      expect(await c.get("a")).toMatchObject({ id: "a", text: "new", n: 1 });
    });

    it("update returns null for an absent Document and writes nothing", async () => {
      const c = await make();
      await c.insert({ id: "a", text: "x" });
      expect(await c.update("nope", { text: "y" })).toBeNull();
      expect(await c.get("nope")).toBeNull();
      expect((await c.get("a"))?.text).toBe("x");
    });

    it("update sets null with null and sets arrays", async () => {
      const c = await make();
      await c.insert({ id: "a", text: "x", n: 5 });
      const u = await c.update("a", { n: null, tags: ["p", "it's"] });
      expect(u).toMatchObject({ id: "a", n: null, tags: ["p", "it's"] });
    });

    it("update stores a nested object patch through the JSON string form", async () => {
      const c = await make<{ id: string; meta?: unknown }>();
      await c.insert({ id: "a" });
      const u = (await c.update("a", { meta: { a: 1, b: { c: "it's" } } })) as { meta: unknown };
      const meta = typeof u.meta === "string" ? JSON.parse(u.meta) : u.meta;
      expect(meta).toEqual({ a: 1, b: { c: "it's" } });
    });

    it("update round-trips hostile strings in patches and ids", async () => {
      const c = await make();
      for (const [i, hostile] of HOSTILE.entries()) {
        const id = `${i}:${hostile}`;
        await c.insert({ id, text: "start" });
        const u = await c.update(id, { text: hostile });
        expect(u?.text).toBe(hostile);
        expect((await c.get(id))?.text).toBe(hostile);
      }
    });

    it("a hostile id in update or delete never touches other Documents", async () => {
      const c = await make();
      await c.insert({ id: "a", text: "secret" });
      expect(await c.update("x' OR '1'='1", { text: "pwned" })).toBeNull();
      expect(await c.update("a' --", { text: "pwned" })).toBeNull();
      expect(await c.delete("x' OR '1'='1")).toBe(false);
      expect(await c.delete("a'; DROP COLLECTION nothing; --")).toBe(false);
      expect(await c.get("a")).toMatchObject({ id: "a", text: "secret" });
    });

    it("update works with a numeric-string id the Server generated", async () => {
      const name = uniqueName("mut_gen");
      await db().sql(`CREATE COLLECTION ${name}`);
      const c = db().collection<Note, true>(name, { generatedId: true });
      const a = await c.insert({ text: "first" });
      expect(await c.update(a.id, { text: "second" })).toMatchObject({ id: a.id, text: "second" });
    });

    it("delete returns true when it removed a Document and false when none existed", async () => {
      const c = await make();
      await c.insert({ id: "a", text: "x" });
      await c.insert({ id: "b", text: "y" });
      expect(await c.delete("a")).toBe(true);
      expect(await c.get("a")).toBeNull();
      expect(await c.delete("a")).toBe(false);
      expect(await c.get("b")).not.toBeNull();
    });

    it("upsert inserts an absent Document and returns it as stored", async () => {
      const c = await make();
      const s = await c.upsert({ id: "u", text: "one", n: 1 });
      expect(s).toMatchObject({ id: "u", text: "one", n: 1 });
      expect(await c.get("u")).toMatchObject({ id: "u", text: "one", n: 1 });
    });

    it("upsert on an existing Document overwrites the given fields and keeps the others", async () => {
      const c = await make();
      await c.insert({ id: "u", text: "one", n: 1 });
      const s = await c.upsert({ id: "u", text: "two" });
      expect(s).toMatchObject({ id: "u", text: "two", n: 1 });
      expect(await c.get("u")).toMatchObject({ id: "u", text: "two", n: 1 });
    });

    it("upsert round-trips hostile strings", async () => {
      const c = await make();
      for (const [i, hostile] of HOSTILE.entries()) {
        const id = `${i}:${hostile}`;
        expect((await c.upsert({ id, text: hostile })).text).toBe(hostile);
        expect((await c.get(id))?.text).toBe(hostile);
      }
    });

    it("an empty patch is a ValidationError", async () => {
      const c = await make();
      await c.insert({ id: "a", text: "x" });
      await expect(c.update("a", {})).rejects.toBeInstanceOf(ValidationError);
    });

    it("a patch containing id is a ValidationError, even when it equals the id", async () => {
      const c = await make();
      await c.insert({ id: "a", text: "x" });
      await expect(c.update("a", { id: "b" } as never)).rejects.toBeInstanceOf(ValidationError);
      await expect(c.update("a", { id: "a" } as never)).rejects.toBeInstanceOf(ValidationError);
    });

    it("undefined in a patch is a ValidationError and writes nothing", async () => {
      const c = await make();
      await c.insert({ id: "a", text: "x" });
      await expect(c.update("a", { text: undefined } as never)).rejects.toBeInstanceOf(
        ValidationError,
      );
      await expect(c.update("a", { n: 1, tags: [undefined] } as never)).rejects.toBeInstanceOf(
        ValidationError,
      );
      expect(await c.get("a")).toMatchObject({ text: "x" });
    });

    it("a bad field name in a patch is a ValidationError", async () => {
      const c = await make();
      await expect(c.update("a", { 'x" = 1; --': 1 } as never)).rejects.toBeInstanceOf(
        ValidationError,
      );
    });

    it("rejects ids that are not a string or number", async () => {
      const c = await make();
      for (const bad of [null, undefined, {}, true]) {
        await expect(c.update(bad as never, { text: "x" })).rejects.toBeInstanceOf(ValidationError);
        await expect(c.delete(bad as never)).rejects.toBeInstanceOf(ValidationError);
      }
    });

    it("upsert needs a non-null id and a plain object", async () => {
      const c = await make();
      for (const bad of [
        { text: "x" },
        { id: null, text: "x" },
        { id: undefined, text: "x" },
        null,
        [],
        "s",
      ]) {
        await expect(c.upsert(bad as never)).rejects.toBeInstanceOf(ValidationError);
      }
    });

    it("upsert rejects undefined fields", async () => {
      const c = await make();
      await expect(c.upsert({ id: "a", text: undefined } as never)).rejects.toBeInstanceOf(
        ValidationError,
      );
    });
  },
);

describe("failures on a missing Collection", () => {
  it("are QueryErrors", async () => {
    const c = db().collection<AnyDocument>(uniqueName("never_created_mut"));
    await expect(c.update("a", { x: 1 })).rejects.toBeInstanceOf(QueryError);
    await expect(c.delete("a")).rejects.toBeInstanceOf(QueryError);
    await expect(c.upsert({ id: "a", x: 1 })).rejects.toBeInstanceOf(QueryError);
  });
});
