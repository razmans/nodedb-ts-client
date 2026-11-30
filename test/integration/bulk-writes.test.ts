import { randomUUID } from "node:crypto";
import { describe, expect, inject, it } from "vitest";
import { createClient, ValidationError } from "../../src/index.js";

const db = () => createClient({ url: inject("nodedbUrl"), credential: inject("nodedbApiKey") });
const uniqueName = (prefix: string) => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;

const HOSTILE = [
  "it's",
  "''",
  "\\",
  "'; DROP COLLECTION victim; --",
  '"quoted" and \\"escaped\\"',
  "line1\nline2",
  "emoji 😀 日本語",
  "/* comment */ -- trailing",
];

type Item = { id: string; group: string; n: number; text?: string | null; tags?: string[] };

const kinds = {
  schemaless: async () => {
    const name = uniqueName("bulk_sl");
    await db().sql(`CREATE COLLECTION ${name}`);
    return db().collection<Item>(name);
  },
  strict: async () => {
    const name = uniqueName("bulk_st");
    await db().sql(
      `CREATE COLLECTION ${name} (id TEXT PRIMARY KEY, "group" TEXT, n INT, text TEXT, tags ARRAY) WITH (engine='document_strict')`,
    );
    return db().collection<Item>(name);
  },
};

async function seed(c: Awaited<ReturnType<(typeof kinds)["schemaless"]>>) {
  await c.insertMany([
    { id: "a1", group: "a", n: 1, text: "x", tags: [] },
    { id: "a2", group: "a", n: 2, text: "x", tags: [] },
    { id: "a3", group: "a", n: 3, text: "x", tags: [] },
    { id: "b1", group: "b", n: 4, text: "x", tags: [] },
    { id: "b2", group: "b", n: 5, text: "x", tags: [] },
  ]);
}

const byId = async (c: Awaited<ReturnType<(typeof kinds)["schemaless"]>>) =>
  Object.fromEntries((await c.query().find()).map((d) => [d.id, d]));

describe.each(Object.entries(kinds))("bulk writes on a %s Collection", (_kind, make) => {
  it("updateWhere changes only matching Documents and returns the count", async () => {
    const c = await make();
    await seed(c);
    const n = await c.where("group", "==", "a").updateWhere({ text: "changed", tags: ["t"] });
    expect(n).toBe(3);
    const docs = await byId(c);
    for (const id of ["a1", "a2", "a3"])
      expect(docs[id]).toMatchObject({ text: "changed", tags: ["t"] });
    for (const id of ["b1", "b2"]) expect(docs[id]).toMatchObject({ text: "x", tags: [] });
  });

  it("updateWhere returns 0 and changes nothing when nothing matches", async () => {
    const c = await make();
    await seed(c);
    expect(await c.where("group", "==", "zzz").updateWhere({ text: "changed" })).toBe(0);
    expect(await c.where("group", "in", []).updateWhere({ text: "changed" })).toBe(0);
    expect(Object.values(await byId(c)).every((d) => d.text === "x")).toBe(true);
  });

  it("deleteWhere removes only matching Documents and returns the count", async () => {
    const c = await make();
    await seed(c);
    expect(await c.where("n", ">=", 4).deleteWhere()).toBe(2);
    expect(Object.keys(await byId(c)).sort()).toEqual(["a1", "a2", "a3"]);
    expect(await c.where("n", ">=", 4).deleteWhere()).toBe(0);
    expect(await c.where("group", "in", []).deleteWhere()).toBe(0);
    expect(Object.keys(await byId(c))).toHaveLength(3);
  });

  it("works with or/not/like Filters", async () => {
    const c = await make();
    await seed(c);
    const n = await c
      .query()
      .or(
        (f) => f.where("id", "==", "a1"),
        (f) => f.where("id", "like", "b%"),
      )
      .deleteWhere();
    expect(n).toBe(3);
    expect(Object.keys(await byId(c)).sort()).toEqual(["a2", "a3"]);
    expect(
      await c
        .query()
        .not((f) => f.where("id", "==", "a2"))
        .updateWhere({ n: 99 }),
    ).toBe(1);
    expect((await byId(c)).a3?.n).toBe(99);
    expect((await byId(c)).a2?.n).toBe(2);
  });

  it("refuses an empty Filter and touches nothing", async () => {
    const c = await make();
    await seed(c);
    await expect(c.query().deleteWhere()).rejects.toBeInstanceOf(ValidationError);
    await expect(c.query().updateWhere({ text: "boom" })).rejects.toBeInstanceOf(ValidationError);
    expect(() => c.query().where((f) => f)).toThrow(ValidationError);
    expect(() => c.query().or()).toThrow(ValidationError);
    const docs = Object.values(await byId(c));
    expect(docs).toHaveLength(5);
    expect(docs.every((d) => d.text === "x")).toBe(true);
  });

  it("{ all: true } applies to every Document", async () => {
    const c = await make();
    await seed(c);
    expect(await c.query().updateWhere({ text: "all" }, { all: true })).toBe(5);
    expect(Object.values(await byId(c)).every((d) => d.text === "all")).toBe(true);
    expect(await c.query().deleteWhere({ all: true })).toBe(5);
    expect(await c.query().count()).toBe(0);
  });

  it("refuses orderBy, limit and offset without sending", async () => {
    const c = await make();
    await seed(c);
    const q = c.where("group", "==", "a");
    await expect(q.limit(1).deleteWhere()).rejects.toBeInstanceOf(ValidationError);
    await expect(q.orderBy("n").updateWhere({ n: 0 })).rejects.toBeInstanceOf(ValidationError);
    expect(await c.query().count()).toBe(5);
  });

  it("applies the update patch rules", async () => {
    const c = await make();
    await seed(c);
    const q = c.where("group", "==", "a");
    await expect(q.updateWhere({})).rejects.toBeInstanceOf(ValidationError);
    await expect(q.updateWhere({ id: "z" } as never)).rejects.toBeInstanceOf(ValidationError);
    await expect(q.updateWhere({ text: undefined } as never)).rejects.toBeInstanceOf(
      ValidationError,
    );
    await q.updateWhere({ text: null });
    expect((await byId(c)).a1?.text).toBeNull();
  });

  it.each(HOSTILE)("hostile string %j in a patch and in a Filter value stays data", async (s) => {
    const c = await make();
    await seed(c);
    await c.update("a1", { text: s });
    expect(await c.where("text", "==", s).updateWhere({ text: `${s}!` })).toBe(1);
    expect((await byId(c)).a1?.text).toBe(`${s}!`);
    expect(await c.where("text", "==", `${s}!`).updateWhere({ n: 7 })).toBe(1);
    expect(await c.where("text", "==", s).deleteWhere()).toBe(0);
    expect(await c.where("text", "==", `${s}!`).deleteWhere()).toBe(1);
    expect(await c.query().count()).toBe(4);
  });
});
