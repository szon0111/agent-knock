import { expect, test } from "bun:test";
import * as sdk from "../src/index";

test("the package entry exports the knock flow, the checks and both clients", () => {
  for (const name of ["runKnock", "checkStart", "HttpKnockClient", "McpKnockClient", "OnChainReader", "SenderCheckError", "SenderStopped", "KnockApiError",
    "DEFAULT_CAP_PCT", "DEFAULT_MAX_AUTH_PAST_QUOTE_S", "DEFAULT_MAX_AUTH_LIFETIME_S"]) {
    expect(sdk).toHaveProperty(name);
  }
});
