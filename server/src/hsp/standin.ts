/**
 * HSP STAND-IN. Not HSP. A local MCP server with HSP's eight tool names, for
 * tests and HSP_MODE=standin. It "pays" by minting the mock token to pay_to.
 * Its wire format mirrors fields.ts and changes with it.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import {
  createPublicClient, createWalletClient, defineChain, erc20Abi, getAddress, http, keccak256, toHex, verifyTypedData,
  type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { PERMIT2_ADDRESS, hydrateTypedData, type TypedDataJson } from "@agent-knock/shared";
import { cartUsdCents } from "./fields";
import type { HspStatus } from "./types";

export interface StandinOptions {
  rpcUrl: string;
  chainId: number;
  token: Address;
  minterKey: Hex;
  tokenName?: string;
  quoteTtlMs?: number;
  /** Added to the face amount in each quote. Negative simulates a short quote. */
  feeRaw?: bigint;
  /** The payment protocol it reports and quotes (default eip3009). */
  protocol?: "eip3009" | "permit2";
  /** Permit2 spender in its quotes (default a fixed stand-in address). */
  permit2Spender?: Address;
}

const MINT_ABI = [
  {
    type: "function", name: "mint", stateMutability: "nonpayable",
    inputs: [{ name: "to", type: "address" }, { name: "v", type: "uint256" }], outputs: [],
  },
] as const;

const STANDIN_PERMIT2_SPENDER = "0x4020615294c913F045dc10f0a5cdEbd86c280001";

class StandinError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

interface StandinOrder {
  flowId: string;
  paymentRequestId: string;
  merchantName: string;
  payTo: Address;
  amountUsdCents: bigint;
  payer?: Address;
  quoteSeq: number;
  quoteExpiresAt: number;
  cartHash?: Hex;
  tokenTotalRaw?: bigint;
  eip712?: TypedDataJson;
  submitted: boolean;
  status: string;
  forced: boolean;
  statusReason?: string;
  deliverRaw?: bigint;
  txSignature?: Hex;
}

export class Standin {
  readonly calls: { tool: string; args: Record<string, unknown> }[] = [];
  private orders = new Map<string, StandinOrder>();
  private seq = 0;
  private nextError = new Map<string, { code: number; message: string }>();
  private decimals?: number;
  private pub;
  private wallet;

