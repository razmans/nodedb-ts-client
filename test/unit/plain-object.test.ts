import { describe, expect, it } from "vitest";
import { createCollection } from "../../src/collection.js";
import { ValidationError } from "../../src/index.js";
import { createQuery } from "../../src/query-builder.js";

class Point {
  id = "p";
  x = 1;
}

const hostile: [string, unknown][] = [
  ["class instance", new Point()],
  ["Map", new Map([["id", "a"]])],
  ["Set", new Set(["id"])],
  ["boxed String", new String("x")],
  ["boxed Number", new Number(1)],
  ["Date", new Date()],
  ["array", [{ id: "a" }]],
  ["null", null],
  ["function", () => 1],
];

function setup() {
  const sent: string[] = [];
  const run = async (sql: string) => {
    sent.push(sql);
    return [];
  };
  return { sent, col: createCollection<{ id: string; x?: number }, false>("things", run) };
}

describe("top-level Document and patch must be plain objects", () => {
  it.each(hostile)("rejects a %s everywhere before sending", async (_name, value) => {
    const { sent, col } = setup();
    const v = value as never;
    await expect(col.insert(v)).rejects.toThrow(ValidationError);
    await expect(col.insertMany([v])).rejects.toThrow(ValidationError);
    await expect(col.upsert(v)).rejects.toThrow(ValidationError);
    await expect(col.update("a", v)).rejects.toThrow(ValidationError);
    await expect(
      createQuery<{ id: string }>("things", async () => [])
        .where("id", "==", "a")
        .updateWhere(v),
    ).rejects.toThrow(ValidationError);
    expect(sent).toHaveLength(0);
  });

  it("still accepts a plain object and a null-prototype object", async () => {
    const { sent, col } = setup();
    await col.insert({ id: "a", x: 1 }).catch(() => undefined);
    await col.insert(Object.assign(Object.create(null), { id: "b" })).catch(() => undefined);
    expect(sent).toHaveLength(2);
  });
});
