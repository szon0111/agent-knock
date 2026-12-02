import { boolean, index, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

export const KNOCK_STATES = [
  "created", "quoted", "finalized", "submitted", "held", "replied", "junked", "expired", "failed", "refunded_short",
] as const;
export type KnockState = (typeof KNOCK_STATES)[number];
/** States an owner may see: the deposit was opened on-chain. */
export const DELIVERED_STATES: KnockState[] = ["held", "replied", "junked", "expired"];

/** A reply that was relayed or is about to be. The stored reply text is the one whose hash is on-chain. */
export interface ReplyCandidate {
  text: string;
  hash: string;
  source: "owner" | "agent";
}

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const inboxes = pgTable("inboxes", {
  owner: text("owner").primaryKey(),
  note: text("note").notNull().default(""),
  delegateAddress: text("delegate_address"),
  delegateOn: boolean("delegate_on").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const knocks = pgTable("knocks", {
  id: text("id").primaryKey(),
  owner: text("owner").notNull(),
  payer: text("payer").notNull(),
  token: text("token").notNull(),
  message: text("message").notNull(),
  messageHash: text("message_hash").notNull(),
  /** Face amount (raw units) until open; the received amount after. */
  amount: text("amount").notNull(),
  /** The inbox's minimum (terms amountUsd, US cents) when the knock started. A stake may exceed it. */
  floorUsd: text("floor_usd"),
  replyWindow: text("reply_window").notNull(),
  nonce: text("nonce").notNull(),
  depositAddress: text("deposit_address").notNull(),
  state: text("state").$type<KnockState>().notNull(),
  ip: text("ip").notNull(),
  knockTokenHash: text("knock_token_hash").notNull(),
  flowId: text("flow_id"),
  paymentRequestId: text("payment_request_id"),
  hspStatus: text("hsp_status"),
  statusReason: text("status_reason"),
  paymentTx: text("payment_tx"),
  attributionVerified: boolean("attribution_verified"),
  quoteExpiresAt: ts("quote_expires_at"),
  cartExpiry: ts("cart_expiry").notNull(),
  eip712: jsonb("eip712"),
  tokenTotalRaw: text("token_total_raw"),
  /** Exact JSON string of the prepared values: text, not jsonb, so key order is kept (A5). */
  prepared: text("prepared"),
  paymentMandateJson: text("payment_mandate_json"),
  /** Unix seconds from the Opened event, as a decimal string. */
  replyBy: text("reply_by"),
  deliveredAt: ts("delivered_at"),
  replyText: text("reply_text"),
  replyHash: text("reply_hash"),
  repliedBy: text("replied_by"),
  agentSummary: text("agent_summary"),
  agentSuggestion: text("agent_suggestion"),
  agentDraft: text("agent_draft"),
  replyCandidates: jsonb("reply_candidates").$type<ReplyCandidate[]>().notNull().default([]),
  /** When the knock was replied (the thread opens then), and when the owner closed the thread. */
  repliedAt: ts("replied_at"),
  threadClosedAt: ts("thread_closed_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  index("knocks_owner_idx").on(t.owner),
  index("knocks_state_idx").on(t.state),
  index("knocks_ip_created_idx").on(t.ip, t.createdAt),
  index("knocks_payer_idx").on(t.payer),
]);

export const hspEvents = pgTable("hsp_events", {
  id: serial("id").primaryKey(),
  knockId: text("knock_id"),
  tool: text("tool").notNull(),
  request: jsonb("request"),
  response: jsonb("response"),
  error: text("error"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** Follow-up messages after a reply. Off-chain; visible only to the sender (knock token) and the owner (session). */
export const threadMessages = pgTable("thread_messages", {
  id: serial("id").primaryKey(),
  knockId: text("knock_id").notNull(),
  author: text("author").$type<"sender" | "owner">().notNull(),
  text: text("text").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("thread_messages_knock_idx").on(t.knockId, t.id)]);

/** One row per SIWE nonce. Single-use, valid for 10 minutes. */
export const authNonces = pgTable("auth_nonces", {
  nonce: text("nonce").primaryKey(),
  /** Fly-Client-IP of the request, for AUTH_NONCE_IP_PER_HOUR. */
  ip: text("ip"),
  createdAt: ts("created_at").notNull().defaultNow(),
  usedAt: ts("used_at"),
}, (t) => [index("auth_nonces_ip_created_idx").on(t.ip, t.createdAt)]);

/** An owner's session. The cookie carries the signed session ID; logout revokes the row. */
export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(),
  owner: text("owner").notNull(),
  expiresAt: ts("expires_at").notNull(),
  revokedAt: ts("revoked_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** Terms and delegate relays, for RELAY_PER_OWNER_PER_DAY. */
export const relays = pgTable("relays", {
  id: serial("id").primaryKey(),
  owner: text("owner").notNull(),
  kind: text("kind").$type<"terms" | "delegate">().notNull(),
  /** NULL while the relay is reserved and not yet sent; a reservation counts toward the caps. */
  txHash: text("tx_hash"),
  /**
   * pending (reserved), sent, failed (broadcast, has a hash) or unknown (an error
   * after simulation passed, so gas may have been spent). Every row counts toward the caps.
   */
  status: text("status").$type<"pending" | "sent" | "failed" | "unknown">().notNull().default("pending"),
  /** Fly-Client-IP of the request, for RELAY_IP_PER_HOUR. */
  ip: text("ip"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  index("relays_owner_created_idx").on(t.owner, t.createdAt),
  index("relays_ip_created_idx").on(t.ip, t.createdAt),
  index("relays_created_idx").on(t.createdAt),
]);

export type Knock = typeof knocks.$inferSelect;
export type NewKnock = typeof knocks.$inferInsert;
