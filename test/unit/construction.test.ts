import { describe, expect, it } from "vitest";
import * as api from "../../src/index.js";
import { ValidationError } from "../../src/index.js";

const sent: string[] = [];
const q = api.createQuery<{ id: string }>("users", async (sql) => {
  sent.push(sql);
  return [];
});

describe("Query and Filter cannot be built from raw SQL by a public caller", () => {
  it("does not export the classes as values", () => {
    expect("Filter" in api).toBe(false);
    expect("Query" in api).toBe(false);
  });

  it("refuses the constructor reached through an instance", () => {
    const FilterCtor = q.toFilter().constructor as new (...a: unknown[]) => unknown;
    const QueryCtor = q.constructor as new (...a: unknown[]) => unknown;
    expect(() => new FilterCtor(["1=1; DROP COLLECTION x"])).toThrow();
    expect(() => new FilterCtor(undefined, ["1=1; DROP COLLECTION x"])).toThrow();
    expect(() => new QueryCtor('"users"', async () => [], ["1=1; DROP COLLECTION x"])).toThrow();
    expect(() => new QueryCtor(Symbol("guess"), '"users"', async () => [], ["1=1"])).toThrow();
  });

  it("createQuery quotes and validates the table name", async () => {
    expect(() => api.createQuery('users"; DROP COLLECTION x; --', async () => [])).toThrow(
      ValidationError,
    );
    await q.find();
    expect(sent.at(-1)).toBe('SELECT * FROM "users"');
  });

  it("the supported paths still work", async () => {
    await q.where((f) => f.where("id", "==", "a").or((b) => b.where("id", "==", "b"))).find();
    expect(sent.at(-1)).toBe(`SELECT * FROM "users" WHERE "id" = 'a' AND "id" = 'b'`);
  });
});
