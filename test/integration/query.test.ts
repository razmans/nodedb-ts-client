import { randomUUID } from "node:crypto";
import fc from "fast-check";
import { describe, expect, inject, it } from "vitest";
import { createClient, ValidationError } from "../../src/index.js";

const db = () => createClient({ url: inject("nodedbUrl"), credential: inject("nodedbApiKey") });
const uniqueName = (prefix: string) => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;

type Person = { id: string; name: string; age: number; city: string | null; score?: number };

const PEOPLE: Person[] = [
  { id: "p1", name: "Ann", age: 30, city: "Oslo", score: 5 },
  { id: "p2", name: "Bob", age: 25, city: "Rome", score: 7 },
  { id: "p3", name: "Cy", age: 41, city: "Oslo", score: 7 },
  { id: "p4", name: "Dee", age: 25, city: null, score: 9 },
  { id: "p5", name: "Eve", age: 19, city: "Lima", score: 1 },
];

async function people() {
  const name = uniqueName("people");
  await db().sql(`CREATE COLLECTION ${name}`);
  const collection = db().collection<Person>(name);
  await collection.insertMany(PEOPLE);
  return collection;
}

const ids = (docs: { id: string }[]) => docs.map((d) => d.id).sort();

describe("Query filters against the Server", () => {
  it("finds with every comparison operator", async () => {
    const c = await people();
    expect(ids(await c.where("name", "==", "Bob").find())).toEqual(["p2"]);
    expect(ids(await c.where("age", "!=", 25).find())).toEqual(["p1", "p3", "p5"]);
    expect(ids(await c.where("age", ">", 30).find())).toEqual(["p3"]);
    expect(ids(await c.where("age", ">=", 30).find())).toEqual(["p1", "p3"]);
    expect(ids(await c.where("age", "<", 25).find())).toEqual(["p5"]);
    expect(ids(await c.where("age", "<=", 25).find())).toEqual(["p2", "p4", "p5"]);
  });

  it("finds with in, not in, like and null checks", async () => {
    const c = await people();
    expect(ids(await c.where("city", "in", ["Oslo", "Lima"]).find())).toEqual(["p1", "p3", "p5"]);
    expect(ids(await c.where("city", "not in", ["Oslo", "Lima"]).find())).toEqual(["p2", "p4"]);
    expect(ids(await c.where("name", "like", "%e").find())).toEqual(["p4", "p5"]);
    expect(ids(await c.where("city", "is null").find())).toEqual(["p4"]);
    expect(ids(await c.where("city", "is not null").find())).toEqual(["p1", "p2", "p3", "p5"]);
  });

  it("matches nothing for an empty in and everything for an empty not in", async () => {
    const c = await people();
    expect(await c.where("city", "in", []).find()).toEqual([]);
    expect(await c.where("city", "in", []).count()).toBe(0);
    expect(ids(await c.where("city", "not in", []).find())).toEqual(ids(PEOPLE));
  });

  it("combines where calls with AND", async () => {
    const c = await people();
    expect(ids(await c.where("city", "==", "Oslo").where("age", ">", 30).find())).toEqual(["p3"]);
  });

  it("groups with or and not", async () => {
    const c = await people();
    const orQuery = c.query().or(
      (f) => f.where("name", "==", "Ann"),
      (f) => f.where("age", "<", 20),
    );
    expect(ids(await orQuery.find())).toEqual(["p1", "p5"]);
    // OR inside AND keeps its own precedence
    expect(ids(await orQuery.where("age", ">", 20).find())).toEqual(["p1"]);
    expect(
      ids(
        await c
          .query()
          .not((f) => f.where("city", "==", "Oslo"))
          .find(),
      ),
    ).toEqual(["p2", "p4", "p5"]);
    expect(
      ids(
        await c
          .query()
          .not((f) =>
            f.or(
              (g) => g.where("age", "==", 25),
              (g) => g.where("age", "==", 19),
            ),
          )
          .find(),
      ),
    ).toEqual(["p1", "p3"]);
    expect(
      ids(await c.where((f) => f.where("city", "==", "Oslo").where("score", "==", 7)).find()),
    ).toEqual(["p3"]);
  });

  it("returns an empty list when nothing matches", async () => {
    const c = await people();
    expect(await c.where("name", "==", "Nobody").find()).toEqual([]);
  });

  it("returns whole Documents", async () => {
    const c = await people();
    expect(await c.where("name", "==", "Cy").find()).toEqual([PEOPLE[2]]);
  });
});

