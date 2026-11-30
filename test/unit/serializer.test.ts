import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { quoteIdentifier, serializeValue, ValidationError } from "../../src/index.js";

// Independent reference reader for a single SQL string literal (standard SQL rules,
// verified against NodeDB 0.6.2: '' is a quote, backslash is literal). Returns the decoded
// text only if the whole input is exactly one literal, otherwise null.
function readSingleLiteral(sql: string): string | null {
  if (!sql.startsWith("'")) return null;
  let out = "";
  let i = 1;
  while (i < sql.length) {
    if (sql[i] === "'") {
      if (sql[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      return i === sql.length - 1 ? out : null;
    }
    out += sql[i];
    i += 1;
  }
  return null;
}

const hostileFragments = [
  "'",
  "''",
  "\\",
  "\\'",
  "--",
  "/*",
  "*/",
  ";",
  "'; DROP COLLECTION users; --",
  "\0",
  "\n",
  "\r\n",
  " ",
  "😀",
  "é",
  '"',
  "$$",
  "E'",
];

const hostileString = fc
  .array(
    fc.oneof(
      fc.constantFrom(...hostileFragments),
      fc.string({ unit: "binary" }),
      fc.string({ unit: "grapheme" }),
    ),
    { maxLength: 12 },
  )
  .map((parts) => parts.join(""))
  .filter((s) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s));

describe("serializeValue strings", () => {
  it("serializes a plain string as a quoted literal", () => {
    expect(serializeValue("hello")).toBe("'hello'");
  });

  it("doubles single quotes and leaves backslashes alone", () => {
    expect(serializeValue("it's")).toBe("'it''s'");
    expect(serializeValue("a\\b")).toBe("'a\\b'");
    expect(serializeValue("\\'")).toBe("'\\'''");
  });

  it("keeps any hostile payload inside exactly one literal (property)", () => {
    fc.assert(
      fc.property(hostileString, (s) => {
        expect(readSingleLiteral(serializeValue(s))).toBe(s);
      }),
      { numRuns: 5000 },
    );
  });

  it("handles very long strings", () => {
    const s = `${"'; --".repeat(50_000)}\0`;
    expect(readSingleLiteral(serializeValue(s))).toBe(s);
  });

  it("rejects lone surrogates, which cannot be sent as UTF-8 JSON", () => {
    expect(() => serializeValue("a\ud83db")).toThrow(ValidationError);
  });
});

describe("serializeValue other scalars", () => {
  it("serializes null and booleans", () => {
    expect(serializeValue(null)).toBe("NULL");
    expect(serializeValue(true)).toBe("true");
    expect(serializeValue(false)).toBe("false");
  });

  it("serializes finite numbers as bare literals that round-trip", () => {
    expect(serializeValue(0)).toBe("0");
    expect(serializeValue(-0)).toBe("0");
    expect(serializeValue(-5)).toBe("-5");
    expect(serializeValue(0.1)).toBe("0.1");
    expect(serializeValue(1e21)).toBe("1e+21");
    fc.assert(
      fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), (n) => {
        const out = serializeValue(n);
        expect(out).toMatch(/^-?\d+(\.\d+)?(e[+-]\d+)?$/);
        expect(Number(out) === n).toBe(true); // -0 deliberately serializes as 0
      }),
      { numRuns: 3000 },
    );
  });

  it("serializes bigint as digits", () => {
    expect(serializeValue(9007199254740993n)).toBe("9007199254740993");
    expect(serializeValue(-12n)).toBe("-12");
  });

  it("serializes Date as an ISO-8601 UTC string literal", () => {
    expect(serializeValue(new Date("2024-01-02T03:04:05.678Z"))).toBe("'2024-01-02T03:04:05.678Z'");
  });

  it("rejects an invalid Date", () => {
    expect(() => serializeValue(new Date(Number.NaN))).toThrow(ValidationError);
  });
});

describe("serializeValue rejects unsupported values", () => {
  const bad: [string, unknown][] = [
    ["undefined", undefined],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
    ["function", () => 1],
    ["symbol", Symbol("x")],
    ["object", { a: 1 }],
    ["array", [1]],
    ["Map", new Map()],
    ["boxed string", Object("x")],
    ["boxed number", Object(1)],
  ];
  it.each(bad)("throws ValidationError for %s", (_name, value) => {
    expect(() => serializeValue(value)).toThrow(ValidationError);
  });

  it("never lets an unknown value through (property)", () => {
    fc.assert(
      fc.property(fc.anything({ withBigInt: false, withDate: false }), (v) => {
        if (v === null || typeof v === "string" || typeof v === "boolean") return;
        if (typeof v === "number" && Number.isFinite(v)) return;
        expect(() => serializeValue(v)).toThrow(ValidationError);
      }),
      { numRuns: 2000 },
    );
  });
});

describe("quoteIdentifier", () => {
  it("double-quotes valid identifiers, preserving case", () => {
    expect(quoteIdentifier("users")).toBe('"users"');
    expect(quoteIdentifier("Users_2")).toBe('"Users_2"');
    expect(quoteIdentifier("_x")).toBe('"_x"');
    expect(quoteIdentifier("select")).toBe('"select"');
  });

  it.each([
    "",
    "1abc",
    "a b",
    "a-b",
    'a"b',
    "a'b",
    "a;b",
    "a--b",
    "a.b",
    "é",
    "a\0",
    "a\n",
    "x".repeat(64),
  ])("rejects %j", (name) => {
    expect(() => quoteIdentifier(name)).toThrow(ValidationError);
  });

  it("rejects non-strings", () => {
    for (const v of [undefined, null, 1, {}, Symbol("s")]) {
      expect(() => quoteIdentifier(v as never)).toThrow(ValidationError);
    }
  });

  it("any accepted identifier yields a single quoted token (property)", () => {
    fc.assert(
      fc.property(hostileString, (s) => {
        try {
          const q = quoteIdentifier(s);
          expect(q).toMatch(/^"[A-Za-z_][A-Za-z0-9_]{0,62}"$/);
        } catch (e) {
          expect(e).toBeInstanceOf(ValidationError);
        }
      }),
      { numRuns: 3000 },
    );
  });
});

describe("ValidationError", () => {
  it("is an Error subclass with a stable name and code", () => {
    const e = new ValidationError("nope");
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe("ValidationError");
    expect(e.code).toBe("VALIDATION_ERROR");
    expect(e.message).toBe("nope");
  });
});
