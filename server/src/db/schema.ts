import { boolean, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

export const KNOCK_STATES = [
  "created", "quoted", "finalized", "submitted", "held", "replied", "junked", "expired", "failed", "refunded_short",
] as const;
export type KnockState = (typeof KNOCK_STATES)[number];
/** States an owner may see: the deposit was opened on-chain. */
export const DELIVERED_STATES: KnockState[] = ["held", "replied", "junked", "expired"];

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
  replyCandidates: jsonb("reply_candidates").notNull().default([]),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const hspEvents = pgTable("hsp_events", {
  id: serial("id").primaryKey(),
  knockId: text("knock_id"),
  tool: text("tool").notNull(),
  request: jsonb("request"),
  response: jsonb("response"),
  error: text("error"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type Knock = typeof knocks.$inferSelect;
export type NewKnock = typeof knocks.$inferInsert;
