/**
 * Every request and response shape the web app uses. Shapes for endpoints that
 * already exist were read from the server on 2026-11-30 (server/src/runtime.ts
 * apiConfig, server/src/knocks/service.ts terms and get). Shapes marked
 * "Plan 3" are what Plan 3 (server) must produce; if Plan 3 differs, fix it here
 * and nowhere else.
 */
export type Hex = `0x${string}`;
export type Address = `0x${string}`;

export type HspMode = "standin" | "live";

export interface ApiConfig {
  termsChainId: number | null;
  termsContract: Address | null;
  paymentChainId: number | null;
  paymentContract: Address | null;
  token: Address | null;
  decimals: number | null;
  /** The payment protocol (server field; the web app does not use it). */
  protocol?: string | null;
  hspMode: HspMode | null;
  ready: boolean;
  notReadyReason: string | null;
  /** Plan 3: a public RPC URL for each chain (never the server's private RPC). Optional until then. */
  termsRpcUrl: string | null;
  paymentRpcUrl: string | null;
}

/** GET /i/:owner/terms (exists). Integers are decimal strings. */
export interface TermsResponse {
  owner: Address;
  amountUsd: string;
  replyWindow: string;
  active: boolean;
  termsChainId: number;
  termsContract: Address;
  paymentChainId: number;
  paymentContract: Address;
  token: Address;
  decimals: number;
  hspMode: HspMode;
}

export type KnockState =
  | "created" | "quoted" | "finalized" | "submitted" | "held"
  | "replied" | "junked" | "expired" | "failed" | "refunded_short";

/** GET /knocks/:id (exists). The private fields appear only with the knock token. */
export interface KnockView {
  knockId: Hex;
  state: KnockState;
  owner: Address;
  depositAddress: Address;
  replyBy: string | null;
  hspStatus: string | null;
  hspMode: HspMode;
  statusReason?: string | null;
  attributionVerified?: boolean | null;
  paymentTx?: Hex | null;
  tokenTotalRaw?: string | null;
  quoteExpiresAt?: string | null;
  replyText?: string | null;
  repliedBy?: string | null;
}

/** Plan 3: GET /auth/nonce */
export interface NonceResponse {
  nonce: string;
}

/** Plan 3: POST /auth/verify, body { message, signature } */
export interface VerifyResponse {
  address: Address;
}

export type Suggestion = "reply" | "junk" | "ask owner";

/** Plan 3: one knock in GET /inbox. Only held, replied, junked and expired knocks appear. */
export interface InboxKnock {
  knockId: Hex;
  state: "held" | "replied" | "junked" | "expired";
  payer: Address;
  message: string;
  /** Received token amount, raw units, decimal string. */
  amount: string;
  /** The inbox's minimum when the knock started, raw units. A larger amount is the sender's stake. */
  floorAmount?: string;
  /** Unix seconds, decimal string. */
  replyBy: string;
  summary: string | null;
  suggestion: Suggestion | null;
  draft: string | null;
  replyText: string | null;
  repliedBy: string | null;
  createdAt: string;
  /** After a reply: the thread with the sender. null for knocks without a reply. */
  thread?: KnockThread | null;
}

export interface KnockThread {
  open: boolean;
  closesAt: string | null;
  canSend: boolean;
  messages: { author: "sender" | "owner"; text: string; at: string }[];
}

/** Plan 3: GET /inbox for the signed-in owner. 401 when there is no session. */
export interface InboxResponse {
  owner: Address;
  note: string;
  /** B3: null when the server has no DELEGATE_MASTER_SECRET. */
  delegateAddress: Address | null;
  delegateOn: boolean;
  knocks: InboxKnock[];
}

/** Plan 3: POST /owners/terms */
export interface TermsBody {
  amountUsd: string;
  replyWindow: string;
  active: boolean;
  deadline: string;
  signature: Hex;
}

/** Plan 3: POST /owners/delegate */
export interface DelegateBody {
  on: boolean;
  deadline: string;
  signature: Hex;
}

/** Plan 3: POST /knocks/:id/reply */
export interface ReplyBody {
  text: string;
  signature: Hex;
}

/** Plan 3: POST /knocks/:id/junk */
export interface JunkBody {
  signature: Hex;
}

/** Plan 3: every relayed action answers with the transaction hash. */
export interface RelayResponse {
  txHash: Hex;
}

/** GET /api/receipts/:id: the knock receipt. The fields after `hsp` and `chain` appear only with the knock token. */
export interface ReceiptHspStep {
  tool: string;
  at: string;
  ok: boolean;
  status: string | null;
}

export interface ReceiptChainEvent {
  event: string;
  txHash: Hex;
  blockNumber: string;
}

export interface Receipt {
  knockId: Hex;
  state: KnockState;
  final: boolean;
  hspMode: HspMode;
  owner: Address;
  payer: Address;
  depositAddress: Address;
  token: Address;
  decimals: number | null;
  symbol: string | null;
  amount: string;
  tokenTotalRaw: string | null;
  createdAt: string;
  deliveredAt: string | null;
  replyBy: string | null;
  hspStatus: string | null;
  paymentTx: Hex | null;
  attributionVerified: boolean | null;
  paymentChainId: number | null;
  paymentContract: Address | null;
  termsChainId: number | null;
  termsTx: Hex | null;
  hsp: ReceiptHspStep[];
  /** null when the payment chain could not be read: links are left out, never guessed. */
  chain: ReceiptChainEvent[] | null;
  statusReason?: string | null;
  replyText?: string | null;
  repliedBy?: string | null;
}

/** GET /api/stats: knocks settled through HSP (opened on-chain). Never the message or the payer. */
export interface Stats {
  hspMode: HspMode;
  paymentChainId: number | null;
  decimals: number | null;
  symbol: string | null;
  settled: number;
  refunded: number;
  forfeited: number;
  held: number;
  latest: {
    knockId: Hex;
    state: KnockState;
    amount: string;
    attributionVerified: boolean | null;
    deliveredAt: string | null;
    settleSeconds: number | null;
  }[];
}

/** GET /api/health. Names no address, key or error text. */
export interface Health {
  ok: boolean;
  ready: boolean;
  commit: string | null;
  hsp?: { mode: HspMode; lastSuccessAt: string | null };
}
