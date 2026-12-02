import type { Hex } from "viem";
import { knockBondDomain, knockBondTypes } from "@agent-knock/shared";
import type { Harness } from "./harness";

/** The owner's junk signature for a knock, as the inbox web app makes it. */
export async function signJunkForTest(h: Harness, knockId: Hex) {
  const signature = await h.owner.signTypedData({
    domain: knockBondDomain(h.anvil.chainId, h.fx.bond), types: knockBondTypes, primaryType: "Junk", message: { knockId },
  });
  return { signature };
}
