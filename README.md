# nodedb-ts-client

A typed, injection-safe TypeScript HTTP client for [NodeDB](https://github.com/NodeDB-Lab/nodedb). It reads and writes Documents in a remote NodeDB **Server** from Node.js, with typed Filters, bulk writes, a safe-by-default transport and no runtime dependencies. It ships ESM, CommonJS and bundled type declarations.

Terms with a capital letter (Server, Database, Collection, Document, Credential, Filter, Raw SQL) are defined in [CONTEXT.md](CONTEXT.md).

> Status: 0.2.0. The API is small and tested, but it is still 0.x, so minor versions may change it. Since 0.1.0, equality in `where` is written `"=="` instead of `"="`.

## Contents

- [Set up](#set-up)
  - [Using the library](#using-the-library)
  - [Working on this repository](#working-on-this-repository)
- [Methods at a glance](#methods-at-a-glance)
  - [Client](#client)
  - [Collection: one Document at a time](#collection-one-document-at-a-time)
  - [Query: many Documents](#query-many-documents)
  - [Operators for `where`](#operators-for-where)
- [How to use](#how-to-use)
  - [Create a client and run Raw SQL](#create-a-client-and-run-raw-sql)
  - [Insert and get Documents](#insert-and-get-documents)
  - [Find Documents with a Filter](#find-documents-with-a-filter)
  - [Update, delete and upsert one Document](#update-delete-and-upsert-one-document)
  - [Update and delete many Documents](#update-and-delete-many-documents)
  - [Handling errors](#handling-errors)
  - [Timeouts and cancellation](#timeouts-and-cancellation)
- [Security model](#security-model)
- [What comes back: read-back quirks and number precision](#what-comes-back-read-back-quirks-and-number-precision)
- [Out of scope for v1](#out-of-scope-for-v1)
- [Roadmap](#roadmap)
- [Troubleshooting](#troubleshooting)
- [Reference](#reference)
- [Licence](#licence)

## Set up

### Using the library

You need:

- **Node 20.3 or newer.** The client uses `AbortSignal.any`, which arrived in Node 20.3.0. CI runs the full suite on Node 22 and 24 and smoke-tests the built package on Node 20.3.0, the minimum.
- **A running NodeDB Server** that you can reach over HTTP(S), with **TLS enabled** for anything beyond local development. The client refuses plain `http://` to non-local hosts by default (see [Security model](#security-model)). TLS is set up on the Server; see NodeDB's [documentation](https://github.com/NodeDB-Lab/nodedb).
- **A Credential** with grants on the Collections you will touch. The HTTP API accepts only `Authorization: Bearer <token>`, where the token is an API key (`ndb_...`) or a JWT. There is no HTTP login. To get an API key, connect to the Server over pgwire (for example with `psql`, port 6432 by default) as a user with the right to do so and run `CREATE API KEY FOR <user>`; the key is shown once, so store it in your secret manager. Details are in NodeDB's documentation.

```sh
npm install nodedb-ts-client
```

The Collection you work with must already exist: the library does no schema management. Create it with Raw SQL (see below).

### Working on this repository

You need Node 22.12 or newer (the build and test tooling, tsup and vitest, requires it), npm and Docker.

```sh
git clone https://github.com/razmans/nodedb-ts-client.git
cd nodedb-ts-client
npm install
```

Start a local Server in Docker. The image is pinned (`farhansyah/nodedb:0.6.2`); HTTP is on 6480 and pgwire on 6432:

```sh
npm run nodedb:start
curl -sf localhost:6480/health/ready   # repeat until it answers
# when finished:
npm run nodedb:stop
```

The integration tests read these environment variables (the defaults match the container above):

| Variable                    | Default                 | Meaning                                       |
| --------------------------- | ----------------------- | --------------------------------------------- |
| `NODEDB_URL`                | `http://localhost:6480` | HTTP base URL of the Server                   |
| `NODEDB_PG_HOST`            | `localhost`             | pgwire host, used once to create an API key   |
| `NODEDB_PG_PORT`            | `6432`                  | pgwire port                                   |
| `NODEDB_SUPERUSER_PASSWORD` | `testpass123`           | password of the `nodedb` user in the test run |

Commands:

```sh
npm test                    # unit tests, no Server needed
npm run test:integration    # needs the container; also runs every README example
npm run lint                # Biome lint and format check (npm run format fixes)
npm run typecheck
npm run build               # tsup: ESM, CJS and .d.ts into dist/
npm run check:package       # publint + are-the-types-wrong, after a build
```

**Every example in this README is executed in CI.** The integration test `test/integration/readme-examples.test.ts` extracts each fenced `ts` block, type-checks it against `src/` and runs it against the container, so an example that stops compiling or stops working fails the build. Each block is a standalone module (blocks run in README order, and a few reuse a Collection an earlier block created, as they say). A block whose first line is `// @check-only` is type-checked but not run (it needs something CI does not have, such as an `https` Server). Most blocks begin by dropping their Collection so they can be re-run.

**Releasing.** `.github/workflows/release.yml` publishes to npm with provenance. It runs only when triggered by hand (`workflow_dispatch`), re-runs the full checks first, and needs an `NPM_TOKEN` repository secret. Nothing publishes automatically.

## Methods at a glance

A quick map of every method. The sections under [How to use](#how-to-use) show each one with a working example. In the tables, `T` is your Document type and `opts` is the optional last argument (`database`, `readConsistency`, `signal`).

### Client

| Method                                   | What it does                                                                             | Returns                   |
| ---------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------- |
| `createClient({ url, credential, ... })` | Creates the client. Create it once, when your app starts.                                | `Client`                  |
| `client.sql<T>(sql, opts?)`              | Sends **Raw SQL** exactly as written. Nothing is escaped, so never put user input in it. | `Promise<T[]>` (the rows) |
| `client.collection<T>(name, options?)`   | Gives you a typed handle on one Collection. Nothing is sent yet.                         | `Collection<T>`           |

### Collection: one Document at a time

| Method              | What it does                                                | Returns                                            | Good to know                                                                                     |
| ------------------- | ----------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `insert(doc)`       | Stores one Document.                                        | The Document as stored                             | `id` can be left out only where the Server generates it. A duplicate `id` is an error.           |
| `insertMany(docs)`  | Stores several Documents in one statement.                  | The Documents as stored, in order                  | Every Document needs exactly the same fields. An empty list sends nothing.                       |
| `get(id)`           | Fetches one Document by `id`.                               | The Document, or `null` if there is none           | A missing Document is not an error.                                                              |
| `update(id, patch)` | Changes the fields in `patch` on one Document.              | The updated Document, or `null` if there is none   | `patch` must be a non-empty plain object and must not contain `id`. `null` sets a field to null. |
| `delete(id)`        | Removes one Document by `id`.                               | `true` if one was removed, `false` if none existed |                                                                                                  |
| `upsert(doc)`       | Writes a Document whether or not its `id` exists.           | The Document as stored                             | `id` is required. On an existing Document it **merges**: fields you leave out keep their value.  |
| `query()`           | Starts a [Query](#query-many-documents) on this Collection. | `Query<T>`                                         | Nothing is sent until you call `find`, `count`, `updateWhere` or `deleteWhere`.                  |
| `where(...)`        | Shorthand for `query().where(...)`.                         | `Query<T>`                                         |                                                                                                  |

### Query: many Documents

Every Query method returns a **new** Query, so a half-built Query can be reused. Nothing is sent until one of the last four methods below.

| Method                          | What it does                                                       | Returns                                   | Good to know                                                                                                                                                        |
| ------------------------------- | ------------------------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `where(field, operator, value)` | Adds a condition. Several `where` calls are combined with AND.     | `Query<T>`                                | Field names and value types are checked against `T`. See the [operators](#operators-for-where).                                                                     |
| `where(group)`                  | Adds a group of conditions, all combined with AND.                 | `Query<T>`                                | The group is a function that builds on an empty Filter. It needs at least one condition.                                                                            |
| `or(branch1, branch2, ...)`     | Adds a condition that holds when **at least one** branch holds.    | `Query<T>`                                | Conditions inside one branch are combined with AND. It needs at least one branch.                                                                                   |
| `not(branch)`                   | Adds a condition that holds when the branch does **not** hold.     | `Query<T>`                                |                                                                                                                                                                     |
| `orderBy(field, direction?)`    | Sorts the results. Direction is `"asc"` (the default) or `"desc"`. | `Query<T>`                                | Call it again to add a tie-breaking field.                                                                                                                          |
| `limit(n)`                      | Returns at most `n` Documents.                                     | `Query<T>`                                | `n` must be a non-negative whole number.                                                                                                                            |
| `offset(n)`                     | Skips the first `n` Documents.                                     | `Query<T>`                                | Use it with `orderBy`, or the order is not defined.                                                                                                                 |
| `toFilter()`                    | The conditions of this Query, without ordering or paging.          | `Filter<T>`                               |                                                                                                                                                                     |
| `find(opts?)`                   | **Runs** the Query and returns the matching Documents.             | `Promise<T[]>`                            |                                                                                                                                                                     |
| `count(opts?)`                  | **Runs** the Query and counts the matching Documents.              | `Promise<number>`                         | Ordering is ignored. `limit` or `offset` makes it throw `ValidationError`.                                                                                          |
| `updateWhere(patch, opts?)`     | **Changes** every matching Document.                               | `Promise<number>` (how many changed)      | Throws `ValidationError` if there is no `.where(...)`, unless you pass `{ all: true }`. Same patch rules as `update`. `orderBy`, `limit` and `offset` are rejected. |
| `deleteWhere(opts?)`            | **Removes** every matching Document.                               | `Promise<number>` (how many were removed) | Same guard and same rejections as `updateWhere`.                                                                                                                    |

Both bulk writes send **one** statement, and a call that times out may still have been applied. `{ all: true }` only matters when there is no `.where(...)`. It never widens a Query that has conditions.

### Operators for `where`

Equality is written `"=="`, not `"="`. A single `"="` is rejected with a `ValidationError` (and is a type error in TypeScript). The Server still receives a single `=`.

| Operator          | Example                                   | Meaning                                    | Good to know                                                                                                                                     |
| ----------------- | ----------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `==`              | `where("animal", "==", "chicken")`        | Equal to                                   | `null` is not allowed; use `is null`.                                                                                                            |
| `!=`              | `where("animal", "!=", "chicken")`        | Not equal to                               | `null` is not allowed. A Document where the field is **missing** does not match, but one where it is an explicit `null` does.                    |
| `>` `>=` `<` `<=` | `where("age", ">=", 18)`                  | Greater than, at least, less than, at most | Only for string, number, bigint and Date fields.                                                                                                 |
| `in`              | `where("city", "in", ["Oslo", "Bergen"])` | Equal to any value in the list             | `in []` matches nothing. A `null` in the list is rejected.                                                                                       |
| `not in`          | `where("city", "not in", ["Oslo"])`       | Equal to none of the values in the list    | `not in []` matches everything. A `null` in the list is rejected.                                                                                |
| `like`            | `where("name", "like", "An%")`            | Matches a text pattern                     | Only for string fields. `%` and `_` are wildcards, and the library cannot escape them, so handle them yourself if the pattern comes from a user. |
| `is null`         | `where("city", "is null")`                | The field is null **or missing**           | Takes no value.                                                                                                                                  |
| `is not null`     | `where("city", "is not null")`            | The field has a value                      | Takes no value.                                                                                                                                  |

## How to use

The examples assume a local Server and read `NODEDB_URL` and `NODEDB_API_KEY` from the environment. Replace them with your own URL and Credential.

### Create a client and run Raw SQL

```ts
import { createClient } from "nodedb-ts-client";

const db = createClient({
  url: process.env.NODEDB_URL ?? "http://localhost:6480", // https:// anywhere but localhost
  // A string, or a sync/async function returning one. A function is called on
  // every request and never cached, so rotating tokens just work.
  credential: () => process.env.NODEDB_API_KEY!,
  // Optional: the default Database, sent as the X-NodeDB-Database header.
  database: "default",
  // Optional: per-request timeout in milliseconds (default 30000).
  timeoutMs: 10_000,
});

await db.sql("DROP COLLECTION IF EXISTS people");
await db.sql("CREATE COLLECTION people");
await db.sql("INSERT INTO people (id, name) VALUES ('p1', 'Ann')");

type Person = { id: string; name: string };

// Rows come back typed as Person[].
const people = await db.sql<Person>("SELECT id, name FROM people");

// Per-call Database override and read consistency.
const eventual = await db.sql<Person>("SELECT id, name FROM people", {
  database: "default",
  readConsistency: "eventual", // "strong" | "eventual" | `bounded_staleness:${seconds}`
});
console.log(people.length, eventual.length); // 1 1
```

`createClient` options: `url`, `credential`, and optionally `database`, `timeoutMs`, `allowInsecure`, `debug` and `transport` (replaces the built-in `fetch` transport, for tests or proxies).

`createClient` and `sql` throw a `ValidationError` before any request for: a `credential` (or the string a `credential` function returns) that is not a non-empty string of visible ASCII characters (an unset environment variable shows up here; the message never contains the Credential), a `database` that is not printable ASCII without surrounding spaces, and a `timeoutMs` that is not an integer from 1 to 2147483647 (larger values would be silently cut to 1 ms by the runtime).

Raw SQL is sent exactly as written. The library escapes nothing in it, so **never splice untrusted input into a Raw SQL string**; use the typed Collection API below for that.

### Insert and get Documents

`db.collection<T>(name)` gives a typed handle on a Collection. `T` is your Document type and must have an `id` (a `string` or a `number`).

```ts
import { createClient } from "nodedb-ts-client";

const db = createClient({
  url: process.env.NODEDB_URL ?? "http://localhost:6480",
  credential: process.env.NODEDB_API_KEY!,
});

type Note = { id: string; text: string; tags: string[] };

await db.sql("DROP COLLECTION IF EXISTS notes");
await db.sql("CREATE COLLECTION notes"); // schemaless
const notes = db.collection<Note>("notes");

// insert returns the Document as stored.
const stored = await notes.insert({ id: "n1", text: "it's fine", tags: ["a", "b"] });
const same = await notes.get("n1"); // Note, or null when there is no such Document
const missing = await notes.get("nope"); // null

// insertMany sends one statement; results come back in input order.
const many = await notes.insertMany([
  { id: "n2", text: "two", tags: [] },
  { id: "n3", text: "three", tags: ["x"] },
]);
console.log(stored.text, same?.text, missing, many.length); // it's fine it's fine null 2
```

Every method on a Collection takes an optional last argument `{ database, readConsistency, signal }`, as `sql` does.

**Ids.** By default `id` is required. Where the Server generates it (schemaless Collections, and strict ones declared `id UUID PRIMARY KEY DEFAULT gen_uuid_v7()`), say so and `id` becomes optional on input:

```ts
import { createClient } from "nodedb-ts-client";

const db = createClient({
  url: process.env.NODEDB_URL ?? "http://localhost:6480",
  credential: process.env.NODEDB_API_KEY!,
});

type Event = { id: string; text: string };

await db.sql("DROP COLLECTION IF EXISTS events");
await db.sql("CREATE COLLECTION events");
const events = db.collection<Event, true>("events", { generatedId: true });
const event = await events.insert({ text: "no id given" });
console.log(event.id); // a numeric string such as "1" on a schemaless Collection; a UUID v7 on a strict one
```

`generatedId` only changes the types. A strict Collection without an id default rejects an omitted `id` with a `QueryError` (409), and a duplicate `id` is a `QueryError` (409) too.

**Supported value types**

| You pass                              | Written as                               | Notes                                                                                 |
| ------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------- |
| `string`                              | quoted literal, `'` doubled              | any Unicode; lone surrogates are rejected                                             |
| finite `number`, `boolean`, `null`    | bare literal                             |                                                                                       |
| `bigint`                              | exact digits                             | stored exactly, but reads back as a double: see [number precision](#number-precision) |
| `Date`                                | ISO-8601 UTC string                      | reads back as a **string**; type the field as `string`                                |
| array                                 | `ARRAY[...]`                             | elements may be any supported value; an object inside an array is stored as JSON text |
| plain object (`{}` or null prototype) | JSON string literal, nested to any depth | `Date` inside becomes an ISO string, `bigint` an exact number                         |

Rejected with a `ValidationError`, before any request is sent: `undefined` (also nested; give `null` instead), `NaN`, `Infinity`, functions, symbols, `Map`, `Set`, `Uint8Array`, class instances, boxed primitives, an invalid `Date`, a circular structure, nesting deeper than 64 levels, and a Collection or field name that is not `[A-Za-z_][A-Za-z0-9_]{0,62}`. A Document must be a non-empty plain object, and so must a patch; class instances, `Map`, `Set` and boxed values are refused at the top level too.

**`insertMany`** sends **one** `INSERT ... VALUES (...), (...) RETURNING *` statement:

- Every Document must have exactly the same fields, because the statement shares one column list. Give an absent optional field as an explicit `null`. A mismatch (including mixing Documents with and without `id`) is a `ValidationError`.
- All Documents are serialized and validated before anything is sent, so a `ValidationError` means nothing was written. An empty list returns `[]` and sends nothing.
- Atomicity is the **Server's** behaviour, not something the library promises. On the pinned image (NodeDB 0.6.2, single node) a statement the Server rejects at run time (duplicate key, type mismatch, NOT NULL) wrote nothing, and the integration tests check that. It is observed, not documented, so do not rely on it on other versions or clusters. HTTP has no transactions, and the library never splits or retries a batch.
- A call that times out or is aborted may still have been applied. Check before repeating it.

### Find Documents with a Filter

`collection.query()` starts an immutable **Query**; `collection.where(...)` is shorthand for `collection.query().where(...)`. Nothing is sent until `find()` or `count()`. Every method returns a **new** Query, so a half-built one can be reused.

```ts
import { createClient } from "nodedb-ts-client";

const db = createClient({
  url: process.env.NODEDB_URL ?? "http://localhost:6480",
  credential: process.env.NODEDB_API_KEY!,
});

type User = { id: string; name: string; age: number; city: string | null };

await db.sql("DROP COLLECTION IF EXISTS users");
await db.sql("CREATE COLLECTION users");
const users = db.collection<User>("users");
await users.insertMany([
  { id: "u1", name: "Ann", age: 34, city: "Oslo" },
  { id: "u2", name: "Bob", age: 17, city: "Lima" },
  { id: "u3", name: "Cy", age: 70, city: null },
]);

const adults = users.where("age", ">=", 18); // a Query; nothing sent yet

const oslo = await adults.where("city", "==", "Oslo").find(); // User[]
const total = await adults.count(); // number; `adults` is unchanged
console.log(oslo.length, total); // 1 2
```

**Filter cookbook.** Several `where` calls combine with AND. Every value goes through the serializer and every field name is validated, so a value can never change what a Filter means.

```ts
import { createClient } from "nodedb-ts-client";

const db = createClient({
  url: process.env.NODEDB_URL ?? "http://localhost:6480",
  credential: process.env.NODEDB_API_KEY!,
});

type User = { id: string; name: string; age: number; city: string | null };
const users = db.collection<User>("users"); // the Collection from the previous example

await users.where("name", "==", "Ann").find(); // also "!=", ">", ">=", "<", "<="
await users.where("city", "in", ["Oslo", "Lima"]).find(); // also "not in"
await users.where("name", "like", "A%").find(); // % and _ are wildcards
await users.where("city", "is null").find(); // also "is not null"
await users.where("age", ">", 18).where("city", "==", "Oslo").find(); // AND

// OR and NOT take branches, each built on an empty Filter.
await users
  .query()
  .or(
    (f) => f.where("city", "==", "Oslo"),
    (f) => f.where("age", ">", 60).where("city", "is null"), // a branch's own conditions are ANDed
  )
  .find();
await users
  .query()
  .not((f) => f.where("city", "==", "Oslo"))
  .find();

// Group conditions inside where, to nest freely.
await users
  .where((f) =>
    f.where("age", ">", 18).or(
      (g) => g.where("name", "==", "Ann"),
      (g) => g.where("name", "==", "Bob"),
    ),
  )
  .find();
```

Rules worth knowing:

- Compare with `null` using `"is null"` / `"is not null"`. `where("city", "==", null)` is a type error and throws `ValidationError` at run time.
- **An `in []` Filter matches nothing**, and `not in []` matches everything, as set logic says. (The Server rejects `IN ()`, so the library writes `1 = 0` / `1 = 1`.) A `null` inside an `in` list throws `ValidationError`.
- **Negative Filters follow the Server, not strict three-valued SQL.** A Document with an explicit `null` matches `!=`, `not in` and NOT LIKE, while a Document where the field is missing matches `not(...)` but not `!=` or `not in`. `is null` matches both. The library does not normalise this; see [docs/server-facts.md](docs/server-facts.md).
- Values are compared as the Server stores them (see [What comes back](#what-comes-back-read-back-quirks-and-number-precision)); a float on a schemaless Collection is stored as a string, so compare it as one.

**Ordering and paging**

```ts
import { createClient } from "nodedb-ts-client";

const db = createClient({
  url: process.env.NODEDB_URL ?? "http://localhost:6480",
  credential: process.env.NODEDB_API_KEY!,
});

type User = { id: string; name: string; age: number; city: string | null };
const users = db.collection<User>("users"); // from the earlier example

const page = await users
  .where("age", ">=", 18)
  .orderBy("age", "desc") // direction defaults to "asc"
  .orderBy("name") // extra calls add tie-breakers
  .limit(20)
  .offset(0) // page 1 of 20
  .find();
console.log(page.map((u) => u.name)); // [ "Cy", "Ann" ]
```

`limit` and `offset` must be non-negative safe integers (`ValidationError` otherwise). Without an `orderBy`, which Documents fall on a page is up to the Server, so always order when paging. `count()` ignores ordering and throws `ValidationError` if `limit` or `offset` is set.

**Compile-time checking.** Field names and value types come from your Document type:

```ts
// @check-only
import { createClient } from "nodedb-ts-client";

type User = { id: string; name: string; age: number; city: string | null };
const db = createClient({ url: "http://localhost:6480", credential: "x" });
const users = db.collection<User>("users");

// @ts-expect-error no such field
users.where("agee", ">", 18);
// @ts-expect-error age is a number
users.where("age", "==", "18");
users.where("name", ">", "A"); // fine: strings are ordered
// @ts-expect-error like needs a string field
users.where("age", "like", "1%");
// @ts-expect-error use "is null"
users.where("city", "==", null);
// @ts-expect-error no such field
users.query().orderBy("nope");
```

An untyped Collection (`db.collection("x")`) accepts any field and value, and `find()` returns `AnyDocument[]`. `query.toFilter()` returns a Query's Filter alone, and `filterToSql(filter)` gives its SQL condition (no `WHERE`).

### Update, delete and upsert one Document

```ts
import { createClient } from "nodedb-ts-client";

const db = createClient({
  url: process.env.NODEDB_URL ?? "http://localhost:6480",
  credential: process.env.NODEDB_API_KEY!,
});

type Note = { id: string; text: string; tags: string[] | null };

await db.sql("DROP COLLECTION IF EXISTS notes_one");
await db.sql("CREATE COLLECTION notes_one");
const notes = db.collection<Note>("notes_one");
await notes.insert({ id: "n1", text: "first", tags: ["a"] });

// update changes the given fields; returns the Document as stored, or null if there is none.
const updated = await notes.update("n1", { text: "edited" }); // Note | null
const none = await notes.update("nope", { text: "x" }); // null, nothing written
await notes.update("n1", { tags: null }); // null sets a field to null

// upsert writes whether or not the id exists, and MERGES: fields you leave out keep their value.
await notes.upsert({ id: "n1", text: "merged" } as Note);
const merged = await notes.get("n1"); // text "merged", tags still null
const created = await notes.upsert({ id: "n9", text: "hello", tags: [] });

// delete: true if a Document was removed, false if none existed.
const removed = await notes.delete("n1"); // true
const again = await notes.delete("n1"); // false
console.log(updated?.text, none, merged?.text, merged?.tags, created.id, removed, again);
```

- `update` patches only the given fields. The patch must be a non-empty plain object (an empty patch is a `ValidationError`), must not contain `id` (a `ValidationError`; the Server also refuses to change a primary key), and may not hold `undefined` (use `null`).
- `upsert` needs an `id` (a `ValidationError` without one). On an existing Document it is a **merge**, not a replace. To replace a Document wholesale, `delete` then `insert`.
- Ids and values are escaped like everything else, so hostile strings stay data.
- A call that times out or is aborted may still have been applied.

### Update and delete many Documents

`updateWhere` and `deleteWhere` live on a Query and apply to the Documents its `.where(...)` selects. Each sends **one** statement (several statements would not be atomic) and returns the number of Documents affected, read from the Server's `affected` field. The Server has rarely answered a write that matched nothing with an empty reply instead of `affected: 0`; the library counts that as 0 (details in `docs/server-facts.md`).

```ts
import { createClient, ValidationError } from "nodedb-ts-client";

const db = createClient({
  url: process.env.NODEDB_URL ?? "http://localhost:6480",
  credential: process.env.NODEDB_API_KEY!,
});

type Job = { id: string; n: number; state: string };

await db.sql("DROP COLLECTION IF EXISTS jobs");
await db.sql("CREATE COLLECTION jobs");
const jobs = db.collection<Job>("jobs");
await jobs.insertMany([
  { id: "j1", n: 1, state: "new" },
  { id: "j2", n: 2, state: "new" },
  { id: "j3", n: 30, state: "new" },
]);

// Only the matching Documents change.
const changed = await jobs.where("n", "<", 10).updateWhere({ state: "old" }); // 2
const removed = await jobs.where("state", "==", "old").deleteWhere(); // 2

// A Query with no conditions is refused unless you opt in explicitly.
try {
  await jobs.query().deleteWhere();
} catch (err) {
  console.log(err instanceof ValidationError); // true: nothing was sent
}
const everything = await jobs.query().deleteWhere({ all: true }); // 1
console.log(changed, removed, everything);
```

- **The `{ all: true }` guard.** A Query with no conditions is refused with a `ValidationError` before anything is sent, unless you pass `{ all: true }`. An empty group such as `where((f) => f)` or `or()` with no branches already throws when built, so it can never act as "match everything". `where("id", "in", [])` is a real condition that matches nothing (affects 0). `{ all: true }` never widens a Query that has conditions.
- **No `orderBy`, `limit` or `offset`.** The Server answers 400 to `UPDATE ... LIMIT` and `DELETE ... ORDER BY/LIMIT`, so a Query that sets any of them is a `ValidationError` instead of being applied to more Documents than intended.
- The patch for `updateWhere` follows the `update` rules: a non-empty plain object, no `id`, no `undefined` (use `null`).
- Both take an optional last argument `{ all, database, readConsistency, signal }`. `BulkWriteOptions` is the exported type of that argument.
- **A timed-out or aborted bulk write may still have been applied** by the Server. Each call is a single statement, so it either applies fully or not at all as far as the Server is concerned, but you cannot tell which from a timeout. Check before repeating it.

### Handling errors

Every error extends `NodeDbError` and carries `status` (HTTP status, when a response arrived), `serverMessage` (the Server's text) and `code` (for example `NDB-5001`, when sent).

| Class                 | When                                                                                 | Extra                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `AuthenticationError` | 401 or 403: missing, invalid or ungranted Credential (also from a gateway)           |                                                                                                                               |
| `RateLimitError`      | 429 (also from a gateway)                                                            | `rateLimit` (`limit`, `remaining`, `reset` as strings: an unlimited Server reports 18446744073709551615), `retryAfterSeconds` |
| `ConnectionError`     | no response: network failure, timeout, abort                                         | `reason`: `"network" \| "timeout" \| "aborted"`                                                                               |
| `QueryError`          | any other error status: bad SQL (400), unknown Collection (404), conflict (409), 5xx |                                                                                                                               |
| `ValidationError`     | invalid client options or input, raised before any request                           |                                                                                                                               |
| `ProtocolError`       | a redirect, a response whose `Content-Type` is not the NodeDB one, or a bad 2xx body |                                                                                                                               |

```ts
import {
  AuthenticationError,
  ConnectionError,
  createClient,
  QueryError,
  RateLimitError,
} from "nodedb-ts-client";

const db = createClient({
  url: process.env.NODEDB_URL ?? "http://localhost:6480",
  credential: process.env.NODEDB_API_KEY!,
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  await db.sql("SELECT id FROM collection_that_does_not_exist");
} catch (err) {
  if (err instanceof RateLimitError) {
    await sleep((err.retryAfterSeconds ?? 1) * 1000); // you decide whether to retry
  } else if (err instanceof AuthenticationError) {
    // refresh or fix the Credential
  } else if (err instanceof QueryError) {
    console.log(err.status, err.serverMessage); // 404 and the Server's text
  } else if (err instanceof ConnectionError) {
    // err.reason tells network, timeout and abort apart
  } else {
    throw err;
  }
}
```

Two details that matter:

- **The `Content-Type` check turns a non-NodeDB response into a `ProtocolError`, even a 5xx.** The client requires `application/vnd.nodedb.v1+json`, so an error page from a load balancer or proxy (a 502 or 503 as `text/html`, for example) surfaces as a `ProtocolError` with its `status`, not as a `QueryError`. Treat a `ProtocolError` as "something other than NodeDB answered". The exception is 401, 403 and 429: these keep their `AuthenticationError` and `RateLimitError` even when a gateway sends them without the NodeDB media type (`serverMessage` is then the first 500 characters of the body, and `Retry-After` and the rate-limit headers are still read), so you can always branch on them.
- The library never retries a request. A `RateLimitError` or a `ConnectionError` is yours to handle.

### Timeouts and cancellation

Each request times out after `timeoutMs` (default 30000, an integer up to 2147483647). Pass an `AbortSignal` per call to cancel earlier. Both surface as a `ConnectionError`, with `reason` set to `"timeout"` or `"aborted"`. The signal works on `sql`, every Collection method and every Query method.

```ts
import { ConnectionError, createClient } from "nodedb-ts-client";

const db = createClient({
  url: process.env.NODEDB_URL ?? "http://localhost:6480",
  credential: process.env.NODEDB_API_KEY!,
  timeoutMs: 5_000,
});

const controller = new AbortController();
controller.abort(); // in real code: setTimeout(() => controller.abort(), 1_000), or a user action
try {
  await db.sql("SELECT 1 AS x", { signal: controller.signal });
} catch (err) {
  if (err instanceof ConnectionError && err.reason === "aborted") {
    console.log("cancelled by us");
  } else {
    throw err;
  }
}
```

A timed-out or aborted write may still have been applied by the Server. Aborting stops the client waiting; it does not roll anything back.

## Security model

**Why the library escapes values itself.** The Server's `POST /v1/query` endpoint takes bare SQL text and has no bind parameters, so a value can only reach it inside the SQL string. The library therefore builds every statement itself and escapes every value and identifier, so that caller-supplied data cannot change a statement's structure. The decision, the alternatives and the consequences are in [ADR 0001](docs/adr/0001-client-side-escaping.md), and the exact rules, each pinned by an integration test against the real Server, are in [docs/server-facts.md](docs/server-facts.md). In short:

- Strings are single-quoted with `'` doubled. A backslash is an ordinary character on the Server and is left alone.
- Identifiers (Collection and field names) must match `^[A-Za-z_][A-Za-z0-9_]{0,62}$`, and are double-quoted, which makes them case-sensitive. A `"` is never escaped: the Server rejects identifiers that contain one, so the library refuses them.
- Anything it cannot encode unambiguously (`undefined`, `NaN`, `Infinity`, functions, class instances, ...) throws a `ValidationError` instead of being coerced.
- The library never joins separate statements, because the Server accepts `;`-separated statements in one request and a single escaping bug could smuggle in a second one.

```ts
import { createClient, serializeValue, ValidationError } from "nodedb-ts-client";

const db = createClient({
  url: process.env.NODEDB_URL ?? "http://localhost:6480",
  credential: process.env.NODEDB_API_KEY!,
});

await db.sql("DROP COLLECTION IF EXISTS accounts");
await db.sql("CREATE COLLECTION accounts");
const accounts = db.collection<{ id: string; name: string }>("accounts");
await accounts.insert({ id: "a1", name: "Ann" });

// A hostile value stays data: it matches no one, and nothing else happens.
const hostile = "x' OR '1'='1";
console.log((await accounts.where("name", "==", hostile).find()).length); // 0
console.log(serializeValue(hostile)); // 'x'' OR ''1''=''1'

// A hostile identifier is refused before any request is sent.
try {
  accounts.where("name\" = 'x' --" as "name", "==", "y");
} catch (err) {
  console.log(err instanceof ValidationError); // true
}
```

**Secure transport by default.** `createClient` throws a `ValidationError` for a plain `http://` URL to any host except `localhost`, `127.0.0.1` and `::1`, because the Credential would cross the network unencrypted. Use `https://`. If you really run on a trusted private network without TLS, opt out explicitly:

```ts
// @check-only
import { createClient } from "nodedb-ts-client";

createClient({ url: "http://10.0.0.5:6480", credential: "token", allowInsecure: true });
```

Redirects are never followed: a redirect response throws a `ProtocolError`, so `Authorization` can never be forwarded to another origin. Every request sends `Accept: application/vnd.nodedb.v1+json`, and a response with any other `Content-Type` throws a `ProtocolError`. The library never retries a request and never logs anything.

**The Credential is a function for a reason.** Pass `credential: () => getToken()` (sync or async) and it is called on every request and never cached, so short-lived or rotated tokens work without recreating the client. A plain string works too.

**Redaction.** Errors never contain the `Authorization` header, and a Credential echoed back inside a Server message is replaced with `[REDACTED]`. The failing Raw SQL is left out of errors unless you create the client with `debug: true`, which sets `err.sql`. Raw SQL can contain sensitive values, so keep `debug` off in production.

**What the library does NOT protect against**

- **LIKE wildcards in user input.** The value of a `like` Filter is escaped as a string, so it cannot break out of the statement, but `%` and `_` inside it are still wildcards. A user who types `%` matches everything. How to escape them literally on the Server was not verified, so if the value comes from a user, strip or reject `%` and `_` yourself, or avoid `like`.
- **Raw SQL.** `db.sql(...)` sends your text unmodified. Anything you concatenate into it is yours to escape.
- **A Server without TLS.** The `allowInsecure` switch removes the check; the Credential and every Document then travel in clear text.
- **A leaked or over-privileged Credential.** The library cannot limit what the Credential may do. Give it only the grants it needs.
- **Authorization and tenancy.** Which Documents a caller may see or change is the Server's grants and your application logic, not the library's.
- **Atomicity across calls.** HTTP has no transactions. Multi-Document writes are one statement, and whether a statement is all-or-nothing is the Server's behaviour (see `insertMany`).

## What comes back: read-back quirks and number precision

Results are the Server's raw JSON. The library does **not** revive types, because it cannot tell a stored object from a string that merely looks like JSON. What the Server returns depends on the kind of Collection.

| Value you wrote              | Schemaless Collection                                       | Strict Collection (`JSON` / `ARRAY` / `FLOAT` columns) |
| ---------------------------- | ----------------------------------------------------------- | ------------------------------------------------------ |
| nested object                | a JSON **string** (`"{\"a\":1}"`): `JSON.parse` it yourself | the object                                             |
| array of strings or integers | the array                                                   | the array                                              |
| float inside an array        | stringified (`[1, "2.5"]`)                                  | the array                                              |
| top-level float (`2.5`)      | the string `"2.5"`                                          | the number                                             |
| `Date`                       | ISO string                                                  | ISO string                                             |

So on a schemaless Collection, type a nested object field as `string` (or `JSON.parse` on read) and a float field as `string | number`. If you want `T` to match what you read, use a strict Collection. Querying into a stored object still works on the Server.

```ts
import { createClient } from "nodedb-ts-client";

const db = createClient({
  url: process.env.NODEDB_URL ?? "http://localhost:6480",
  credential: process.env.NODEDB_API_KEY!,
});

await db.sql("DROP COLLECTION IF EXISTS loose");
await db.sql("CREATE COLLECTION loose");
// The schemaless Collection hands the nested object back as a string, and the float too.
const loose = db.collection<{ id: string; meta: string; price: string }>("loose");
const row = await loose.insert({ id: "l1", meta: { a: 1 } as never, price: 2.5 as never });
console.log(typeof row.meta, typeof row.price); // string string
console.log(JSON.parse(row.meta)); // { a: 1 }
```

Also on a **schemaless** Collection, `get`, `update` and `delete` look Documents up with `id IN (...)` rather than `id = ...`, because the Server's point lookup drops a Server-generated `id` from the row. You do not need to do anything about this; it is why `get` always returns a Document with its `id`.

### Number precision

**Integers beyond 2^53 lose precision on the way back.** The Server speaks JSON and the client reads it with `JSON.parse`, so a number larger than `Number.MAX_SAFE_INTEGER` (2^53 - 1, which is 9007199254740991) is rounded to the nearest double. A `bigint` you write is stored exactly, but it reads back rounded. If you need exact large integers, store them as strings and convert on your side.

```ts
import { createClient } from "nodedb-ts-client";

const db = createClient({
  url: process.env.NODEDB_URL ?? "http://localhost:6480",
  credential: process.env.NODEDB_API_KEY!,
});

await db.sql("DROP COLLECTION IF EXISTS big");
await db.sql("CREATE COLLECTION big");
const big = db.collection<{ id: string; n: number }>("big");
const stored = await big.insert({ id: "b1", n: 9007199254740993 }); // 2^53 + 1 is already rounded in JS
console.log(Number.isSafeInteger(stored.n)); // false
```

## Out of scope for v1

- **Streaming** of large result sets (see the [roadmap](#roadmap)).
- **`live()`** subscriptions and change feeds.
- **Browser use.** The library is built for Node. Browser apps should go through your own backend; there is no CORS verification yet.
- **Schema management.** No `createCollection`, migrations or index management; use Raw SQL.
- **Joins, aggregates other than `count`, projections and vector or graph features** in the typed API. Use Raw SQL for them.
- **Transactions.** HTTP offers none.
- **Retries, connection pooling and caching.** The library never retries on its own.
- **WebSocket and pgwire transports.** Only HTTP `POST /v1/query`. A custom `Transport` can be supplied, but it is not a stable extension point yet.
- **Reviving types on read.** Results are the Server's JSON as it comes (see above).
- **Bind parameters.** The Server has none; values are escaped client-side (ADR 0001). If NodeDB adds a `params` field, escaping can be replaced behind the same API.

## Roadmap

1. **Streaming** results for large reads.
2. **`live()`**: subscribe to changes on a Collection or Query.
3. **Browser support via a backend**: an endpoint-friendly, CORS-aware setup so browser apps can use the typed API through your server.

The order is a plan, not a promise.

## Troubleshooting

| Symptom                                                                    | Likely cause and fix                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ValidationError: Refusing plain http to <host>`                           | The URL is `http://` to a non-local host. Use `https://`, or `allowInsecure: true` on a trusted network.                                                                                                                                                                 |
| `ValidationError: Invalid identifier ...`                                  | A Collection or field name does not match `^[A-Za-z_][A-Za-z0-9_]{0,62}$`. Rename it; quotes, dots, spaces, dashes and non-ASCII are refused.                                                                                                                            |
| `ValidationError` about `undefined`, `NaN`, a class instance, ...          | The value cannot be encoded safely. Give `null` instead of `undefined`, and convert `Map`, `Set` and class instances to plain objects or arrays first.                                                                                                                   |
| `ValidationError: insertMany needs every Document to have the same fields` | Documents differ in their keys. Give a missing optional field as an explicit `null`.                                                                                                                                                                                     |
| `ValidationError: updateWhere needs a .where(...) condition`               | A bulk write with no Filter. Add `.where(...)`, or pass `{ all: true }` if you mean every Document.                                                                                                                                                                      |
| `ValidationError: ... cannot be combined with orderBy, limit or offset`    | The Server does not support them on UPDATE and DELETE. Remove them, or select the ids with `find()` first and use `in`.                                                                                                                                                  |
| `ConnectionError`, `reason: "network"`                                     | The Server is unreachable: wrong URL or port, the Server is down, DNS, a firewall, or a TLS certificate the runtime does not trust (see `err.cause`).                                                                                                                    |
| `ConnectionError`, `reason: "timeout"`                                     | No answer within `timeoutMs`. Raise it, or narrow the query. The write may still have been applied.                                                                                                                                                                      |
| `AuthenticationError` (401 or 403)                                         | The Credential is missing, wrong, expired or lacks grants on that Collection or Database. API keys are shown only once when created.                                                                                                                                     |
| `QueryError` 404                                                           | The Collection does not exist (create it first), or the name has the wrong case: quoted names are case-sensitive.                                                                                                                                                        |
| `QueryError` 409                                                           | A duplicate `id`, or an omitted `id` on a strict Collection with no default. Use `generatedId` only where the Server really generates ids.                                                                                                                               |
| `QueryError` 400                                                           | The Server rejected the SQL: a parse error in Raw SQL, or a column that does not exist on a strict Collection. `err.serverMessage` says which.                                                                                                                           |
| `ProtocolError: unexpected Content-Type`                                   | Something other than NodeDB answered, such as a proxy error page (a 5xx or a 404; 401, 403 and 429 stay typed), a wrong URL path or a non-NodeDB service. Check the URL and the proxy; `err.status` and `err.serverMessage` (the first 500 characters of the body) help. |
| `ProtocolError` about a redirect                                           | The URL redirects (for example `http` to `https`). Redirects are never followed so the Credential cannot leak; use the final URL.                                                                                                                                        |
| A nested object or float comes back as a string                            | Normal on a schemaless Collection: see [What comes back](#what-comes-back-read-back-quirks-and-number-precision).                                                                                                                                                        |
| A large integer is off by a few units                                      | The 2^53 limit: see [Number precision](#number-precision).                                                                                                                                                                                                               |
| A `!=` Filter returns or skips Documents you did not expect                | Negative Filters treat an explicit `null` and a missing field differently on the Server. Add an `is null` / `is not null` branch, and see [docs/server-facts.md](docs/server-facts.md).                                                                                  |
| A `like` Filter matches too much                                           | `%` and `_` in the value are wildcards. See [Security model](#security-model).                                                                                                                                                                                           |
| `npm run test:integration` cannot connect                                  | Start the container (`npm run nodedb:start`) and wait for `/health/ready`; set `NODEDB_URL` and `NODEDB_PG_PORT` if you use other ports.                                                                                                                                 |

## Reference

Everything below is exported from the package root.

- **Functions:** `createClient`, `createQuery` (validates and quotes the table name), `filterToSql`, `serializeValue`, `serializeField`, `quoteIdentifier`, `createFetchTransport`.
- **Errors:** `NodeDbError`, `AuthenticationError`, `RateLimitError`, `ConnectionError`, `QueryError`, `ValidationError`, `ProtocolError`.
- **Types:** `Query` and `Filter` (types only: they cannot be constructed directly, so a caller cannot hand them raw SQL; get one from `collection.query()`, `collection.where()` or `query.toFilter()`), `Client`, `ClientOptions`, `Credential`, `ReadConsistency`, `SqlOptions`, `Collection`, `CollectionOptions`, `CollectionCallOptions`, `AnyDocument`, `DocumentId`, `Insertable`, `Mutations`, `QueryCallOptions`, `BulkWriteOptions`, `QueryRunner`, `SortDirection`, `FilterGroup`, `FieldOf`, `OrderedFieldOf`, `TextFieldOf`, `ValueOf`, `NodeDbErrorInit`, `ConnectionFailure`, `RateLimitInfo`, `Transport`, `TransportRequest`, `TransportResponse`.

## Licence

Apache-2.0