  constructor(private o: StandinOptions) {
    const chain = defineChain({
      id: o.chainId, name: "standin", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [o.rpcUrl] } },
    });
    this.pub = createPublicClient({ chain, transport: http(o.rpcUrl) });
    this.wallet = createWalletClient({ chain, account: privateKeyToAccount(o.minterKey), transport: http(o.rpcUrl) });
  }

  // ---------- test controls ----------
  expireQuote(flowId: string) { this.order(flowId).quoteExpiresAt = 0; }
  setStatus(flowId: string, status: HspStatus, reason?: string) {
    const o = this.order(flowId);
    o.status = status;
    o.forced = true;
    o.statusReason = reason;
  }
  /** How much the next submit actually delivers to pay_to (default: the quoted total). */
  deliverAmount(flowId: string, raw: bigint) { this.order(flowId).deliverRaw = raw; }
  /** The next call to `tool` fails with this code. */
  failNext(tool: string, code: number, message = "stand-in forced error") { this.nextError.set(tool, { code, message }); }
  flowIds(): string[] { return [...this.orders.keys()]; }

  // ---------- transport ----------
  async handle(req: Request): Promise<Response> {
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await this.buildServer().connect(transport);
    return transport.handleRequest(req);
  }

  private order(flowId: string): StandinOrder {
    const o = this.orders.get(flowId);
    if (!o) throw new StandinError(40404, `unknown flow ${flowId}`);
    return o;
  }

  private async tokenDecimals(): Promise<number> {
    this.decimals ??= await this.pub.readContract({ address: this.o.token, abi: erc20Abi, functionName: "decimals" });
    return this.decimals;
  }

  private register(server: McpServer, name: string, schema: Record<string, z.ZodType>, fn: (a: any) => Promise<unknown>) {
    server.registerTool(name, { description: `HSP stand-in: ${name}`, inputSchema: schema }, async (args: any) => {
      this.calls.push({ tool: name, args });
      try {
        const forced = this.nextError.get(name);
        if (forced) {
          this.nextError.delete(name);
          throw new StandinError(forced.code, forced.message);
        }
        const out = await fn(args);
        return { content: [{ type: "text" as const, text: JSON.stringify(out) }] };
      } catch (e) {
        const code = e instanceof StandinError ? e.code : 50000;
        return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ code, message: (e as Error).message }) }] };
      }
    });
  }

  private buildServer(): McpServer {
    const s = new McpServer({ name: "hsp-standin", version: "0.1.0" });

    this.register(s, "get_chain_config", {}, async () => ({
      networks: [{ chain_id: this.o.chainId, name: "standin-anvil", display_name: "HSP stand-in", is_testnet: true }],
      tokens: [{
        address: this.o.token, chain_id: this.o.chainId, decimals: await this.tokenDecimals(),
        payment_protocol: this.o.protocol ?? "eip3009", symbol: "USDC", name: this.o.tokenName ?? "USD Coin", version: "2",
        permit2_spender: this.o.permit2Spender ?? STANDIN_PERMIT2_SPENDER,
      }],
    }));

    this.register(s, "create_order", { merchant_name: z.string(), pay_to: z.string(), cart_mandate: z.any() }, async (a) => {
      const flowId = `flow-${++this.seq}`;
      this.orders.set(flowId, {
        flowId, paymentRequestId: `pr-${this.seq}`, merchantName: a.merchant_name, payTo: getAddress(a.pay_to),
        amountUsdCents: cartUsdCents(a.cart_mandate), quoteSeq: 0, quoteExpiresAt: 0, submitted: false,
        status: "created", forced: false,
      });
      return { flow_id: flowId, payment_request_id: `pr-${this.seq}` };
    });

    this.register(s, "prepare_payment", { flow_id: z.string(), payer: z.string(), protocol: z.string() }, async (a) => {
      const o = this.order(a.flow_id);
      const decimals = await this.tokenDecimals();
      o.payer = getAddress(a.payer);
      o.quoteSeq += 1;
      o.quoteExpiresAt = Date.now() + (this.o.quoteTtlMs ?? 300_000);
      o.tokenTotalRaw = o.amountUsdCents * 10n ** BigInt(decimals - 2) + (this.o.feeRaw ?? 0n);
      o.cartHash = keccak256(toHex(`${o.flowId}:${o.quoteSeq}`));
      o.eip712 = {
        domain: { name: this.o.tokenName ?? "USD Coin", version: "2", chainId: this.o.chainId, verifyingContract: this.o.token },
        types: {
          EIP712Domain: [
            { name: "name", type: "string" }, { name: "version", type: "string" },
            { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" },
          ],
          TransferWithAuthorization: [
            { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
            { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
          ],
        },
        primaryType: "TransferWithAuthorization",
        message: {
          from: o.payer, to: o.payTo, value: o.tokenTotalRaw.toString(), validAfter: "0",
          validBefore: String(Math.floor(o.quoteExpiresAt / 1000)), nonce: o.cartHash,
        },
      };
      if (this.o.protocol === "permit2") {
        o.eip712 = {
          domain: { name: "Permit2", chainId: this.o.chainId, verifyingContract: PERMIT2_ADDRESS },
          types: {
            EIP712Domain: [
              { name: "name", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" },
            ],
            PermitWitnessTransferFrom: [
              { name: "permitted", type: "TokenPermissions" }, { name: "spender", type: "address" },
              { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }, { name: "witness", type: "Witness" },
            ],
            TokenPermissions: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }],
            Witness: [{ name: "to", type: "address" }, { name: "validAfter", type: "uint256" }],
          },
          primaryType: "PermitWitnessTransferFrom",
          message: {
            permitted: { token: this.o.token, amount: o.tokenTotalRaw.toString() },
            spender: this.o.permit2Spender ?? STANDIN_PERMIT2_SPENDER,
            nonce: BigInt(o.cartHash).toString(),
            deadline: String(Math.floor(o.quoteExpiresAt / 1000)),
            witness: { to: o.payTo, validAfter: "0" },
          },
        };
      }
      return {
        eip712: o.eip712,
        token_total_raw: o.tokenTotalRaw.toString(),
        quote_expires_at: new Date(o.quoteExpiresAt).toISOString(),
        cart_hash: o.cartHash,
        payment_payload: { flow_id: o.flowId, quote: o.quoteSeq },
        payment_mandate_contents: { flow_id: o.flowId, pay_to: o.payTo, payer: o.payer, amount_raw: o.tokenTotalRaw.toString() },
      };
    });

    this.register(
      s, "finalize_payment",
      { signature: z.string(), cart_hash: z.string(), payment_payload: z.any(), payment_mandate_contents: z.any() },
      async (a) => {
        const o = [...this.orders.values()].find((x) => x.cartHash === a.cart_hash);
        if (!o || !o.eip712 || !o.payer) throw new StandinError(40400, "unknown cart_hash");
        if (Date.now() > o.quoteExpiresAt) throw new StandinError(30043, "quote expired");
        const t = hydrateTypedData(o.eip712);
        const ok = await verifyTypedData({ ...(t as any), address: o.payer, signature: a.signature as Hex });
        if (!ok) throw new StandinError(40001, "signature does not match the quote");
        return {
          payment_mandate_json: JSON.stringify({ flow_id: o.flowId, cart_hash: o.cartHash, signature: a.signature }),
          summary: { pay_to: o.payTo, payer: o.payer, amount_raw: o.tokenTotalRaw!.toString() },
        };
      },
    );

    this.register(s, "submit_payment", { payment_mandate_json: z.string() }, async (a) => {
      const m = JSON.parse(a.payment_mandate_json) as { flow_id: string; cart_hash: string };
      const o = this.order(m.flow_id);
      if (m.cart_hash !== o.cartHash) throw new StandinError(30043, "mandate is for an old quote");
      if (!o.submitted) {
        if (Date.now() > o.quoteExpiresAt) throw new StandinError(30043, "quote expired");
        o.submitted = true;
        if (!o.forced) o.status = "payment-submitted";
        const raw = o.deliverRaw ?? o.tokenTotalRaw!;
        if (raw > 0n) {
          const hash = await this.wallet.writeContract({ address: this.o.token, abi: MINT_ABI, functionName: "mint", args: [o.payTo, raw] });
          await this.pub.waitForTransactionReceipt({ hash });
          o.txSignature = hash;
        }
      }
      return { data: { status: o.status } };
    });

    this.register(s, "query_payment", { flow_id: z.string(), expected_merchant_name: z.string() }, async (a) => {
      const o = this.order(a.flow_id);
      if (!o.forced && o.submitted) o.status = "payment-safe";
      return {
        merchant_name: o.merchantName,
        expected_merchant_name: a.expected_merchant_name,
        payment_request_id: o.paymentRequestId,
        flow_id: o.flowId,
        status: o.status,
        attribution_verified: a.expected_merchant_name === o.merchantName,
        payment: { status: o.status, tx_signature: o.txSignature ?? "", status_reason: o.statusReason ?? "" },
      };
    });

    this.register(s, "get_order", { flow_id: z.string() }, async (a) => {
      const o = this.order(a.flow_id);
      return { flow_id: o.flowId, status: o.status, pay_to: o.payTo, merchant_name: o.merchantName };
    });

    this.register(
      s, "estimate_fee", { payment_request_id: z.string(), payment_payload: z.string(), merchant_name: z.string() },
      async () => ({ token_total_raw: "0", gas_fee: "0" }),
    );

    return s;
  }
}
