# Server facts

What the pinned **Server** image (`farhansyah/nodedb:0.6.2`) actually does for the SQL the library will generate. Every fact below is pinned by a repeatable integration test in `test/integration/server-facts.test.ts`; run `npm run test:integration` against a live container. If the image is bumped and a test fails, this document is stale: update both together.

All requests go through `POST /v1/query`. A successful response is `{"status":"ok","rows":[...]}`; a failure is an HTTP 4xx with `{"error":"..."}`.

## Decision: RETURNING

`RETURNING` works for INSERT, UPDATE and DELETE on both schemaless and strict Collections (it is not limited to CRDT Collections as the docs suggest). `RETURNING *` and a column list (`RETURNING id, name`) both work. UPDATE returns the post-update Document, DELETE the removed one.

So `insert` and `update` can use `RETURNING *` and need no follow-up `get`, with one quirk for zero-row UPDATE (below).

Without `RETURNING`, writes return one row `{"affected": N}`.

## Zero-row UPDATE and DELETE

| Statement matching 0 Documents     | Rows returned                                                                            |
| ---------------------------------- | ---------------------------------------------------------------------------------------- |
| `UPDATE ... WHERE ...`             | `[{"affected":0}]`                                                                       |
| `DELETE ... WHERE ...`             | `[{"affected":0}]`                                                                       |
| `UPDATE ... WHERE ... RETURNING *` | **`[{"result":"{\"affected\":0}"}]`** (quirk: not an empty array; `result` is JSON text) |
| `DELETE ... WHERE ... RETURNING *` | `[]`                                                                                     |

**Intermittent empty reply (seen twice, not reproduced).** Twice a write that matched nothing (a zero-match `DELETE` on a schemaless Collection in a local run under heavy load, and a zero-match `UPDATE` in a GitHub Actions run) came back as `[]` instead of `[{"affected":0}]`. The local run's Server log held `ReturningRows msgpack decode failed ... Key 'affected' not found`. About 250 zero-match and real-match writes since, run in parallel under a 1-CPU limit, all returned the normal shape. Nothing has been seen to return `[]` for a write that changed Documents, so `updateWhere` and `deleteWhere` count an empty reply as 0. If a Server version ever returns `[]` for a write that did change Documents, the count would be too low; the data itself is unaffected. Any other reply without a valid count is a `ProtocolError`.

Same on schemaless and strict. Consequences:

- `delete(id)` returning a boolean: use `DELETE ... RETURNING id` and test `rows.length > 0`, or use the `affected` count.
- `update(id, patch)` returning the Document or `null`: with `RETURNING *`, a zero-row result is the `{result}` quirk row, so a Document must be recognised by its `id`, not by "any row present". Using the `affected` count (no `RETURNING`) plus a `get` avoids the quirk.

## id generation

| Collection kind                                        | `id` omitted                                                                                                                                                                                 |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schemaless                                             | The Server assigns a numeric string (`"6"`, `"13"`), from a counter. Visible only via `RETURNING`; a plain INSERT reports just `affected: 1`. Works for both `(cols) VALUES` and brace form. |
| Strict, `TEXT` or `BIGINT PRIMARY KEY` with no default | Rejected: 409 `primary key 'id' cannot be NULL or omitted`.                                                                                                                                  |
| Strict, `id UUID PRIMARY KEY DEFAULT gen_uuid_v7()`    | The Server generates a UUID v7, returned via `RETURNING`.                                                                                                                                    |

A duplicate primary key is a 409.

## Nested objects and arrays

Two literal forms exist for INSERT; UPDATE has one.

- **INSERT brace form**: `INSERT INTO c { id: 'o1', meta: {a: 1, b: {c: 'd'}}, tags: ['p','q'] }`. Keys are unquoted, nesting works, arrays are bracketed. Only one object per statement (a second one is a 400).
- **INSERT `(cols) VALUES (...)`**: a flat object literal `{a: 1}` parses, but a nested one (`{a: 1, b: {c: 'd'}}`) is a 400 parse error. Arrays use `ARRAY['p','q']` (`ARRAY[]` for empty).
- **JSON string literal**: `'{"a":1,"b":{"c":"d"}}'` (with `'` doubled) works for any depth in INSERT VALUES and in UPDATE SET.
- **UPDATE SET**: an object literal (`SET meta = {z: 1}`) is a 400 parse error. Use a JSON string literal, and `ARRAY[...]` for arrays.

Recommended serialisation: JSON string literal for plain objects, `ARRAY[...]` for arrays, in both INSERT and UPDATE.

### How values read back

- **Strict Collection with `JSON` / `ARRAY` columns**: real objects and arrays (`"meta":{"a":1,...}`, `"tags":["x","y"]`).
- **Schemaless Collection**: a nested object comes back as a JSON-encoded **string** (`"meta":"{\"a\":1}"`), whichever form was used to write it. Arrays of strings and integers come back as real arrays. `meta->'b'->>'c'` still traverses into it in `WHERE`, so querying works; reading needs a `JSON.parse`, and the library cannot tell a string that happens to hold JSON from a stored object.
- **Quirk**: floats and objects inside an array are stringified: `[1, 2.5, true, null, {k:'v'}]` reads back as `[1,"2.5",true,null,"{\"k\":\"v\"}"]`.

## Multi-row INSERT and point lookups (found in ticket #7)

