// A separate read-only command. No setup.ts, wallet file or Escro client.
import { Connection } from "@solana/web3.js";
import { parseUsdc } from "@escro/sdk";
import { fundingReport } from "./funding.js";

async function check(): Promise<void> {
  const { default: config } = await import("../escro.config.js");
  const url = new URL(process.env.ESCRO_RPC_URL ?? "");
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    config.spendCapUsdc === undefined
  ) {
    throw new Error("Check the RPC and cap.");
  }
  const rpc = new Connection(url.href, {
    disableRetryOnRateLimit: true,
    fetch: (input, init) =>
      fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) }),
  });
  const lines = await fundingReport(
    process.argv.slice(2),
    {
      network: config.network,
      priceMicro: parseUsdc(String(config.job.priceUsdc)),
      capMicro: parseUsdc(String(config.spendCapUsdc)),
    },
    rpc,
  );
  console.log(lines.join("\n"));
}

// Configuration and RPC errors may include credentials or untrusted input.
check().catch(() => {
  console.error(
    "Could not verify funding. Check the public buyer address, mainnet RPC, USDC account, job price and spend cap.",
  );
  process.exitCode = 1;
});
