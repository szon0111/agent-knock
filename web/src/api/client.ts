import type {
  ApiConfig, DelegateBody, InboxResponse, JunkBody, KnockView, NonceResponse, Receipt, Stats, Health, KnockThread,
  RelayResponse, ReplyBody, TermsBody, TermsResponse, VerifyResponse, Hex,
} from "./types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function normalizeConfig(p: Partial<ApiConfig>): ApiConfig {
  return {
    termsChainId: p.termsChainId ?? null,
    termsContract: p.termsContract ?? null,
    paymentChainId: p.paymentChainId ?? null,
    paymentContract: p.paymentContract ?? null,
    token: p.token ?? null,
    decimals: p.decimals ?? null,
    hspMode: p.hspMode ?? null,
    ready: p.ready === true,
    notReadyReason: p.notReadyReason ?? null,
    termsRpcUrl: p.termsRpcUrl ?? null,
    paymentRpcUrl: p.paymentRpcUrl ?? null,
  };
}

export function createApi(fetcher: Fetcher = (i, n) => fetch(i, n), base = "") {
  async function call<T>(
    method: string,
    path: string,
    opts: { body?: unknown; token?: string; okStatuses?: number[] } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    let res: Response;
    try {
      res = await fetcher(base + path, {
        method,
        headers,
        credentials: "same-origin",
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
    } catch {
      throw new ApiError(0, "network", "The server could not be reached.");
    }
    const json = await readJson(res);
    if (res.ok || opts.okStatuses?.includes(res.status)) {
      if (json === undefined) throw new ApiError(res.status, "bad_response", "The server sent a response that is not JSON.");
      return json as T;
    }
    const j = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
    const { error, message, ...extra } = j;
    throw new ApiError(
      res.status,
      typeof error === "string" ? error : `http_${res.status}`,
      typeof message === "string" ? message : res.statusText || "The request failed.",
      extra,
    );
  }

  const enc = encodeURIComponent;
  return {
    config: async (): Promise<ApiConfig> =>
      normalizeConfig(await call<Partial<ApiConfig>>("GET", "/api/config", { okStatuses: [503] })),
    terms: (owner: string) => call<TermsResponse>("GET", `/i/${enc(owner)}/terms`),
    knock: (id: string, token?: string) => call<KnockView>("GET", `/knocks/${enc(id)}`, { token }),
    stats: () => call<Stats>("GET", "/api/stats"),
    health: () => call<Health>("GET", "/api/health", { okStatuses: [503] }),
    receipt: (id: string, token?: string) => call<Receipt>("GET", `/api/receipts/${enc(id)}`, { token }),
    authNonce: () => call<NonceResponse>("GET", "/auth/nonce"),
    authVerify: (message: string, signature: Hex) =>
      call<VerifyResponse>("POST", "/auth/verify", { body: { message, signature } }),
    logout: () => call<unknown>("POST", "/auth/logout", { body: {} }),
    inbox: () => call<InboxResponse>("GET", "/inbox"),
    setNote: (note: string) => call<unknown>("PUT", "/inbox/note", { body: { note } }),
    setTerms: (b: TermsBody) => call<RelayResponse>("POST", "/owners/terms", { body: b }),
    setDelegate: (b: DelegateBody) => call<RelayResponse>("POST", "/owners/delegate", { body: b }),
    reply: (id: string, b: ReplyBody) => call<RelayResponse>("POST", `/knocks/${enc(id)}/reply`, { body: b }),
    threadReply: (id: string, text: string) => call<KnockThread>("POST", `/inbox/knocks/${enc(id)}/thread`, { body: { text } }),
    closeThread: (id: string) => call<unknown>("POST", `/inbox/knocks/${enc(id)}/thread/close`, { body: {} }),
    junk: (id: string, b: JunkBody) => call<RelayResponse>("POST", `/knocks/${enc(id)}/junk`, { body: b }),
  };
}

export type Api = ReturnType<typeof createApi>;
