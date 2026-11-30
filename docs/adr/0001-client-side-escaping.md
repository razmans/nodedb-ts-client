# The library escapes values client-side

The **Server**'s `POST /v1/query` endpoint and its WebSocket RPC accept bare SQL text with no bind parameters, so a value can only reach the Server inside the SQL string. The library therefore builds every statement itself and escapes every value and identifier (see `docs/server-facts.md` for the exact rules), so that no caller-supplied data can change a statement's structure. **Raw SQL** is the one place the library sends caller-written text unmodified.

## Considered options

- **WebSocket RPC.** Rejected: it takes the same bare SQL text, so it offers no parameter binding, and it adds a stateful connection for no safety gain.
- **An upstream `params` field on `/v1/query`.** The right long-term fix, but it is a change to NodeDB that we do not control and that would not exist in the pinned image. Tracked as a separate follow-up; if it lands, escaping can be replaced behind the same typed API.
- **A pg-wire transport.** The pgwire protocol supports bind parameters, but it is a binary, stateful protocol that needs a Node-only socket client. That breaks the plain-HTTP, `fetch`-only, browser-via-backend goal.

## Consequences

- Injection safety rests on the escaper, so it is the most heavily tested code in the library: arbitrary strings, quotes, backslashes and unicode must round-trip, and a hostile **Filter** value must never change which **Documents** match.
- The escaper must follow the Server's dialect, not standard SQL assumptions: double `'` only, backslash is literal, `E'...'` is unsupported, identifiers are validated against `^[A-Za-z_][A-Za-z0-9_]{0,62}$` and then double-quoted. A `"` is never escaped, because the Server rejects identifiers that contain one (so the library refuses them first).
- Nested objects are sent as JSON string literals and arrays as `ARRAY[...]`; on schemaless **Collections** a nested object reads back as a JSON string.
- Because a multi-statement request is accepted, an escaping bug could let a value smuggle a second statement, so the library never concatenates unescaped input.
- A Server upgrade can change the dialect; the integration tests in `test/integration/server-facts.test.ts` are the tripwire.
