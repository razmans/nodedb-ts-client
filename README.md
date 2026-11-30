# @razman/nodedb-ts-client

A TypeScript HTTP client for [NodeDB](https://github.com/NodeDB-Lab/nodedb): typed, injection-safe CRUD against a remote NodeDB **Server**. Terms such as Server, Collection and Document are defined in [CONTEXT.md](CONTEXT.md).

> Status: early (0.x). Only Raw SQL and the safe transport are implemented so far; the public API may change freely.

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
