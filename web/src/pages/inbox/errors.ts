import { ApiError } from "../../api/client";
import { FlowError } from "../../sign/flow";

/** A short message for the owner. Server and flow errors keep their own text; anything else keeps its message. */
export function messageOf(e: unknown): string {
  if (e instanceof ApiError || e instanceof FlowError) return e.message;
  if (e instanceof Error && e.message) return e.message;
  return "Something went wrong. Try again.";
}
