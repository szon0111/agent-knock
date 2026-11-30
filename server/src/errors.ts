/** An error the API returns to its caller as `{ error: code, message }` with this HTTP status. */
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}
