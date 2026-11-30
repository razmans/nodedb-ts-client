import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { serializeField, serializeValue, ValidationError } from "../../src/index.js";

// Independent reader: strips the outer SQL literal ('' -> ') and parses the JSON inside.
function readJsonLiteral(sql: string): unknown {
  expect(sql.startsWith("'") && sql.endsWith("'")).toBe(true);
  const inner = sql.slice(1, -1);
  // After removing every doubled quote there must be no lone quote left: one literal only.
  const undoubled = inner.replaceAll("''", "\0Q");
  expect(undoubled.includes("'")).toBe(false);
  return JSON.parse(inner.replaceAll("''", "'"));
}

describe("serializeField scalars", () => {
  it("behaves exactly like serializeValue for scalars", () => {
    for (const v of ["it's", 1, 1.5, true, null, 5n, new Date("2024-01-02T03:04:05Z")]) {
      expect(serializeField(v)).toBe(serializeValue(v));
    }
  });
});

describe("serializeField arrays", () => {
  it("emits ARRAY[...] with serialized elements", () => {
    expect(serializeField([])).toBe("ARRAY[]");
    expect(serializeField(["a", 1, true, null])).toBe("ARRAY['a', 1, true, NULL]");
    expect(serializeField([[1, 2], [3]])).toBe("ARRAY[ARRAY[1, 2], ARRAY[3]]");
    expect(serializeField([new Date("2024-01-02T03:04:05Z"), 7n])).toBe(
      "ARRAY['2024-01-02T03:04:05.000Z', 7]",
    );
  });

  it("sends an object element as a JSON string literal", () => {
    expect(serializeField([{ k: "v" }])).toBe(`ARRAY['{"k":"v"}']`);
  });

  it("escapes hostile strings in elements", () => {
    expect(serializeField(["'); DROP COLLECTION x; --"])).toBe(
      "ARRAY['''); DROP COLLECTION x; --']",
    );
  });
});

describe("serializeField objects", () => {
  it("emits a JSON string literal", () => {
    expect(serializeField({ a: 1, b: { c: "d" }, e: [1, 2.5, null, true] })).toBe(
      `'{"a":1,"b":{"c":"d"},"e":[1,2.5,null,true]}'`,
    );
    expect(serializeField({})).toBe("'{}'");
  });

  it("writes Date as ISO string and bigint as an exact number literal inside JSON", () => {
    expect(serializeField({ d: new Date("2024-01-02T03:04:05Z"), big: 9007199254740993n })).toBe(
      `'{"d":"2024-01-02T03:04:05.000Z","big":9007199254740993}'`,
    );
  });

  it("keeps hostile strings inside the literal, at any depth (property)", () => {
    const hostile = fc.oneof(
      fc.constantFrom("'", "''", "\\", "\\'", "'; DROP COLLECTION x; --", '"', '\\"', "\n", "$$"),
      fc.string({ unit: "binary" }),
    );
    const safe = hostile.filter(
      (s) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s),
    );
    const doc = fc.letrec((tie) => ({
      v: fc.oneof(
        { depthSize: "small" },
        safe,
        fc.boolean(),
        fc.integer(),
        fc.constant(null),
        fc.array(tie("v"), { maxLength: 3 }),
        fc.dictionary(safe, tie("v"), { maxKeys: 3 }),
      ),
    })).v;
    fc.assert(
      fc.property(fc.dictionary(safe, doc, { maxKeys: 4 }), (obj) => {
        const sql = serializeField(obj);
        expect(readJsonLiteral(sql)).toEqual(JSON.parse(JSON.stringify(obj)));
      }),
      { numRuns: 2000 },
    );
  });
});

describe("serializeField rejects unsupported values, also when nested", () => {
  const bad: [string, unknown][] = [
    ["undefined", undefined],
    ["object holding undefined", { a: undefined }],
    ["nested undefined", { a: { b: [undefined] } }],
    ["array holding undefined", [undefined]],
    ["NaN in object", { a: Number.NaN }],
    ["Infinity in array", [Number.POSITIVE_INFINITY]],
    ["function", { f: () => 1 }],
    ["symbol", { s: Symbol("x") }],
    ["Map", { m: new Map() }],
    ["Set in array", [new Set()]],
    ["class instance", new (class P {})()],
    ["invalid Date nested", { d: new Date(Number.NaN) }],
    ["lone surrogate nested", { a: ["x\ud83dy"] }],
    ["lone surrogate in key", { "\ud83d": 1 }],
    ["boxed number", { n: Object(1) }],
    ["Uint8Array", { b: new Uint8Array(2) }],
  ];
  it.each(bad)("throws ValidationError for %s", (_n, v) => {
    expect(() => serializeField(v)).toThrow(ValidationError);
  });

  it("rejects cycles and excessive depth", () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(() => serializeField(a)).toThrow(ValidationError);
    const arr: unknown[] = [];
    arr.push(arr);
    expect(() => serializeField(arr)).toThrow(ValidationError);
    let deep: unknown = 1;
    for (let i = 0; i < 200; i++) deep = { d: deep };
    expect(() => serializeField(deep)).toThrow(ValidationError);
  });

  it("accepts an object with a null prototype", () => {
    const o = Object.create(null) as Record<string, unknown>;
    o.a = 1;
    expect(serializeField(o)).toBe(`'{"a":1}'`);
  });
});