describe("negative filters and null (pinned Server behaviour, not normalised)", () => {
  it("an explicit null matches != and not in, a missing field only matches not()", async () => {
    const name = uniqueName("nulls");
    await db().sql(`CREATE COLLECTION ${name}`);
    const c = db().collection<{ id: string; b?: string | null }>(name);
    await c.insertMany([
      { id: "1", b: "x" },
      { id: "2", b: null },
      { id: "3", b: "z" },
    ]);
    await db().sql(`INSERT INTO ${name} (id, other) VALUES ('4', 1)`); // field b is missing
    expect(ids(await c.where("b", "!=", "x").find())).toEqual(["2", "3"]);
    expect(ids(await c.where("b", "not in", ["x"]).find())).toEqual(["2", "3"]);
    expect(
      ids(
        await c
          .query()
          .not((f) => f.where("b", "==", "x"))
          .find(),
      ),
    ).toEqual(["2", "3", "4"]);
    expect(ids(await c.where("b", "is null").find())).toEqual(["2", "4"]);
  });
});

describe("Query ordering, paging and count", () => {
  it("orders ascending, descending and by several fields", async () => {
    const c = await people();
    expect((await c.query().orderBy("age").find()).map((d) => d.age)).toEqual([19, 25, 25, 30, 41]);
    expect((await c.query().orderBy("age", "desc").find()).map((d) => d.age)).toEqual([
      41, 30, 25, 25, 19,
    ]);
    expect(
      (await c.query().orderBy("age", "desc").orderBy("name", "desc").find()).map((d) => d.id),
    ).toEqual(["p3", "p1", "p4", "p2", "p5"]);
  });

  it("limits and offsets", async () => {
    const c = await people();
    const ordered = c.query().orderBy("id");
    expect((await ordered.limit(2).find()).map((d) => d.id)).toEqual(["p1", "p2"]);
    expect((await ordered.limit(2).offset(2).find()).map((d) => d.id)).toEqual(["p3", "p4"]);
    expect((await ordered.limit(2).offset(4).find()).map((d) => d.id)).toEqual(["p5"]);
    expect((await ordered.offset(3).find()).map((d) => d.id)).toEqual(["p4", "p5"]);
    expect(await ordered.limit(0).find()).toEqual([]);
    expect(await ordered.limit(2).offset(10).find()).toEqual([]);
  });

  it("filters, orders and pages together", async () => {
    const c = await people();
    const page = await c
      .where("age", ">=", 25)
      .orderBy("age", "desc")
      .orderBy("id")
      .limit(2)
      .offset(1)
      .find();
    expect(page.map((d) => d.id)).toEqual(["p1", "p2"]);
  });

  it("counts, with and without a Filter", async () => {
    const c = await people();
    expect(await c.query().count()).toBe(5);
    expect(await c.where("city", "==", "Oslo").count()).toBe(2);
    expect(await c.where("city", "==", "Mars").count()).toBe(0);
    expect(await c.where("age", "<", 30).orderBy("age").count()).toBe(3);
  });

  it("counts zero in an empty Collection", async () => {
    const name = uniqueName("empty");
    await db().sql(`CREATE COLLECTION ${name}`);
    expect(await db().collection(name).query().count()).toBe(0);
  });

  it("lets a half-built query be reused", async () => {
    const c = await people();
    const oslo = c.where("city", "==", "Oslo");
    expect(await oslo.count()).toBe(2);
    expect(await oslo.where("age", ">", 30).count()).toBe(1);
    expect(await oslo.count()).toBe(2);
  });

  it("rejects an invalid limit before sending", () => {
    const q = db().collection("whatever").query();
    expect(() => q.limit(-1)).toThrow(ValidationError);
    expect(() => q.offset(Number.MAX_SAFE_INTEGER + 2)).toThrow(ValidationError);
  });
});

