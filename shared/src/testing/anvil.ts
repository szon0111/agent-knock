export interface Anvil {
  rpcUrl: string;
  chainId: number;
  stop(): void;
}

/** A port the OS says is free right now. */
function freePort(): number {
  const s = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = s.port;
  s.stop(true);
  return port;
}

/**
 * Starts a fresh anvil on a free port and waits until it answers. If our
 * anvil exits (for example, it lost the port to another process), the answer
 * came from someone else: try again on a new port.
 */
export async function startAnvil(): Promise<Anvil> {
  const bin = process.env.ANVIL_BIN ?? `${process.env.HOME}/.foundry/bin/anvil`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const port = freePort();
    const proc = Bun.spawn([bin, "--port", String(port), "--chain-id", "31337", "--silent"], { stdout: "ignore", stderr: "ignore" });
    const rpcUrl = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 200 && proc.exitCode === null; i++) {
      try {
        const r = await fetch(rpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
        });
        if (r.ok) {
          await Bun.sleep(50);
          if (proc.exitCode === null) return { rpcUrl, chainId: 31337, stop: () => proc.kill() };
          break;
        }
      } catch {
        // not up yet
      }
      await Bun.sleep(25);
    }
    proc.kill();
  }
  throw new Error("anvil did not start after 5 attempts");
}
