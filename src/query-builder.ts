import { ProtocolError, ValidationError } from "./errors.js";
import { type FieldOf, Filter, Filterable, filterToSql } from "./filter.js";
import { quoteIdentifier } from "./serializer.js";

export type SortDirection = "asc" | "desc";

/** Per-call options, the same as `sql`'s. */
export interface QueryCallOptions {
  database?: string;
  readConsistency?: "strong" | "eventual" | `bounded_staleness:${number}`;
  signal?: AbortSignal;
}

export type QueryRunner = (
  sql: string,
  options?: QueryCallOptions,
) => Promise<Record<string, unknown>[]>;

function checkCount(name: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError(`${name} must be a non-negative safe integer`);
  }
  return value;
}

interface Paging {
  order: readonly string[];
  limit: number | undefined;
  offset: number | undefined;
}

/**
 * An immutable query on one Collection. Every method returns a new Query, so a half-built one
 * can be reused. Nothing is sent until `find` or `count`.
 */
export class Query<T> extends Filterable<T> {
  readonly #table: string;
  readonly #run: QueryRunner;
  readonly #paging: Paging;

  constructor(
    table: string,
    run: QueryRunner,
    conditions: readonly string[] = [],
    paging: Paging = { order: [], limit: undefined, offset: undefined },
  ) {
    super(conditions);
    this.#table = table;
    this.#run = run;
    this.#paging = paging;
  }

  protected withConditions(conditions: readonly string[]): this {
    return new Query<T>(this.#table, this.#run, conditions, this.#paging) as this;
  }

  #withPaging(change: Partial<Paging>): Query<T> {
    return new Query<T>(this.#table, this.#run, this.conditions, { ...this.#paging, ...change });
  }

  /** Orders the results; call again to add a tie-breaking field. Direction defaults to `"asc"`. */
  orderBy(field: FieldOf<T>, direction: SortDirection = "asc"): Query<T> {
    if (direction !== "asc" && direction !== "desc") {
      throw new ValidationError('Sort direction must be "asc" or "desc"');
    }
    const term = `${quoteIdentifier(field)} ${direction === "asc" ? "ASC" : "DESC"}`;
    return this.#withPaging({ order: [...this.#paging.order, term] });
  }

  /** At most this many Documents. A non-negative safe integer. */
  limit(count: number): Query<T> {
    return this.#withPaging({ limit: checkCount("limit", count) });
  }

  /** Skips this many Documents. A non-negative safe integer. Needs an `orderBy` to be meaningful. */
  offset(count: number): Query<T> {
    return this.#withPaging({ offset: checkCount("offset", count) });
  }

  /** The Filter part of this Query (conditions only, no ordering or paging). */
  toFilter(): Filter<T> {
    return new Filter<T>(this.conditions);
  }

  #where(): string {
    const sql = filterToSql(this);
    return sql === undefined ? "" : ` WHERE ${sql}`;
  }

  /** Returns the matching Documents. */
  async find(options?: QueryCallOptions): Promise<T[]> {
    const { order, limit, offset } = this.#paging;
    let sql = `SELECT * FROM ${this.#table}${this.#where()}`;
    if (order.length > 0) sql += ` ORDER BY ${order.join(", ")}`;
    if (limit !== undefined) sql += ` LIMIT ${limit}`;
    if (offset !== undefined) sql += ` OFFSET ${offset}`;
    return (await this.#run(sql, options)) as T[];
  }

  /** Counts the matching Documents. Ordering is ignored; `limit` or `offset` is rejected. */
  async count(options?: QueryCallOptions): Promise<number> {
    if (this.#paging.limit !== undefined || this.#paging.offset !== undefined) {
      throw new ValidationError("count cannot be combined with limit or offset");
    }
    const rows = await this.#run(
      `SELECT COUNT(*) AS "n" FROM ${this.#table}${this.#where()}`,
      options,
    );
    const n = rows[0]?.n;
    if (rows.length !== 1 || typeof n !== "number") {
      throw new ProtocolError("Expected one numeric count from the Server");
    }
    return n;
  }
}

export function createQuery<T>(name: string, run: QueryRunner): Query<T> {
  return new Query<T>(quoteIdentifier(name), run);
}
