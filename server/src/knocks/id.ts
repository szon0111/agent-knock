import { ApiError } from "../errors";

const KNOCK_ID = /^0x[0-9a-fA-F]{64}$/;

/** A knock ID is 0x plus 64 hex characters. Returns it lowercased, as stored. */
export function assertKnockId(id: string): string {
  if (!KNOCK_ID.test(id)) throw new ApiError(400, "invalid_knock_id", "a knock ID is 0x followed by 64 hex characters");
  return id.toLowerCase();
}
