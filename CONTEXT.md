# NodeDB TypeScript Client

A TypeScript library that lets Node servers (and, later, browser apps through a backend) read and write a remote NodeDB server with typed, injection-safe CRUD.

## Language

**Server**:
A running NodeDB instance that the library connects to over HTTP.
_Avoid_: Backend, node, instance

**Database**:
The top-level container on a Server that holds Collections; a request is bound to exactly one.
_Avoid_: Schema, namespace

**Collection**:
A named set of Documents inside a Database, typed in the library by the caller's document type.
_Avoid_: Table, bucket

**Document**:
One record in a Collection, identified by its `id` field.
_Avoid_: Row, entity, item

**Credential**:
The token the library presents to the Server on each request, supplied by the caller as a string or a function returning one.
_Avoid_: Password, secret, session

**Filter**:
A typed builder expression that selects the Documents an operation applies to.
_Avoid_: Query, where-clause, predicate

**Raw SQL**:
Caller-written SQL sent as-is to the Server, the escape hatch beside the typed Collection API.
_Avoid_: Native query, passthrough
