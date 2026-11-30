import { describe, expect, it } from "vitest";
import { ValidationError } from "../../src/errors.js";
import { createQuery } from "../../src/query-builder.js";

type User = { id: string; name: string; age: number; tags: string[] | null };

function setup(reply: Record<string, unknown>[] = [{ affected: 2 }]) {
  const sent: string[] = [];
  const run = async (sql: string) => {
    sent.push(sql);
    return reply;
  };
  return { sent, query: createQuery<User>("users", run) };
}

describe("bulk write SQL", () => {
  it("updateWhere sends one UPDATE with the Filter and returns the affected count", async () => {
    const { sent, query } = setup([{ affected: 3 }]);
    const n = await query.where("age", ">", 3).updateWhere({ name: "it's", tags: ["a"] });
    expect(n).toBe(3);
    expect(sent).toEqual([
      `UPDATE "users" SET "name" = 'it''s', "tags" = ARRAY['a'] WHERE "age" > 3`,
    ]);
  });

  it("deleteWhere sends one DELETE and returns the affected count", async () => {
    const { sent, query } = setup([{ affected: 4 }]);
    expect(await query.where("name", "==", "x'; DROP").deleteWhere()).toBe(4);
    expect(sent).toEqual([`DELETE FROM "users" WHERE "name" = 'x''; DROP'`]);
  });

  it("normalises a numeric-string affected count to a number", async () => {
    const { query } = setup([{ affected: "7" }]);
    expect(await query.where("age", ">", 1).deleteWhere()).toBe(7);
  });

  it("{ all: true } sends the statement with no WHERE", async () => {
    const { sent, query } = setup();
    await query.deleteWhere({ all: true });
    await query.updateWhere({ age: 1 }, { all: true });
    expect(sent).toEqual([`DELETE FROM "users"`, `UPDATE "users" SET "age" = 1`]);
  });

  it("{ all: true } does not widen a Filter that has conditions", async () => {
    const { sent, query } = setup();
    await query.where("age", "==", 1).deleteWhere({ all: true });
    expect(sent).toEqual([`DELETE FROM "users" WHERE "age" = 1`]);
  });

  it("an empty Filter throws ValidationError before anything is sent", async () => {
    const { sent, query } = setup();
    await expect(query.deleteWhere()).rejects.toBeInstanceOf(ValidationError);
    await expect(query.updateWhere({ age: 1 })).rejects.toBeInstanceOf(ValidationError);
    await expect(query.deleteWhere({})).rejects.toBeInstanceOf(ValidationError);
    await expect(query.deleteWhere({ all: false })).rejects.toBeInstanceOf(ValidationError);
    expect(sent).toEqual([]);
  });

  it("an empty group or an or() with no branches never reaches a bulk write as match-all", async () => {
    const { sent, query } = setup();
    expect(() => query.where((f) => f)).toThrow(ValidationError);
    expect(() => query.or()).toThrow(ValidationError);
    expect(() => query.not((f) => f)).toThrow(ValidationError);
    expect(sent).toEqual([]);
  });

  it("`in []` is a non-empty Filter that matches nothing, so it is allowed", async () => {
    const { sent, query } = setup([{ affected: 0 }]);
    expect(await query.where("name", "in", []).deleteWhere()).toBe(0);
    expect(sent).toEqual([`DELETE FROM "users" WHERE 1 = 0`]);
  });

  it("rejects limit, offset and orderBy before sending (the Server does not support them)", async () => {
    const { sent, query } = setup();
    const q = query.where("age", ">", 1);
    for (const bad of [q.limit(1), q.offset(1), q.orderBy("age")]) {
      await expect(bad.deleteWhere()).rejects.toBeInstanceOf(ValidationError);
      await expect(bad.updateWhere({ age: 1 })).rejects.toBeInstanceOf(ValidationError);
    }
    expect(sent).toEqual([]);
  });

  it("applies the update patch rules before sending", async () => {
    const { sent, query } = setup();
    const q = query.where("age", ">", 1);
    await expect(q.updateWhere({})).rejects.toBeInstanceOf(ValidationError);
    await expect(q.updateWhere({ id: "x" } as never)).rejects.toBeInstanceOf(ValidationError);
    await expect(q.updateWhere({ name: undefined } as never)).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(q.updateWhere(null as never)).rejects.toBeInstanceOf(ValidationError);
    await expect(q.updateWhere([] as never)).rejects.toBeInstanceOf(ValidationError);
    expect(sent).toEqual([]);
  });

  it("counts an empty Server reply as 0 affected (observed for writes that match nothing)", async () => {
    const { query } = setup([]);
    expect(await query.where("age", ">", 1).deleteWhere()).toBe(0);
    expect(await query.where("age", ">", 1).updateWhere({ age: 2 })).toBe(0);
  });

  it("throws a ProtocolError when a non-empty Server reply has no valid affected count", async () => {
    for (const reply of [
      [{}],
      [{ affected: "x" }],
      [{ affected: -1 }],
      [{ affected: 1 }, { affected: 2 }],
    ]) {
      const { query } = setup(reply);
      await expect(query.where("age", ">", 1).deleteWhere()).rejects.toMatchObject({
        name: "ProtocolError",
      });
    }
  });
});
