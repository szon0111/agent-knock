export interface Anvil {
  rpcUrl: string;
  chainId: number;
  stop(): void;
}

/** Starts a fresh anvil on a random port and waits until it answers. */
export async function startAnvil(): Promise<Anvil> {
  const bin = process.env.ANVIL_BIN ?? `${process.env.HOME}/.foundry/bin/anvil`;
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const proc = Bun.spawn([bin, "--port", String(port), "--chain-id", "31337", "--silent"], { stdout: "ignore", stderr: "ignore" });
  const rpcUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 200; i++) {
    try {
      const r = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      if (r.ok) return { rpcUrl, chainId: 31337, stop: () => proc.kill() };
    } catch {
      // not up yet
    }
    await Bun.sleep(25);
  }
  proc.kill();
  throw new Error(`anvil did not start on ${rpcUrl}`);
}
