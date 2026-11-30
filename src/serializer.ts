import { ValidationError } from "./errors.js";

// The Server has no bind parameters, so every value becomes SQL text here.
// Rules (verified against NodeDB 0.6.2): a single quote is escaped by doubling it, and a
// backslash is a plain character, so it must NOT be doubled.

// A high surrogate not followed by a low one, or a low surrogate not preceded by a high one.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value === "object" ? "object" : typeof value;
}

function quoteString(value: string): string {
  if (LONE_SURROGATE.test(value)) {
    throw new ValidationError("String contains a lone surrogate and cannot be encoded as UTF-8");
  }
  return `'${value.replaceAll("'", "''")}'`;
}

/** Serialize one scalar to a SQL literal. Anything else throws `ValidationError`. */
export function serializeValue(value: unknown): string {
  switch (typeof value) {
    case "string":
      return quoteString(value);
    case "number":
      if (!Number.isFinite(value)) {
        throw new ValidationError(`Cannot serialize non-finite number (${String(value)})`);
      }
      // String() yields only digits, '.', '-', and e+/-; -0 becomes "0".
      return String(value);
    case "bigint":
      return value.toString();
    case "boolean":
      return value ? "true" : "false";
    case "object":
      if (value === null) return "NULL";
      if (value instanceof Date) {
        if (Number.isNaN(value.getTime()))
          throw new ValidationError("Cannot serialize an invalid Date");
        return quoteString(value.toISOString());
      }
      throw new ValidationError(`Cannot serialize ${describe(value)} as a scalar`);
    default:
      throw new ValidationError(`Cannot serialize ${typeof value}`);
  }
}

/**
 * Validate a collection or field name against a conservative pattern and double-quote it.
 * Quoted names are case-sensitive on the Server, so the name is used exactly as given.
 */
export function quoteIdentifier(name: string): string {
  if (typeof name !== "string" || !IDENTIFIER.test(name)) {
    throw new ValidationError(
      `Invalid identifier: must match ${IDENTIFIER.source} (ASCII letters, digits, underscore; max 63 chars)`,
    );
  }
  return `"${name}"`;
}

const MAX_DEPTH = 64;

/** True for `{}` literals and null-prototype objects; false for class instances, Map, Set, boxed values. */
export function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function jsonString(value: string): string {
  if (LONE_SURROGATE.test(value)) {
    throw new ValidationError("String contains a lone surrogate and cannot be encoded as UTF-8");
  }
  return JSON.stringify(value);
}

// Our own JSON writer, because JSON.stringify drops undefined, turns NaN into null and throws
// on bigint. Every value is checked, so nothing is silently changed.
function toJson(value: unknown, depth: number, path: object[]): string {
  if (depth > MAX_DEPTH)
    throw new ValidationError(`Value is nested deeper than ${MAX_DEPTH} levels`);
  switch (typeof value) {
    case "string":
      return jsonString(value);
    case "number":
      if (!Number.isFinite(value)) {
        throw new ValidationError(`Cannot serialize non-finite number (${String(value)})`);
      }
      return String(value);
    case "bigint":
      return value.toString();
    case "boolean":
      return value ? "true" : "false";
    case "object": {
      if (value === null) return "null";
      if (value instanceof Date) {
        if (Number.isNaN(value.getTime()))
          throw new ValidationError("Cannot serialize an invalid Date");
        return JSON.stringify(value.toISOString());
      }
      if (path.includes(value)) throw new ValidationError("Cannot serialize a circular structure");
      const next = [...path, value];
      if (Array.isArray(value)) {
        return `[${value.map((item) => toJson(item, depth + 1, next)).join(",")}]`;
      }
      if (!isPlainObject(value)) {
        throw new ValidationError(`Cannot serialize ${describe(value)} as a JSON value`);
      }
      const members = Object.keys(value).map(
        (key) => `${jsonString(key)}:${toJson(value[key], depth + 1, next)}`,
      );
      return `{${members.join(",")}}`;
    }
    default:
      throw new ValidationError(`Cannot serialize ${typeof value}`);
  }
}

function serializeElement(value: unknown, depth: number, path: object[]): string {
  if (depth > MAX_DEPTH)
    throw new ValidationError(`Value is nested deeper than ${MAX_DEPTH} levels`);
  if (Array.isArray(value)) {
    if (path.includes(value)) throw new ValidationError("Cannot serialize a circular structure");
    const next = [...path, value];
    return `ARRAY[${value.map((item) => serializeElement(item, depth + 1, next)).join(", ")}]`;
  }
  if (typeof value === "object" && value !== null && !(value instanceof Date)) {
    return quoteString(toJson(value, depth, path));
  }
  return serializeValue(value);
}

/**
 * Serialize a Document field value: a scalar as `serializeValue` does, an array as `ARRAY[...]`,
 * and a plain object as a JSON string literal (the form the Server accepts at any depth in both
 * INSERT and UPDATE). Nested Date becomes an ISO-8601 string, bigint an exact number literal.
 * Anything unsupported, at any depth, throws `ValidationError`.
 */
export function serializeField(value: unknown): string {
  return serializeElement(value, 0, []);
}
