import type { CollectionCallOptions, DocumentId } from "./collection.js";
import { ProtocolError, ValidationError } from "./errors.js";
import { isPlainObject, quoteIdentifier, serializeField, serializeValue } from "./serializer.js";

type SqlRunner = (
  sql: string,
  options?: CollectionCallOptions,
) => Promise<Record<string, unknown>[]>;

export interface Mutations<T extends { id: DocumentId }> {
  /**
   * Changes the given fields of the Document with this `id` and returns it as stored, or `null`
   * when there is no such Document (nothing is written). `null` in the patch sets a field to null.
   * The patch must be a non-empty plain object and must not contain `id`.
   */
  update(
    id: T["id"],
    patch: Partial<Omit<T, "id">>,
    options?: CollectionCallOptions,
  ): Promise<T | null>;
  /** Removes the Document with this `id`. Returns `true` if one was removed, `false` if none existed. */
  delete(id: T["id"], options?: CollectionCallOptions): Promise<boolean>;
  /**
   * Writes a Document whether or not its `id` exists and returns it as stored. For an existing
   * Document this is a merge: the given fields are overwritten and fields not given are kept.
   * The `id` is required.
   */
  upsert(doc: T, options?: CollectionCallOptions): Promise<T>;
}

function checkId(id: unknown): string | number {
  if ((typeof id !== "string" && typeof id !== "number") || id === null) {
    throw new ValidationError("A Document id must be a string or a number");
  }
  return id;
}

/** The value as a record, or a `ValidationError` unless it is a plain object (not an array, class instance, Map, ...). */
export function checkObject(value: unknown, what: string): Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !isPlainObject(value)
  ) {
    throw new ValidationError(`${what} must be a plain object`);
  }
  return value as Record<string, unknown>;
}

/**
 * The `SET` clause for a patch, validated: a non-empty plain object without `id` or `undefined`.
 * Shared by `update` and `Query.updateWhere`.
 */
export function buildAssignments(patch: unknown): string {
  const object = checkObject(patch, "A patch");
  const fields = Object.keys(object);
  if (fields.length === 0) throw new ValidationError("A patch must have at least one field");
  if (fields.includes("id")) throw new ValidationError("A patch cannot change `id`");
  return fields
    .map((field) => `${quoteIdentifier(field)} = ${serializeField(object[field])}`)
    .join(", ");
}

function hasId(row: Record<string, unknown> | undefined): row is Record<string, unknown> {
  return row !== undefined && (typeof row.id === "string" || typeof row.id === "number");
}

export function createMutations<T extends { id: DocumentId }>(
  name: string,
  run: SqlRunner,
): Mutations<T> {
  const table = quoteIdentifier(name);
  const idColumn = quoteIdentifier("id");
  // `IN`, not `=`: a point lookup drops a Server-generated id from the row (docs/server-facts.md).
  const idPredicate = (id: string | number) => `${idColumn} IN (${serializeValue(id)})`;

  return {
    async update(id, patch, options) {
      const key = checkId(id);
      const assignments = buildAssignments(patch);
      const rows = await run(
        `UPDATE ${table} SET ${assignments} WHERE ${idPredicate(key)} RETURNING *`,
        options,
      );
      // A zero-row UPDATE ... RETURNING answers with a `{result: "{\"affected\":0}"}` row, not an
      // empty list, so a Document is recognised by its `id` (docs/server-facts.md).
      const row = rows[0];
      return hasId(row) ? (row as T) : null;
    },

    async delete(id, options) {
      const key = checkId(id);
      const rows = await run(
        `DELETE FROM ${table} WHERE ${idPredicate(key)} RETURNING ${idColumn}`,
        options,
      );
      return rows.length > 0;
    },

    async upsert(doc, options) {
      const object = checkObject(doc, "A Document");
      checkId(object.id);
      const fields = Object.keys(object);
      const columns = fields.map(quoteIdentifier).join(", ");
      const values = fields.map((field) => serializeField(object[field])).join(", ");
      const rows = await run(
        `UPSERT INTO ${table} (${columns}) VALUES (${values}) RETURNING *`,
        options,
      );
      const row = rows[0];
      if (!hasId(row)) {
        throw new ProtocolError("Expected the stored Document from the Server but received none");
      }
      return row as T;
    },
  };
}
