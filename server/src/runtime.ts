import { AnthropicAgentModel, type AgentModel } from "./agent/model";
import { runAgent } from "./agent/run";
import { createPublicClient, http, type Address } from "viem";
import { makeQueue, PaymentChain, TermsChain, type TxQueue } from "./chain";
import { ConfigError, type Config, type HspMode } from "./config";
import { createDb, type Db } from "./db";
import { ApiError } from "./errors";
import { McpHspClient } from "./hsp/client";
import { Jobs } from "./jobs";
import { Standin } from "./hsp/standin";
import { hasDurableDb } from "./startup";
import type { ChainConfig, HspClient } from "./hsp/types";
import { redact } from "./redact";

/** The only reasons a client ever sees for "not ready". Details stay in the server log. */
export type NotReadyReason =
  | "starting" | "hsp_unreachable" | "token_decimals_unsupported" | "chain_settings_missing"
  | "payment_rpc_unreachable" | "payment_chain_mismatch" | "no_durable_database";

export interface ApiConfig {
  termsChainId: number | null;
  termsContract: Address | null;
  /** Public RPC URLs for the browser (Plan 3W). Never the server's private RPC URLs. */
  termsRpcUrl: string | null;
  paymentRpcUrl: string | null;
  paymentChainId: number | null;
  paymentContract: Address | null;
  token: Address | null;
  decimals: number | null;
  /** The payment protocol from get_chain_config (eip3009 or permit2); knock.md tells senders to read it here. */
  protocol: string | null;
  hspMode: HspMode;
  ready: boolean;
  notReadyReason: NotReadyReason | null;
}

/** Schedules the readiness loop's next try (injectable for tests). */
export interface LoopTimer {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export class Runtime {
  chainConfig: ChainConfig | null = null;
  payment: PaymentChain | null = null;
  terms: TermsChain | null = null;
  notReadyReason: NotReadyReason | null = "starting";
  private loop: unknown = null;
  private loopStopped = false;
  private loopTimer: LoopTimer = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };
  private termsQueue: TxQueue | null = null;
  readonly jobs: Jobs;

  private constructor(
    readonly config: Config, readonly db: Db, readonly hsp: HspClient, readonly standin: Standin | null,
    readonly agentModel: AgentModel | null,
  ) {
    this.jobs = new Jobs(this);
  }

  /**
   * Builds the runtime. In standin mode with no HSP_URL, the stand-in is
   * mounted on this server and `selfUrl` must point at it.
   */
  static async create(config: Config, opts: { db?: Db; hsp?: HspClient; selfUrl?: string; agentModel?: AgentModel } = {}): Promise<Runtime> {
    const db = opts.db ?? (await createDb({ databaseUrl: config.databaseUrl ?? undefined, dataDir: config.pgliteDir ?? undefined }));
    let standin: Standin | null = null;
    if (config.hspMode === "standin" && !config.hspUrl && config.standin && config.payment) {
      const chainId = await createPublicClient({ transport: http(config.payment.rpcUrl) }).getChainId();
      standin = new Standin({ rpcUrl: config.payment.rpcUrl, chainId, token: config.standin.token, minterKey: config.standin.minterKey });
    }
    const hspUrl = config.hspUrl ?? (standin ? opts.selfUrl : null);
    if (!opts.hsp && !hspUrl) throw new ConfigError("HSP_URL is required (or STANDIN_TOKEN and STANDIN_MINTER_KEY in standin mode)");
    const hsp = opts.hsp ?? new McpHspClient(hspUrl!, config.merchantName, db, {
      pick: { chainId: config.hspChainId, symbol: config.hspTokenSymbol },
    });
    const agentModel = opts.agentModel ?? (config.agentEnabled ? new AnthropicAgentModel(config.agentModel) : null);
    return new Runtime(config, db, hsp, standin, agentModel);
  }

  /**
   * Sets a fixed, public reason code. `detail` (which may hold RPC URLs or
   * HSP gateway text) goes to the server log only, never to a client.
   */
  private notReady(reason: NotReadyReason, detail?: string): false {
    if (detail) console.error(`[runtime] not ready (${reason}): ${redact(detail)}`);
    this.notReadyReason = reason;
    return false;
  }

