import { ProtocolError, ValidationError } from "./errors.js";
import { createMutations, type Mutations } from "./mutations.js";
import { createQuery, type Query } from "./query-builder.js";
import { quoteIdentifier, serializeField, serializeValue } from "./serializer.js";

/** The types an `id` can have on a Document. */
export type DocumentId = string | number;

/** The default Document type: an `id` plus any fields, all unknown. */
export type AnyDocument = { id: string } & Record<string, unknown>;

/**
 * What `insert` accepts. With `G = false` (the default) the whole Document including `id`.
 * With `G = true`, the Collection generates ids, so `id` may be left out.
 */
export type Insertable<T extends { id: DocumentId }, G extends boolean = false> = G extends true
  ? Omit<T, "id"> & { id?: T["id"] }
  : T;

export interface CollectionOptions<G extends boolean = false> {
  /**
   * Declare that the Server generates `id` when it is omitted. True for schemaless Collections
   * and for strict ones whose `id` has `DEFAULT gen_uuid_v7()`. It only changes the types.
   */
  generatedId?: G;
}

/** Per-call options, the same as `sql`'s. */
export interface CollectionCallOptions {
  database?: string;
  readConsistency?: "strong" | "eventual" | `bounded_staleness:${number}`;
  signal?: AbortSignal;
}

export interface Collection<T extends { id: DocumentId }, G extends boolean = false>
  extends Mutations<T> {
  /** Stores one Document and returns it as stored, including a Server-generated `id`. */
  insert(doc: Insertable<T, G>, options?: CollectionCallOptions): Promise<T>;
  /**
   * Stores several Documents with one statement and returns them as stored, in order.
   * Every Document must have exactly the same fields; all are validated before anything is sent.
   * See the README for what happens when the Server rejects the statement.
   */
  insertMany(docs: readonly Insertable<T, G>[], options?: CollectionCallOptions): Promise<T[]>;
  /** Returns the Document with this `id`, or `null` when there is none. */
  get(id: T["id"], options?: CollectionCallOptions): Promise<T | null>;
  /** Starts an empty Query on this Collection: add Filters, ordering and paging, then `find` or `count`. */
  query(): Query<T>;
  /** Shorthand for `query().where(...)`. */
  where: Query<T>["where"];
}

type SqlRunner = (
  sql: string,
  options?: CollectionCallOptions,
) => Promise<Record<string, unknown>[]>;

export function createCollection<T extends { id: DocumentId }, G extends boolean>(
  name: string,
  run: SqlRunner,
): Collection<T, G> {
  const table = quoteIdentifier(name);

  async function insertRows(
    docs: readonly unknown[],
    options?: CollectionCallOptions,
  ): Promise<T[]> {
    if (docs.length === 0) return [];
    const objects = docs.map((doc) => {
      if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
        throw new ValidationError("A Document must be a plain object");
      }
      return doc as Record<string, unknown>;
    });
    const fields = Object.keys(objects[0] as Record<string, unknown>);
    if (fields.length === 0) throw new ValidationError("A Document must have at least one field");
    const shape = [...fields].sort().join("\0");
    for (const [i, doc] of objects.entries()) {
      if ([...Object.keys(doc)].sort().join("\0") !== shape) {
        throw new ValidationError(
          `insertMany needs every Document to have the same fields; Document ${i} differs from Document 0. Give a missing optional field as an explicit null.`,
        );
      }
    }
    const columns = fields.map(quoteIdentifier).join(", ");
    const tuples = objects.map(
      (doc) => `(${fields.map((field) => serializeField(doc[field])).join(", ")})`,
    );
    const rows = await run(
      `INSERT INTO ${table} (${columns}) VALUES ${tuples.join(", ")} RETURNING *`,
      options,
    );
    if (rows.length !== docs.length) {
      throw new ProtocolError(
        `Expected ${docs.length} stored Documents from the Server but received ${rows.length}`,
      );
    }
    return rows as T[];
  }

  return {
    query: () => createQuery<T>(name, run),
    where: ((...args: unknown[]) =>
      (createQuery<T>(name, run).where as (...a: unknown[]) => Query<T>)(
        ...args,
      )) as Query<T>["where"],
    ...createMutations<T>(name, run),
    async insert(doc, options) {
      const [stored] = await insertRows([doc], options);
      return stored as T;
    },
    insertMany(docs, options) {
      return insertRows(docs, options);
    },
    async get(id, options) {
      if (typeof id !== "string" && typeof id !== "number") {
        throw new ValidationError("A Document id must be a string or a number");
      }
      // Not `= id`: on a schemaless Collection the Server's point lookup drops a Server-generated
      // id from the row (see docs/server-facts.md). `IN (id)` returns the whole Document.
      const rows = await run(
        `SELECT * FROM ${table} WHERE ${quoteIdentifier("id")} IN (${serializeValue(id)}) LIMIT 1`,
        options,
      );
      return (rows[0] as T | undefined) ?? null;
    },
  };
}
