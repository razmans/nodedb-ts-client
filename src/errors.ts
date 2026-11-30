/** The rate-limit headers a Server sends. Values stay strings: an unlimited Server reports 18446744073709551615, beyond Number precision. */
export interface RateLimitInfo {
  limit?: string;
  remaining?: string;
  reset?: string;
}

export interface NodeDbErrorInit {
  /** HTTP status, when a response was received. */
  status?: number;
  /** The Server's own message, verbatim apart from Credential redaction. */
  serverMessage?: string;
  /** The Server's error code such as `NDB-5001`, when it sent one. */
  code?: string;
  /** The Raw SQL that failed. Only populated when the client was created with `debug: true`. */
  sql?: string;
  cause?: unknown;
}

/** Base class of every error this library throws on purpose. Never carries request headers. */
export class NodeDbError extends Error {
  readonly status: number | undefined;
  readonly serverMessage: string | undefined;
  readonly code: string | undefined;
  readonly sql: string | undefined;

  constructor(message: string, init: NodeDbErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = new.target.name;
    this.status = init.status;
    this.serverMessage = init.serverMessage;
    this.code = init.code;
    this.sql = init.sql;
  }
}

/** HTTP 401 or 403: the Credential is missing, invalid, or lacks a grant. */
export class AuthenticationError extends NodeDbError {}

/** HTTP 429. Never retried automatically; the caller decides. */
export class RateLimitError extends NodeDbError {
  readonly rateLimit: RateLimitInfo;
  /** Parsed `Retry-After` in seconds, when the Server sent a numeric one. */
  readonly retryAfterSeconds: number | undefined;

  constructor(
    message: string,
    init: NodeDbErrorInit & { rateLimit: RateLimitInfo; retryAfterSeconds?: number },
  ) {
    super(message, init);
    this.rateLimit = init.rateLimit;
    this.retryAfterSeconds = init.retryAfterSeconds;
  }
}

export type ConnectionFailure = "network" | "timeout" | "aborted";

/** No response was received: network failure, `timeoutMs` elapsed, or the caller aborted. */
export class ConnectionError extends NodeDbError {
  readonly reason: ConnectionFailure;

  constructor(message: string, init: NodeDbErrorInit & { reason: ConnectionFailure }) {
    super(message, init);
    this.reason = init.reason;
  }
}

/** The Server answered with any other error status (400, 404, 409, 422, 5xx, ...). */
export class QueryError extends NodeDbError {}

/** The caller's input or configuration is invalid; raised before any request is sent. */
export class ValidationError extends NodeDbError {
  constructor(message: string, init: NodeDbErrorInit = {}) {
    super(message, { code: "VALIDATION_ERROR", ...init });
  }
}

/** The response is not what the v1 protocol promises: redirect, wrong Content-Type, malformed body. */
export class ProtocolError extends NodeDbError {}
