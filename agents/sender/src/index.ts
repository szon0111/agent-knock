/**
 * @agent-knock/sender: knock on an Agent Knock inbox from your own agent.
 *
 * runKnock starts a knock, checks every field against the contract you pinned (through your own RPC),
 * asks your user before signing and before submitting, and returns the outcome. checkStart is the
 * same set of pre-signature checks on its own. See README.md in this folder for an example.
 */
export { runKnock, SenderStopped, type Prompt, type RunOptions } from "./run";
export {
  checkStart, SenderCheckError, DEFAULT_CAP_PCT, DEFAULT_MAX_AUTH_LIFETIME_S, DEFAULT_MAX_AUTH_PAST_QUOTE_S, type Pinned,
} from "./checks";
export { HttpKnockClient, KnockApiError, type KnockClient, type KnockStatus, type KnockThread, type StartKnockResponse } from "./client";
export { McpKnockClient } from "./mcpClient";
export { OnChainReader, type ChainReader } from "./chain";
