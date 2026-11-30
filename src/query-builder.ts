import { ProtocolError, ValidationError } from "./errors.js";
import { BUILD, type FieldOf, Filter, Filterable, filterToSql } from "./filter.js";
import { buildAssignments } from "./mutations.js";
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

/** Options of a bulk write: the per-call options plus the safety switch. */
export interface BulkWriteOptions extends QueryCallOptions {
  /** Required to apply a bulk write to every Document, i.e. when the Query has no `.where(...)`. */
  all?: boolean;
}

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

  /** @internal */
  constructor(
    token: symbol,
    table: string,
    run: QueryRunner,
    conditions: readonly string[] = [],
    paging: Paging = { order: [], limit: undefined, offset: undefined },
  ) {
    super(token, conditions);
    this.#table = table;
    this.#run = run;
    this.#paging = paging;
  }

  protected withConditions(conditions: readonly string[]): this {
    return new Query<T>(BUILD, this.#table, this.#run, conditions, this.#paging) as this;
  }

  #withPaging(change: Partial<Paging>): Query<T> {
    return new Query<T>(BUILD, this.#table, this.#run, this.conditions, {
      ...this.#paging,
      ...change,
    });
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
    return new Filter<T>(BUILD, this.conditions);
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

  /**
   * Checks the safety guard and builds the ` WHERE ...` part of a bulk write. Throws before
   * anything is sent when the Query has no conditions and `all: true` was not passed, or when
   * ordering or paging is set (the Server rejects them on UPDATE and DELETE).
   */
  #bulkWhere(what: string, options: BulkWriteOptions | undefined): string {
    const { order, limit, offset } = this.#paging;
    if (order.length > 0 || limit !== undefined || offset !== undefined) {
      throw new ValidationError(`${what} cannot be combined with orderBy, limit or offset`);
    }
    const where = this.#where();
    if (where === "" && options?.all !== true) {
      throw new ValidationError(
        `${what} needs a .where(...) condition; pass { all: true } to apply it to every Document`,
      );
    }
    return where;
  }

  async #affected(sql: string, options: BulkWriteOptions | undefined): Promise<number> {
    const { all: _all, ...callOptions } = options ?? {};
    const rows = await this.#run(sql, callOptions);
    // The Server normally answers `[{ affected: N }]`. It has been seen to answer `[]` for a write
    // that matched nothing (see docs/server-facts.md), so an empty reply counts as 0. Any other
    // reply without a valid count is still a ProtocolError.
    if (rows.length === 0) return 0;
    const affected = Number(rows[0]?.affected);
    if (rows.length !== 1 || !Number.isSafeInteger(affected) || affected < 0) {
      throw new ProtocolError(
        `Expected one affected count from the Server but received ${JSON.stringify(rows).slice(0, 200)}`,
      );
    }
    return affected;
  }

  /**
   * Changes the given fields of every matching Document with one statement and returns how many
   * were changed. The patch follows the same rules as `update`. A Query with no `.where(...)`
   * is refused with a `ValidationError` unless `{ all: true }` is passed; `orderBy`, `limit` and
   * `offset` are refused too.
   */
  async updateWhere(patch: Partial<Omit<T, "id">>, options?: BulkWriteOptions): Promise<number> {
    const assignments = buildAssignments(patch);
    const where = this.#bulkWhere("updateWhere", options);
    return this.#affected(`UPDATE ${this.#table} SET ${assignments}${where}`, options);
  }

  /**
   * Removes every matching Document with one statement and returns how many were removed. A Query
   * with no `.where(...)` is refused with a `ValidationError` unless `{ all: true }` is passed;
   * `orderBy`, `limit` and `offset` are refused too.
   */
  async deleteWhere(options?: BulkWriteOptions): Promise<number> {
    const where = this.#bulkWhere("deleteWhere", options);
    return this.#affected(`DELETE FROM ${this.#table}${where}`, options);
  }
}

export function createQuery<T>(name: string, run: QueryRunner): Query<T> {
  return new Query<T>(BUILD, quoteIdentifier(name), run);
}
