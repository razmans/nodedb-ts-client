export const PACKAGE_NAME = "@razman/nodedb-ts-client";
export {
  type Client,
  type ClientOptions,
  type Credential,
  createClient,
  type ReadConsistency,
  type SqlOptions,
} from "./client.js";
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
export { quoteIdentifier, serializeValue } from "./serializer.js";
export {
  createFetchTransport,
  type Transport,
  type TransportRequest,
  type TransportResponse,
} from "./transport.js";
