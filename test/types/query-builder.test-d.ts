import { describe, expectTypeOf, it } from "vitest";
import * as api from "../../src/index.js";
import { type AnyDocument, createClient, type Filter, type Query } from "../../src/index.js";

type User = {
  id: string;
  name: string;
  age: number;
  email: string | null;
  tags: string[];
  nickname?: string;
};

const users = createClient({ url: "http://localhost", credential: "x" }).collection<User>("users");
const any = createClient({ url: "http://localhost", credential: "x" }).collection("anything");

// These tests run through `tsc --noEmit` (npm run typecheck); the bodies are never executed.
describe("compile-time checking", () => {
  it("accepts well-typed filters", () => {
    expectTypeOf(users.where("name", "==", "a")).toEqualTypeOf<Query<User>>();
    users.where("age", ">", 1);
    users.where("age", "in", [1, 2]);
    users.where("name", "like", "a%");
    users.where("email", "is null");
    users.where("nickname", "==", "x");
    users.where("email", "==", "a@b.c");
    users.where((f) => f.where("age", "<", 1));
    users.query().orderBy("age", "desc").limit(1).offset(0);
  });

  it("find returns Documents of the declared type", () => {
    expectTypeOf(users.query().find()).toEqualTypeOf<Promise<User[]>>();
    expectTypeOf(users.query().count()).toEqualTypeOf<Promise<number>>();
  });

  it("rejects unknown fields", () => {
    // @ts-expect-error no such field
    users.where("nope", "==", 1);
    // @ts-expect-error no such field
    users.query().orderBy("nope");
  });

  it('rejects a single "=" as an operator', () => {
    // @ts-expect-error equality is written "=="
    users.where("age", "=", 18);
  });

  it("rejects values of the wrong type", () => {
    // @ts-expect-error age is a number
    users.where("age", "==", "18");
    // @ts-expect-error name is a string
    users.where("name", "in", [1, 2]);
    // @ts-expect-error null goes through is null
    users.where("email", "==", null);
    // @ts-expect-error a list needs array
    users.where("age", "in", 5);
  });

  it("rejects operators a field cannot take", () => {
    // @ts-expect-error like only on strings
    users.where("age", "like", "1%");
    // @ts-expect-error tags are not ordered
    users.where("tags", ">", ["a"]);
    // @ts-expect-error unknown operator
    users.where("age", "~", 1);
    // @ts-expect-error is null takes no value
    users.where("age", "is null", 1);
  });

  it("applies the same checks inside or and not", () => {
    // @ts-expect-error unknown field in a branch
    users.query().or((f) => f.where("nope", "==", 1));
    // @ts-expect-error wrong value in a branch
    users.query().not((f) => f.where("age", "==", "x"));
  });

  it("is permissive for an untyped Collection", () => {
    any.where("whatever", "==", 1);
    any.where("whatever", ">", "x");
    expectTypeOf(any.query().find()).toEqualTypeOf<Promise<AnyDocument[]>>();
  });
});

describe("Filter and Query are types only", () => {
  it("cannot be constructed by a public caller", () => {
    // @ts-expect-error exported with `export type`, so there is no value to construct
    new api.Filter<User>(["1=1; DROP COLLECTION x"]);
    // @ts-expect-error likewise
    new api.Query<User>('"users"', async () => []);
    const f: Filter<User> | undefined = undefined;
    const q: Query<User> | undefined = undefined;
    void f;
    void q;
  });
});
