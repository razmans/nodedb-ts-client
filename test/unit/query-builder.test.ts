import { describe, expect, it } from "vitest";
import { ValidationError } from "../../src/errors.js";
import { createQuery } from "../../src/query-builder.js";

type User = { id: string; name: string; age: number; email: string | null };

function setup() {
  const sent: string[] = [];
  const run = async (sql: string) => {
    sent.push(sql);
    return [] as Record<string, unknown>[];
  };
  return { sent, query: createQuery<User>("users", run) };
}

describe("query builder SQL", () => {
  it("selects every Document when there is no Filter", async () => {
    const { sent, query } = setup();
    await query.find();
    expect(sent).toEqual(['SELECT * FROM "users"']);
  });

  it("serializes a comparison through the serializer", async () => {
    const { sent, query } = setup();
    await query.where("name", "==", "it's").find();
    expect(sent).toEqual([`SELECT * FROM "users" WHERE "name" = 'it''s'`]);
  });

  it('writes "==" as the SQL equality sign', async () => {
    const { sent, query } = setup();
    await query.where("name", "==", "chicken").find();
    expect(sent).toEqual([`SELECT * FROM "users" WHERE "name" = 'chicken'`]);
  });

  it('rejects a single "=" and says to use "=="', () => {
    const { sent, query } = setup();
    const attempt = () => query.where("name", "=" as "==", "chicken");
    expect(attempt).toThrow(ValidationError);
    expect(attempt).toThrow(/"=="/);
    expect(sent).toEqual([]);
  });

  const sqlOf = async (
    build: (q: ReturnType<typeof setup>["query"]) => ReturnType<typeof setup>["query"],
  ) => {
    const { sent, query } = setup();
    await build(query).find();
    return sent[0];
  };
  const where = (condition: string) => `SELECT * FROM "users" WHERE ${condition}`;

  it("renders every operator", async () => {
    expect(await sqlOf((q) => q.where("age", "!=", 3))).toBe(where('"age" <> 3'));
    expect(await sqlOf((q) => q.where("age", ">", 3))).toBe(where('"age" > 3'));
    expect(await sqlOf((q) => q.where("age", ">=", 3))).toBe(where('"age" >= 3'));
    expect(await sqlOf((q) => q.where("age", "<", 3))).toBe(where('"age" < 3'));
    expect(await sqlOf((q) => q.where("age", "<=", 3))).toBe(where('"age" <= 3'));
    expect(await sqlOf((q) => q.where("age", "in", [1, 2]))).toBe(where('"age" IN (1, 2)'));
    expect(await sqlOf((q) => q.where("age", "not in", [1, 2]))).toBe(where('"age" NOT IN (1, 2)'));
    expect(await sqlOf((q) => q.where("name", "like", "a%"))).toBe(where(`"name" LIKE 'a%'`));
    expect(await sqlOf((q) => q.where("email", "is null"))).toBe(where('"email" IS NULL'));
    expect(await sqlOf((q) => q.where("email", "is not null"))).toBe(where('"email" IS NOT NULL'));
  });

  it("combines several where calls with AND", async () => {
    expect(await sqlOf((q) => q.where("age", ">", 1).where("age", "<", 9))).toBe(
      where('"age" > 1 AND "age" < 9'),
    );
  });

  it("groups with or and not, keeping precedence explicit", async () => {
    expect(
      await sqlOf((q) =>
        q.where("age", ">", 1).or(
          (f) => f.where("name", "==", "a"),
          (f) => f.where("name", "==", "b").where("age", "<", 5),
        ),
      ),
    ).toBe(where(`"age" > 1 AND ("name" = 'a' OR ("name" = 'b' AND "age" < 5))`));
    expect(await sqlOf((q) => q.not((f) => f.where("name", "==", "a")))).toBe(
      where(`NOT ("name" = 'a')`),
    );
    expect(await sqlOf((q) => q.where((f) => f.where("age", ">", 1).where("age", "<", 5)))).toBe(
      where('"age" > 1 AND "age" < 5'),
    );
  });

  it("treats an empty in as match-nothing and an empty not in as match-everything", async () => {
    expect(await sqlOf((q) => q.where("age", "in", []))).toBe(where("1 = 0"));
    expect(await sqlOf((q) => q.where("age", "not in", []))).toBe(where("1 = 1"));
  });

  it("orders, limits and offsets", async () => {
    const { sent, query } = setup();
    await query.orderBy("age", "desc").orderBy("name").limit(10).offset(20).find();
    expect(sent).toEqual([
      'SELECT * FROM "users" ORDER BY "age" DESC, "name" ASC LIMIT 10 OFFSET 20',
    ]);
  });

  it("counts, ignoring order", async () => {
    const sent: string[] = [];
    const query = createQuery<User>("users", async (sql) => {
      sent.push(sql);
      return [{ n: 7 }];
    });
    expect(await query.where("age", ">", 1).orderBy("age").count()).toBe(7);
    expect(sent).toEqual(['SELECT COUNT(*) AS "n" FROM "users" WHERE "age" > 1']);
  });

  it("never changes a builder it was called on", async () => {
    const { sent, query } = setup();
    const adults = query.where("age", ">=", 18);
    const named = adults.where("name", "==", "a");
    const ordered = adults.orderBy("age");
    await adults.find();
    await named.find();
    await ordered.find();
    expect(sent).toEqual([
      where('"age" >= 18'),
      where(`"age" >= 18 AND "name" = 'a'`),
      `${where('"age" >= 18')} ORDER BY "age" ASC`,
    ]);
  });

  it("rejects bad input before sending anything", () => {
    const { sent, query } = setup();
    const bad: (() => unknown)[] = [
      () => query.limit(-1),
      () => query.limit(1.5),
      () => query.limit(Number.NaN),
      () => query.limit(2 ** 53),
      () => query.offset(-1),
      () => query.offset("1" as unknown as number),
      () => query.where("na me" as "name", "==", "x"),
      () => query.where("name", "==", null as unknown as string),
      () => query.where("name", "==", undefined as unknown as string),
      () => query.where("age", "in", [1, null as unknown as number]),
      () => query.where("age", "in", "1" as unknown as number[]),
      () => query.where("name", "like", 5 as unknown as string),
      () => query.where("age", "~" as "==", 1),
      () => query.where((f) => f),
      () => query.or(),
      () => query.or((f) => f),
      () => query.not((f) => f),
      () => query.orderBy("age", "up" as "asc"),
      () => query.orderBy("a-b" as "age"),
    ];
    for (const attempt of bad) expect(attempt).toThrow(ValidationError);
    expect(sent).toEqual([]);
  });

  it("refuses count with limit or offset", async () => {
    const { query } = setup();
    await expect(query.limit(1).count()).rejects.toThrow(ValidationError);
    await expect(query.offset(1).count()).rejects.toThrow(ValidationError);
  });
});
