# @razman/nodedb-ts-client

A TypeScript HTTP client for [NodeDB](https://github.com/NodeDB-Lab/nodedb): typed, injection-safe CRUD against a remote NodeDB **Server**. Terms such as Server, Collection and Document are defined in [CONTEXT.md](CONTEXT.md).

> Status: early scaffold (0.x). The public API is not implemented yet and may change freely.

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
