# @razman/nodedb-ts-client

A TypeScript HTTP client for [NodeDB](https://github.com/NodeDB-Lab/nodedb): typed, injection-safe CRUD against a remote NodeDB **Server**. Terms such as Server, Collection and Document are defined in [CONTEXT.md](CONTEXT.md).

> Status: early (0.x). Raw SQL, the safe transport and `insert` / `insertMany` / `get` are implemented so far; the public API may change freely.

## Install

```sh
npm install @razman/nodedb-ts-client
```

The package has no runtime dependencies and ships ESM, CommonJS and bundled type declarations.

## Serializing values and identifiers

The Server has no bind parameters, so the library turns every value and identifier into SQL text through a strict serializer. Strings are single-quoted with `'` doubled (a backslash is an ordinary character on the Server and is left alone); finite numbers, booleans, `null`, `bigint` and `Date` (as an ISO-8601 UTC string) are supported. Anything else (`undefined`, `NaN`, `Infinity`, functions, symbols, objects) throws a `ValidationError` instead of being coerced. Identifiers must match `[A-Za-z_][A-Za-z0-9_]{0,62}` and are double-quoted, which makes them case-sensitive on the Server.

```ts
import { quoteIdentifier, serializeValue, ValidationError } from "@razman/nodedb-ts-client";

serializeValue("it's"); // 'it''s'
serializeValue(42n); // 42
serializeValue(new Date("2024-01-02T03:04:05Z")); // '2024-01-02T03:04:05.000Z'
quoteIdentifier("users"); // "users"

try {
  serializeValue(Number.NaN);
} catch (e) {
  console.log(e instanceof ValidationError); // true
}
```

## Quick start

### What the Server needs first

- A running NodeDB **Server** reachable over HTTP, with TLS enabled for anything beyond local development (see NodeDB's [documentation](https://github.com/NodeDB-Lab/nodedb) on TLS).
- A user or API key with grants on the Collections you will touch. The HTTP API accepts only `Authorization: Bearer <token>` (an API key such as `ndb_...`, or a JWT); there is no HTTP login. Create a key over pgwire, for example `CREATE API KEY FOR myuser`, as described in NodeDB's docs.

### Create a client and run Raw SQL

```ts
import { createClient } from "@razman/nodedb-ts-client";

const db = createClient({
  url: "https://db.example.com:6480",
  // A string, or a sync/async function returning one. A function is called on
  // every request and never cached, so rotating tokens just work.
  credential: () => process.env.NODEDB_API_KEY!,
  // Optional default Database, sent as the X-NodeDB-Database header.
  database: "default",
});

type User = { id: string; name: string };

// First call: rows come back typed as User[].
const users = await db.sql<User>("SELECT id, name FROM users");

// Per-call Database override and read consistency.
const eventual = await db.sql<User>("SELECT id, name FROM users", {
  database: "analytics",
  readConsistency: "eventual", // "strong" | "eventual" | `bounded_staleness:${seconds}`
});
```

`sql` sends Raw SQL as-is: the library does not escape anything for you, so never splice untrusted input into the string.

## Insert and get Documents

`client.collection<T>(name)` gives a typed handle on a **Collection**. The Collection must already exist (the library does no schema management; create it with Raw SQL).

```ts
import { createClient } from "@razman/nodedb-ts-client";

const db = createClient({ url: "http://localhost:6480", credential: process.env.NODEDB_API_KEY! });

// Defining a Document type: a type alias with an `id` (string or number).
type Note = { id: string; text: string; tags: string[] };

await db.sql("CREATE COLLECTION notes"); // schemaless
const notes = db.collection<Note>("notes");

const stored = await notes.insert({ id: "n1", text: "it's fine", tags: ["a", "b"] });
const same = await notes.get("n1"); // Note, or null when there is no such Document
const missing = await notes.get("nope"); // null

// Several Documents with one call; results come back in input order.
await notes.insertMany([
  { id: "n2", text: "two", tags: [] },
  { id: "n3", text: "three", tags: ["x"] },
]);
```

Every method takes an optional last argument `{ database, readConsistency, signal }`, as `sql` does.

### Ids

By default `id` is required in the type. Where the Server generates it, say so and `id` becomes optional on input only:

```ts
// Schemaless Collections, and strict ones declared with `id UUID PRIMARY KEY DEFAULT gen_uuid_v7()`.
const events = db.collection<Note, true>("events", { generatedId: true });
const e = await events.insert({ text: "no id given", tags: [] });
e.id; // "42" on a schemaless Collection (a numeric string), a UUID v7 on a strict one
```

`generatedId` only changes the types. A strict Collection with no default id rejects an omitted `id` with a `QueryError` (409); a duplicate `id` is a `QueryError` (409) as well.

### Supported value types

| You pass                              | Written as                               | Notes                                                                                 |
| ------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------- |
| `string`                              | quoted literal, `'` doubled              | any Unicode; lone surrogates are rejected                                             |
| finite `number`, `boolean`, `null`    | bare literal                             |                                                                                       |
| `bigint`                              | exact digits                             | stored exactly, but reads back as a double: see "2^53" below                          |
| `Date`                                | ISO-8601 UTC string                      | reads back as a **string**; type the field as `string`                                |
| array                                 | `ARRAY[...]`                             | elements may be any supported value; an object inside an array is stored as JSON text |
| plain object (`{}` or null prototype) | JSON string literal, nested to any depth | `Date` inside becomes an ISO string, `bigint` an exact number                         |

Rejected with `ValidationError`, before any request is sent: `undefined` (also nested; give `null` instead), `NaN`, `Infinity`, functions, symbols, `Map`, `Set`, `Uint8Array`, class instances, boxed primitives, an invalid `Date`, a circular structure, nesting deeper than 64 levels, and a field name that is not `[A-Za-z_][A-Za-z0-9_]{0,62}`. A Document must be a non-empty plain object.

### What comes back

Results are the Server's raw JSON. The library does **not** revive types, because it cannot tell a stored object from a string that merely looks like JSON. What the Server returns depends on the Collection kind:

| Value you wrote              | Schemaless Collection                                       | Strict Collection (`JSON` / `ARRAY` / `FLOAT` columns) |
| ---------------------------- | ----------------------------------------------------------- | ------------------------------------------------------ |
| nested object                | a JSON **string** (`"{\"a\":1}"`): `JSON.parse` it yourself | the object                                             |
| array of strings or integers | the array                                                   | the array                                              |
| float inside an array        | stringified (`[1, "2.5"]`)                                  | the array                                              |
| top-level float (`2.5`)      | the string `"2.5"`                                          | the number                                             |
| `Date`                       | ISO string                                                  | ISO string                                             |

So on a schemaless Collection, type a nested object field as `string` (or use `JSON.parse` on read) and a float field as `string | number`; if you want `T` to match what you read, use a strict Collection. Querying into the stored object still works server-side.

**2^53.** The Server speaks JSON and the client reads it with `JSON.parse`, so integers beyond 2^53 lose precision on the way back (they are stored exactly). Convert on your side if you need them.

### `insertMany`: one statement, validated up front

`insertMany` sends **one** `INSERT ... VALUES (...), (...) RETURNING *` statement.

- Every Document must have exactly the same fields (the statement shares one column list). Give an absent optional field as an explicit `null`; a mismatch throws `ValidationError`. Mixing Documents with and without `id` is such a mismatch.
- All Documents are serialized and validated before anything is sent, so a `ValidationError` means nothing was written.
- Atomicity is the **Server's** behaviour, not something the library can promise. On the pinned image (NodeDB 0.6.2, single node) a statement the Server rejects at run time (duplicate key, type mismatch, NOT NULL) wrote nothing, which the integration tests check. That is observed, not documented, so do not rely on it on other versions or clusters. HTTP has no transactions, and the library never splits or retries a batch. By contrast, `;`-separated multi-statement requests are **not** atomic on a run-time failure.
- A call that times out or is aborted may still have been applied; check before repeating it.
- An empty list returns `[]` and sends nothing.

## Find Documents with a Filter

`collection.query()` starts an immutable **Query**; `collection.where(...)` is shorthand for `collection.query().where(...)`. Nothing is sent until `find()` or `count()`. Every method returns a **new** Query, so a half-built one can be reused.

```ts
type User = { id: string; name: string; age: number; city: string | null };
const users = db.collection<User>("users");

const adults = users.where("age", ">=", 18); // a Query, nothing sent yet

const oslo = await adults.where("city", "=", "Oslo").find(); // User[]
const total = await adults.count(); // number; `adults` is unchanged
```

### Filter cookbook

Several `where` calls combine with AND. Every value goes through the serializer and every field name is validated, so a value can never change what a Filter means.

```ts
users.where("name", "=", "Ann"); // also "!=", ">", ">=", "<", "<="
users.where("city", "in", ["Oslo", "Lima"]); // also "not in"
users.where("name", "like", "A%"); // % and _ are wildcards
users.where("city", "is null"); // also "is not null"
users.where("age", ">", 18).where("city", "=", "Oslo"); // AND

// OR and NOT take branches, each built on an empty Filter.
users.query().or(
  (f) => f.where("city", "=", "Oslo"),
  (f) => f.where("age", ">", 60).where("city", "is null"), // a branch's own conditions are ANDed
);
users.query().not((f) => f.where("city", "=", "Oslo"));

// Group conditions inside where, to nest freely.
users.where((f) =>
  f.where("age", ">", 18).or(
    (g) => g.where("name", "=", "Ann"),
    (g) => g.where("name", "=", "Bob"),
  ),
);
```

Rules worth knowing:

- Compare with `null` using `"is null"` / `"is not null"`; `where("city", "=", null)` is a type error and throws `ValidationError` at run time.
- **Empty lists.** `where(f, "in", [])` matches nothing and `where(f, "not in", [])` matches everything, as set logic says (the Server rejects `IN ()`, so the library writes `1 = 0` / `1 = 1`). A `null` inside an `in` list throws `ValidationError`.
- Negative comparisons follow the Server, not strict SQL: a Document with an explicit `null` matches `!=` and `not in`, while a Document where the field is missing matches `not(...)` but not `!=`. See `docs/server-facts.md`.
- Values read back as the Server returns them (see "What comes back"); a float on a schemaless Collection is stored as a string, so compare it as one.

### Ordering and paging

```ts
const page = await users
  .where("age", ">=", 18)
  .orderBy("age", "desc") // direction defaults to "asc"
  .orderBy("name") // extra calls add tie-breakers
  .limit(20)
  .offset(40) // page 3 of 20
  .find();
```

`limit` and `offset` must be non-negative safe integers (`ValidationError` otherwise). Without an `orderBy`, which Documents fall on a page is up to the Server, so always order when paging. `count()` ignores ordering and throws `ValidationError` if `limit` or `offset` is set.

### Compile-time checking

Field names and value types come from your Document type:

```ts
users.where("agee", ">", 18); // error: no such field
users.where("age", "=", "18"); // error: age is a number
users.where("name", ">", "A"); // fine: strings are ordered
users.where("age", "like", "1%"); // error: like needs a string field
users.where("city", "=", null); // error: use "is null"
users.query().orderBy("nope"); // error: no such field
```

An untyped Collection (`db.collection("x")`) accepts any field and value, and `find()` returns `AnyDocument[]`.

For writes that apply to the Documents a Filter selects, `query.toFilter()` returns the Filter alone and `filterToSql(filter)` gives its SQL condition (no `WHERE`).

## Update, delete and upsert one Document

```ts
// update: change some fields; returns the Document as stored, or null if there is no such Document.
const updated = await notes.update("n1", { text: "edited", tags: ["x"] }); // Note | null
const gone = await notes.update("nope", { text: "x" }); // null, nothing written
await notes.update("n1", { tags: null }); // null sets a field to null

// delete: true if a Document was removed, false if none existed.
const removed = await notes.delete("n1"); // true
await notes.delete("n1"); // false

// upsert: write whether or not the id exists; returns the Document as stored.
const stored = await notes.upsert({ id: "n9", text: "hello", tags: [] });
```

- `update` patches only the given fields. The patch must be a non-empty plain object (an empty patch is a `ValidationError`), must not contain `id` (a `ValidationError`; the Server also refuses to change a primary key), and may not hold `undefined` (use `null`). Values are serialized as in `insert`.
- `upsert` needs an `id` (a `ValidationError` without one). On an existing Document it is a **merge**: the fields you give are overwritten and the fields you leave out keep their value, so it is not a full replace. To replace a Document wholesale, `delete` then `insert`.
- Ids and values are escaped like everything else, so hostile strings stay data. Each method takes the same optional last argument `{ database, readConsistency, signal }`.
- A call that times out or is aborted may still have been applied.

## Update and delete many Documents

`updateWhere` and `deleteWhere` live on a Query and apply to the Documents its `.where(...)` selects. Each sends **one** statement (several statements would not be atomic) and returns the number of Documents affected.

```ts
const notes = db.collection<Note>("notes");

// Only the matching Documents change.
const changed = await notes.where("text", "like", "draft%").updateWhere({ tags: ["old"] }); // number
const removed = await notes.where("n", "<", 10).deleteWhere(); // number

// Every Document needs an explicit opt-in.
await notes.query().deleteWhere({ all: true });
await notes.query().updateWhere({ tags: [] }, { all: true });
```

- **Safety guard.** A Query with no conditions is refused with a `ValidationError` before anything is sent, unless you pass `{ all: true }`. An empty group such as `where((f) => f)` or `or()` with no branches already throws when built, so it can never act as "match everything". `where("id", "in", [])` is a real condition that matches nothing (affects 0). `{ all: true }` never widens a Query that has conditions.
- **No `orderBy`, `limit` or `offset`.** The Server rejects `UPDATE ... LIMIT` and `DELETE ... ORDER BY/LIMIT`, so a Query that sets any of them is a `ValidationError` instead of being applied to more Documents than intended.
- The patch for `updateWhere` follows the `update` rules: non-empty plain object, no `id`, no `undefined` (use `null`).
- Values in the patch and the Filter are escaped like everywhere else, so hostile strings stay data.
- Both take an optional last argument `{ all, database, readConsistency, signal }`. A call that times out or is aborted may still have been applied.

## Secure connection

The client refuses plain `http://` for any host except `localhost`, `127.0.0.1` and `::1`, because the Credential would cross the network unencrypted. `createClient` throws a `ValidationError` for such a URL. Use `https://`; if you really run on a trusted private network without TLS, opt out explicitly:

```ts
createClient({ url: "http://10.0.0.5:6480", credential, allowInsecure: true });
```

Redirects are never followed: a redirect response throws a `ProtocolError`, so `Authorization` can never be forwarded to another origin. Every request sends `Accept: application/vnd.nodedb.v1+json`, and a response with any other `Content-Type` throws a `ProtocolError`. The library never retries a request and never logs anything.

## Timeouts and cancellation

Each request times out after `timeoutMs` (default 30000). Pass an `AbortSignal` per call to cancel earlier. Both surface as a `ConnectionError`, with `reason` set to `"timeout"` or `"aborted"`.

```ts
const db = createClient({ url, credential, timeoutMs: 5_000 });

const controller = new AbortController();
setTimeout(() => controller.abort(), 1_000);
try {
  await db.sql("SELECT * FROM big_collection", { signal: controller.signal });
} catch (err) {
  if (err instanceof ConnectionError && err.reason === "aborted") {
    // cancelled by us
  }
}
```

A timed-out or aborted write may still have been applied by the Server; check before repeating it.

## Handling errors

Every error extends `NodeDbError` and carries `status` (HTTP status, when a response arrived), `serverMessage` (the Server's text) and `code` (e.g. `NDB-5001`, when sent).

| Class                 | When                                                                                 | Extra                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `AuthenticationError` | 401 or 403: missing, invalid or ungranted Credential                                 |                                                                                                                               |
| `RateLimitError`      | 429                                                                                  | `rateLimit` (`limit`, `remaining`, `reset` as strings: an unlimited Server reports 18446744073709551615), `retryAfterSeconds` |
| `ConnectionError`     | no response: network failure, timeout, abort                                         | `reason`: `"network" \| "timeout" \| "aborted"`                                                                               |
| `QueryError`          | any other error status: bad SQL (400), unknown Collection (404), conflict (409), 5xx |                                                                                                                               |
| `ValidationError`     | invalid client options, raised before any request                                    |                                                                                                                               |
| `ProtocolError`       | redirect, wrong `Content-Type`, or a 2xx body that is not `{ rows }`                 |                                                                                                                               |

```ts
import {
  AuthenticationError,
  ConnectionError,
  QueryError,
  RateLimitError,
  createClient,
} from "@razman/nodedb-ts-client";

try {
  await db.sql("SELECT id FROM users");
} catch (err) {
  if (err instanceof RateLimitError) {
    await sleep((err.retryAfterSeconds ?? 1) * 1000); // you decide whether to retry
  } else if (err instanceof AuthenticationError) {
    // refresh or fix the Credential
  } else if (err instanceof QueryError) {
    console.error(err.status, err.serverMessage);
  } else if (err instanceof ConnectionError) {
    // err.reason tells network, timeout and abort apart
  } else {
    throw err;
  }
}
```

Errors never contain the `Authorization` header, and a Credential echoed back inside a Server message is replaced with `[REDACTED]`. The failing SQL is left out of errors unless you create the client with `debug: true`, which sets `err.sql`; Raw SQL can contain sensitive values, so keep that off in production.

## Supported Node versions

The library supports Node 20 or newer (CI smoke-tests the built package on Node 20). Developing in this repo needs Node 22.12 or newer, because the build and test tooling (tsup, vitest) requires it; CI runs the full suite on 22 and 24.

## Development setup

Requires Node 22.12+, npm and Docker.

```sh
git clone https://github.com/razmans/nodedb-ts-client.git
cd nodedb-ts-client
npm install
npm run build
```

Start a local NodeDB Server (pinned image `farhansyah/nodedb:0.6.2`, HTTP on 6480, pgwire on 6432):

```sh
npm run nodedb:start
curl -sf localhost:6480/health/ready   # repeat until it answers
# when finished:
npm run nodedb:stop
```

Run the checks:

```sh
npm test                    # unit tests
npm run test:integration    # needs the container above
npm run lint                # Biome lint and format check (npm run format to fix)
npm run typecheck
npm run check:package       # publint + are-the-types-wrong, after a build
```

Integration tests read `NODEDB_URL` (default `http://localhost:6480`), `NODEDB_PG_HOST`, `NODEDB_PG_PORT` and `NODEDB_SUPERUSER_PASSWORD` (default `testpass123`). Setup creates an API key over pgwire, since NodeDB offers no HTTP login.

## Licence

Apache-2.0