  /** One attempt to read HSP's chain config and wire up both chains. Never throws. */
  async loadChainConfigOnce(): Promise<boolean> {
    // A8: a live knock holds real payments, so it needs a database that survives a restart.
    if (this.config.hspMode === "live" && !hasDurableDb(this.config)) {
      return this.notReady("no_durable_database", "live mode needs DATABASE_URL");
    }
    let cc: ChainConfig;
    try {
      cc = await this.hsp.getChainConfig();
    } catch (e) {
      return this.notReady("hsp_unreachable", `get_chain_config failed: ${(e as Error).message}`);
    }
    if (!Number.isInteger(cc.decimals) || cc.decimals < 2) {
      return this.notReady("token_decimals_unsupported", `HSP token decimals ${cc.decimals} < 2`);
    }
    const { payment, terms, relayerKey } = this.config;
    if (!payment || !terms || !relayerKey) {
      return this.notReady(
        "chain_settings_missing",
        "PAYMENT_RPC_URL, PAYMENT_CONTRACT, TERMS_CHAIN_ID, TERMS_RPC_URL, TERMS_CONTRACT and RELAYER_PRIVATE_KEY are required",
      );
    }
    let pc: PaymentChain;
    let rpcChainId: number;
    try {
      pc = new PaymentChain(
        cc.chainId, payment.rpcUrl, payment.contract, cc.token, cc.decimals, relayerKey, this.config.paymentFromBlock,
      );
      this.termsQueue = terms.chainId === cc.chainId ? pc.queue : makeQueue(terms.chainId, terms.rpcUrl, relayerKey);
      rpcChainId = await pc.pub.getChainId();
    } catch (e) {
      return this.notReady("payment_rpc_unreachable", (e as Error).message);
    }
    if (rpcChainId !== cc.chainId) {
      return this.notReady("payment_chain_mismatch", `PAYMENT_RPC_URL is chain ${rpcChainId}, but HSP pays on chain ${cc.chainId}`);
    }
    this.chainConfig = cc;
    this.payment = pc;
    this.terms = new TermsChain(terms.chainId, terms.rpcUrl, terms.contract, this.termsQueue);
    this.notReadyReason = null;
    return true;
  }

  /**
   * Tries get_chain_config now, then until ready: every CONFIG_RETRY_MS (default 5 minutes, D4) while
   * HSP is unreachable, and every 10 seconds for any other reason.
   * The probe script covers the manual "is HSP open yet" check, so the loop need not hurry.
   */
  startConfigLoop(o: { retryMs?: number; fastRetryMs?: number; timer?: LoopTimer } = {}): void {
    const retryMs = o.retryMs ?? this.config.configRetryMs;
    // The back-off is for a blocked HSP only; any other reason (an RPC hiccup at boot) retries soon.
    const fastRetryMs = o.fastRetryMs ?? 10_000;
    if (o.timer) this.loopTimer = o.timer;
    const timer = this.loopTimer;
    this.loopStopped = false;
    const tick = async () => {
      this.loop = null;
      if (this.isReady() || this.loopStopped) return;
      if (await this.loadChainConfigOnce()) return;
      const ms = this.notReadyReason === "hsp_unreachable" ? retryMs : fastRetryMs;
      if (!this.loopStopped) this.loop = timer.set(() => void tick(), ms);
    };
    void tick();
  }

  /** The poller calls the receiving agent after each delivery. */
  wireHooks(): void {
    this.jobs.setHooks({ onDelivered: async (id) => void (await runAgent(this, id)) });
  }

  startJobs(): void {
    this.wireHooks();
    this.jobs.start();
  }

  isReady(): boolean {
    return this.notReadyReason === null;
  }

  readyParts(): { cc: ChainConfig; payment: PaymentChain; terms: TermsChain } {
    if (!this.isReady() || !this.chainConfig || !this.payment || !this.terms) {
      throw new ApiError(503, "not_ready", this.notReadyReason ?? "not ready");
    }
    return { cc: this.chainConfig, payment: this.payment, terms: this.terms };
  }

  apiConfig(): ApiConfig {
    return {
      termsChainId: this.config.terms?.chainId ?? null,
      termsContract: this.config.terms?.contract ?? null,
      termsRpcUrl: this.config.publicTermsRpcUrl,
      paymentRpcUrl: this.config.publicPaymentRpcUrl,
      paymentChainId: this.chainConfig?.chainId ?? null,
      paymentContract: this.config.payment?.contract ?? null,
      token: this.chainConfig?.token ?? null,
      decimals: this.chainConfig?.decimals ?? null,
      protocol: this.chainConfig?.protocol ?? null,
      hspMode: this.config.hspMode,
      ready: this.isReady(),
      notReadyReason: this.notReadyReason,
    };
  }

  stop(): void {
    this.jobs.stop();
    this.loopStopped = true;
    if (this.loop !== null) this.loopTimer.clear(this.loop);
    this.loop = null;
  }
}
