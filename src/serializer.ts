import { ValidationError } from "./validation-error.js";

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
