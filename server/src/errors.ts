/** An error the API returns to its caller as `{ error: code, message }` with this HTTP status. */
export class ApiError extends Error {
  /** `extra` fields are added to the response body. Never put raw error text in them. */
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}
