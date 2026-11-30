/**
 * Thrown when a value or identifier cannot be turned into safe SQL.
 *
 * Kept in its own module with a stable `code` so the error hierarchy can later extend it
 * (or re-parent it) without changing how callers match on it.
 */
export class ValidationError extends Error {
  readonly code = "VALIDATION_ERROR";

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ValidationError";
  }
}
