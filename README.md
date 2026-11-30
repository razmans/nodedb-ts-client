# @razman/nodedb-ts-client

A TypeScript HTTP client for [NodeDB](https://github.com/NodeDB-Lab/nodedb): typed, injection-safe CRUD against a remote NodeDB **Server**. Terms such as Server, Collection and Document are defined in [CONTEXT.md](CONTEXT.md).

> Status: early (0.x). Only Raw SQL is implemented so far; the public API may change freely.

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

`sql` sends Raw SQL as-is: the library does not escape anything for you, so never splice untrusted input into the string. A non-2xx response throws an `Error` containing the status and the Server's message.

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
