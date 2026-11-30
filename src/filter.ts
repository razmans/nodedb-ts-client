import { ValidationError } from "./errors.js";
import { quoteIdentifier, serializeValue } from "./serializer.js";

/** Value types a Filter can order by with `>`, `>=`, `<`, `<=`. */
type Ordered = string | number | bigint | Date;

/** Every field name of the Document type. */
export type FieldOf<T> = keyof T & string;

/** The value a Filter compares a field with: the field's type without `null` (use `is null`). */
export type ValueOf<T, K extends keyof T> = NonNullable<T[K]>;

/** Fields that can be ordered or range-compared. An `unknown` field (an `AnyDocument`) is allowed. */
export type OrderedFieldOf<T> = {
  [K in keyof T & string]-?: unknown extends T[K]
    ? K
    : [NonNullable<T[K]>] extends [Ordered]
      ? K
      : never;
}[keyof T & string];

/** Fields that `like` can match: string fields, and `unknown` ones. */
export type TextFieldOf<T> = {
  [K in keyof T & string]-?: unknown extends T[K]
    ? K
    : [NonNullable<T[K]>] extends [string]
      ? K
      : never;
}[keyof T & string];

/** A callback that builds a group of conditions on an empty Filter. */
export type FilterGroup<T> = (filter: Filter<T>) => Filter<T>;

/**
 * Proof of construction from inside the library. `Filter` and `Query` hold SQL fragments that are
 * already compiled and trusted, so a caller must never be able to build one from raw text. The
 * token is not exported from the package entry point.
 * @internal
 */
export const BUILD: unique symbol = Symbol("nodedb-ts-client.build");

export function assertBuild(token: unknown): void {
  if (token !== BUILD) {
    throw new TypeError(
      "Filter and Query cannot be constructed directly; use collection.query() or collection.where()",
    );
  }
}

const COMPARISONS = new Set(["==", "!=", ">", ">=", "<", "<="]);

/** The SQL spelling of the comparison operators that differ from the Filter's. */
const SQL_COMPARISON: Readonly<Record<string, string>> = { "==": "=", "!=": "<>" };

function compileCondition(args: readonly unknown[]): string {
  const [field, operator, value] = args;
  if (typeof operator !== "string") throw new ValidationError("A Filter needs an operator");
  if (operator === "=") {
    throw new ValidationError(
      'A single "=" is not an operator; write "==" to compare for equality',
    );
  }
  const column = quoteIdentifier(field as string);
  if (COMPARISONS.has(operator)) {
    if (value === null) {
      throw new ValidationError(
        `Cannot compare a field with null using "${operator}"; use "is null" or "is not null"`,
      );
    }
    return `${column} ${SQL_COMPARISON[operator] ?? operator} ${serializeValue(value)}`;
  }
  switch (operator) {
    case "in":
    case "not in": {
      if (!Array.isArray(value)) {
        throw new ValidationError(`"${operator}" needs an array of values`);
      }
      // Decision: an empty list is a legal Filter. `in []` matches nothing and `not in []`
      // matches everything, as set logic says. (The Server rejects an empty `IN ()`.)
      if (value.length === 0) return operator === "in" ? "1 = 0" : "1 = 1";
      const items = value.map((item: unknown) => {
        // `x NOT IN (1, NULL)` can never be true in SQL, which silently matches nothing.
        if (item === null) throw new ValidationError(`"${operator}" values cannot include null`);
        return serializeValue(item);
      });
      return `${column} ${operator === "in" ? "IN" : "NOT IN"} (${items.join(", ")})`;
    }
    case "like":
      if (typeof value !== "string") throw new ValidationError('"like" needs a string pattern');
      return `${column} LIKE ${serializeValue(value)}`;
    case "is null":
      return `${column} IS NULL`;
    case "is not null":
      return `${column} IS NOT NULL`;
    default:
      throw new ValidationError(`Unknown Filter operator: ${operator}`);
  }
}

function compileAll(conditions: readonly string[]): string {
  return conditions.length === 1 ? (conditions[0] as string) : `(${conditions.join(" AND ")})`;
}

function runGroup<T>(group: FilterGroup<T>, what: string): readonly string[] {
  const built: unknown = group(new Filter<T>(BUILD));
  if (!(built instanceof Filter) || built.conditions.length === 0) {
    throw new ValidationError(`${what} needs a Filter with at least one condition`);
  }
  return built.conditions;
}

/**
 * The shared chaining methods of a Filter and a Query. Every call returns a new object; the
 * original is never changed, so a half-built one can be reused.
 */
export abstract class Filterable<T> {
  /**
   * The conditions, each already compiled to SQL and safe to join with AND.
   * @internal
   */
  readonly conditions: readonly string[];

  /** @internal */
  constructor(token: symbol, conditions: readonly string[] = []) {
    assertBuild(token);
    this.conditions = conditions;
  }

  /** @internal */
  protected abstract withConditions(conditions: readonly string[]): this;

  /** Adds a condition. Several `where` calls combine with AND. */
  where<K extends FieldOf<T>>(field: K, operator: "==" | "!=", value: ValueOf<T, K>): this;
  where<K extends OrderedFieldOf<T>>(
    field: K,
    operator: ">" | ">=" | "<" | "<=",
    value: ValueOf<T, K>,
  ): this;
  /** An empty list is legal: `in []` matches nothing, `not in []` matches everything. */
  where<K extends FieldOf<T>>(
    field: K,
    operator: "in" | "not in",
    values: readonly ValueOf<T, K>[],
  ): this;
  where<K extends TextFieldOf<T>>(field: K, operator: "like", pattern: string): this;
  where<K extends FieldOf<T>>(field: K, operator: "is null" | "is not null"): this;
  /** Adds a group of conditions built on an empty Filter, all combined with AND. */
  where(group: FilterGroup<T>): this;
  where(...args: unknown[]): this {
    if (typeof args[0] === "function") {
      const group = runGroup(args[0] as FilterGroup<T>, "A where group");
      return this.withConditions([...this.conditions, ...group]);
    }
    return this.withConditions([...this.conditions, compileCondition(args)]);
  }

  /** Adds a condition that holds when at least one branch holds. Each branch is built on an empty Filter. */
  or(...branches: FilterGroup<T>[]): this {
    if (branches.length === 0) throw new ValidationError("or needs at least one branch");
    const compiled = branches.map((branch) => compileAll(runGroup(branch, "An or branch")));
    return this.withConditions([
      ...this.conditions,
      compiled.length === 1 ? (compiled[0] as string) : `(${compiled.join(" OR ")})`,
    ]);
  }

  /** Adds a condition that holds when the branch does not. */
  not(branch: FilterGroup<T>): this {
    return this.withConditions([
      ...this.conditions,
      `NOT (${compileAll(runGroup(branch, "A not branch"))})`,
    ]);
  }
}

/** A typed builder expression that selects Documents. Build one with `where`, `or` and `not`. */
export class Filter<T> extends Filterable<T> {
  protected withConditions(conditions: readonly string[]): this {
    return new Filter<T>(BUILD, conditions) as this;
  }
}

/**
 * The SQL for a Filter's conditions without `WHERE`, or `undefined` when it has none.
 * Reusable by any operation that applies to the Documents a Filter selects.
 */
export function filterToSql<T>(filter: Filterable<T>): string | undefined {
  return filter.conditions.length === 0 ? undefined : filter.conditions.join(" AND ");
}
