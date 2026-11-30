export const PACKAGE_NAME = "@razman/nodedb-ts-client";
export {
  type Client,
  type ClientOptions,
  type Credential,
  createClient,
  type ReadConsistency,
  type SqlOptions,
} from "./client.js";
export type {
  AnyDocument,
  Collection,
  CollectionCallOptions,
  CollectionOptions,
  DocumentId,
  Insertable,
} from "./collection.js";
export {
  AuthenticationError,
  ConnectionError,
  type ConnectionFailure,
  NodeDbError,
  type NodeDbErrorInit,
  ProtocolError,
  QueryError,
  RateLimitError,
  type RateLimitInfo,
  ValidationError,
} from "./errors.js";
export {
  type FieldOf,
  Filter,
  type FilterGroup,
  filterToSql,
  type OrderedFieldOf,
  type TextFieldOf,
  type ValueOf,
} from "./filter.js";
export type { Mutations } from "./mutations.js";
export {
  type BulkWriteOptions,
  createQuery,
  Query,
  type QueryCallOptions,
  type QueryRunner,
  type SortDirection,
} from "./query-builder.js";
export { quoteIdentifier, serializeField, serializeValue } from "./serializer.js";
export {
  createFetchTransport,
  type Transport,
  type TransportRequest,
  type TransportResponse,
} from "./transport.js";