- `INSERT INTO c (cols) VALUES (...), (...) RETURNING *` works and returns the rows in input order. The column list is shared, so every row has the same fields; a missing value would have to be `NULL`, which stores an explicit null (and `id` of `NULL` stores a null id, so never send that).
- A multi-row INSERT is **all-or-nothing** in every failure tried on the pinned single-node image: a duplicate key against an existing Document, a duplicate inside the statement, a type mismatch and a NOT NULL violation (strict). Nothing was written. This is observed behaviour, not a documented guarantee, so treat it as image-specific.
- `RETURNING *` in a non-final statement of a `;`-separated request swallows the rest of the request (400 `invalid RETURNING list`). Use one statement per request when `RETURNING` is needed.
- On a **schemaless** Collection a point lookup (`WHERE "id" = 'x'`) returns the Document **without** a Server-generated `id` (it is the storage key, not part of the body). Scans (`SELECT *`, `WHERE "id" IN ('x')`, ranges) and `RETURNING` do include it. `get` therefore uses `IN (x)`. Strict Collections are not affected.
- A top-level float (`2.5`) is stored and returned as the string `"2.5"` on a schemaless Collection and as a real number in a strict `FLOAT` column.
- A bigint beyond 2^53 is stored exactly (written as a bare digit literal and read back by the Server), but the HTTP JSON the client parses holds a double, so it reads back rounded.

## Filters, ordering and count (found in ticket #8)

Pinned by `test/integration/query.test.ts`.

- `AND`, `OR`, `NOT (...)`, parentheses, `IN`, `NOT IN`, `LIKE`, `NOT LIKE`, `IS [NOT] NULL`, `<>` and `!=`, multi-column `ORDER BY`, `LIMIT`, `OFFSET` (also without `LIMIT`) and `LIMIT 0` all work. `SELECT COUNT(*) AS "n" FROM c WHERE ...` returns `[{"n": <number>}]`, and `0` for no match.
- An empty `IN ()` is a parse error, so an empty list is rendered as the constant `1 = 0` (for `in`) or `1 = 1` (for `not in`); both are accepted.
- Negative comparisons are not three-valued SQL. A Document with an **explicit null** field matches `<>`, `NOT IN` and `NOT LIKE`; a Document where the field is **missing** matches `NOT (field = x)` but not `<>` or `NOT IN`. `IS NULL` matches both the explicit null and the missing field. The library does not normalise this.
- `x IN (1, NULL)` is accepted, but the library rejects a `null` inside an `in` list because `NOT IN` with a null is a classic never-matches trap in SQL.
- `LIKE` uses `%` and `_` as wildcards; how to escape them literally was not verified.

## UPSERT, UPDATE of arrays and ids (found in ticket #9)

- `UPSERT INTO c (cols) VALUES (...) RETURNING *` works on schemaless and strict Collections and returns the full stored Document. Without `RETURNING` it returns `[{"tag":"UPSERT","type":"execution"}]`.
- On an existing Document UPSERT is a **merge**, not a replace: the given fields are overwritten and fields not given keep their value. On an absent id it inserts.
- UPSERT without an `id`, or with `id` NULL, is a 409 on a strict Collection (`primary key 'id' cannot be NULL or omitted`), but on a **schemaless** Collection a NULL id is stored as a null id. The library therefore requires a non-null `id` for `upsert` itself. An unknown column on a strict Collection is a 400.
- Bracket-form arrays (`SET tags = ['z']`) **do work** in UPDATE SET, as does `ARRAY['z']`; the library uses `ARRAY[...]`.
- `UPDATE ... SET id = 'x'` is a 409 (`primary_key_immutable`), on both kinds.

## Escaping

- String literal: double every `'`. Backslash is a literal character (no escape processing, so do not double it). Unicode, emoji, `"` and raw newlines are fine. `E'...'` strings are unsupported (400).
- Identifier: wrap in `"`. Quoting is case-preserving; unquoted identifiers fold to lowercase, so `"Users"` and `users` are different Collections. Do **not** try to escape a `"` inside an identifier: `CREATE COLLECTION "a""b"` is a 400 (`identifier must not contain double quotes`), and although a doubled `"` in a field name happened to work on a schemaless Collection in the pinned image, it is not a supported path. The library therefore refuses any identifier that does not match `^[A-Za-z_][A-Za-z0-9_]{0,62}$` (a `ValidationError`) and never needs to escape one.
- `schema.table` names are rejected (400); `--` and `/* */` comments are accepted; empty SQL is a 400.

## Numbers with an exponent

The serializer writes a number with `String(value)`, so very large or small magnitudes come out as `1e+21` or `1e-7`. Verified on schemaless and strict (`FLOAT`) Collections: an exponent literal is accepted in INSERT and in a filter, reads back as the same number (`1e+21`, `1e-7`, `1.5e+300`, `5e-324`) and matches `WHERE n = <literal>`. A plain decimal expansion is **worse**: on a schemaless Collection `0.0000001` and `0.1` are stored as strings, and on a strict one `123456789012345680000` reads back as `1.2345678901234568e+20` but matches nothing in a filter. So the library keeps `String(value)`. Pinned by `test/integration/serializer.test.ts`.

## Multiple statements

`;`-separated statements in one request are accepted and their rows are concatenated in one array. A parse or plan error in any statement rejects the whole request before anything runs. A **runtime** failure (e.g. duplicate key in the second statement) does **not** roll back earlier statements: a request is not atomic and HTTP has no BEGIN/COMMIT. Do not rely on multi-statement requests for atomicity.

## Not verified

- NUL bytes and dollar-quoted strings in literals.
- CORS support (only matters for later browser work).
- `NaN`/`Infinity` and `bigint` handling beyond 2^53.