const HOSTILE = [
  "it's",
  "''",
  "\\",
  "\\'",
  "'; DROP COLLECTION victim; --",
  "') ; SELECT 1; --",
  "' OR '1'='1",
  "' OR 1=1 --",
  "x') OR ('1'='1",
  '"quoted" and \\"escaped\\"',
  "line1\nline2\r\nline3",
  "emoji 😀 and é and 日本語",
  "$$ dollars $$",
  "/* comment */ -- trailing",
  "",
];

describe("a hostile Filter value never changes which Documents match", () => {
  type Item = { id: string; label: string };

  async function collectionWith(labels: string[]) {
    const name = uniqueName("hostile");
    await db().sql(`CREATE COLLECTION ${name}`);
    const items = db().collection<Item>(name);
    // Distinct labels stored; every other Document keeps the Collection non-trivial.
    await items.insertMany(labels.map((label, i) => ({ id: `i${i}`, label })));
    return items;
  }

  it("matches exactly the Documents holding that value, for every operator, on fixed payloads", async () => {
    const items = await collectionWith(["safe", "other", ...HOSTILE]);
    const total = HOSTILE.length + 2;
    for (const payload of HOSTILE) {
      const exact = (await items.where("label", "==", payload).find()).map((d) => d.label);
      expect(exact).toEqual([payload]);
      expect(await items.where("label", "!=", payload).count()).toBe(total - 1);
      expect((await items.where("label", "in", [payload, "safe"]).find()).length).toBe(2);
      expect(await items.where("label", "not in", [payload]).count()).toBe(total - 1);
      expect(
        await items
          .query()
          .or(
            (f) => f.where("label", "==", payload),
            (f) => f.where("label", "==", "safe"),
          )
          .count(),
      ).toBe(2);
    }
    // The Collection survived every payload.
    expect(await items.query().count()).toBe(total);
  });

  it("holds for arbitrary generated strings (property)", async () => {
    const items = await collectionWith(["safe", "other"]);
    let stored = 2;
    const held = new Map<string, number>([
      ["safe", 1],
      ["other", 1],
    ]);
    const wellFormed = (s: string) => (s as unknown as { isWellFormed(): boolean }).isWellFormed();
    const punctuation = fc.string({
      unit: fc.constantFrom("'", '"', "\\", ";", "-", "/", "*", ")", "(", "%", "_", "x", " "),
    });
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.string({ unit: "binary" }), punctuation), async (raw) => {
        fc.pre(wellFormed(raw)); // the serializer rejects lone surrogates by design
        const doc = await items.insert({ id: `h_${randomUUID()}`, label: raw });
        stored += 1;
        held.set(raw, (held.get(raw) ?? 0) + 1);
        // Equality finds exactly the Documents holding the value (this one, plus any repeat).
        const found = await items.where("label", "==", raw).find();
        expect(found.every((d) => d.label === raw)).toBe(true);
        expect(found.length).toBe(held.get(raw));
        expect(found.map((d) => d.id)).toContain(doc.id);
        // Nothing else was matched, changed or removed.
        expect(await items.where("label", "!=", raw).count()).toBe(stored - (held.get(raw) ?? 0));
        expect(await items.query().count()).toBe(stored);
        expect(
          await items.where("label", "in", [raw]).where("label", "not in", [raw]).count(),
        ).toBe(0);
      }),
      { numRuns: 30 },
    );
  }, 120_000);
});
