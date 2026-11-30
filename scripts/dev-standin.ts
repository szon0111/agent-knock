// Local stand-in server for demos and the knock.md check. Never for production:
// it uses anvil's public test keys and an in-memory database.
import { ANVIL_KEYS } from "../shared/src/testing"; // the root package is not a workspace member
import { harness } from "../server/test/harness";

const port = Number(process.env.PORT ?? 3100);
const h = await harness({ env: { PUBLIC_ORIGIN: `http://localhost:${port}` } });
h.runtime.startJobs();
const server = Bun.serve({ port, fetch: h.app.fetch });

console.log(JSON.stringify({
  server: `http://localhost:${server.port}`,
  knockMd: `http://localhost:${server.port}/knock.md`,
  owner: h.owner.address,
  payer: h.payer.address,
  payerKey: ANVIL_KEYS.payer,
  paymentRpcUrl: h.anvil.rpcUrl,
  chainId: h.anvil.chainId,
  knockBond: h.fx.bond,
  token: h.fx.token,
}, null, 2));

const stop = async () => {
  server.stop(true);
  await h.stop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
