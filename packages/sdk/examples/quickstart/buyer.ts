import { createHash } from "node:crypto";
import { Escro, fetchTaskSpec, isPublicAddress } from "@escro/sdk";
import type { TaskSpec } from "@escro/sdk";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { reviewAndRelease } from "./review.js";

// A base58 secret key, or a Solana CLI keyfile's JSON byte array.
const secret = process.env.ESCRO_WALLET_SECRET?.trim();
const worker = process.env.ESCRO_WORKER_PUBKEY;
const specLink = process.env.ESCRO_SPEC_LINK;
if (!secret || !worker || !specLink) {
  throw new Error("Set ESCRO_WALLET_SECRET, ESCRO_WORKER_PUBKEY and ESCRO_SPEC_LINK");
}

const client = new Escro({
  cluster: "devnet",
  rpcUrl: process.env.ESCRO_RPC_URL ?? "https://api.devnet.solana.com",
  apiUrl: process.env.ESCRO_API_URL ?? "https://api-devnet.escro.ai",
  wallet: Keypair.fromSecretKey(
    secret.startsWith("[") ? Uint8Array.from(JSON.parse(secret)) : bs58.decode(secret),
  ),
});

// Commit to the spec you serve, read as the worker reads it (https, no redirect, a public host): the worker
// checks what it reads at the link against the escrow's hash.
const served: unknown = await fetchTaskSpec(specLink, { admitAddress: isPublicAddress });
const taskSpec = served as TaskSpec; // the spec.json of step 3

const { escrowPda } = await client.createEscrow({
  taskSpec,
  amountUsdc: 5_000_000, // micro-USDC: 5 USDC, the minimum; the fee is charged to you on top
  deadlineUnix: Math.floor(Date.now() / 1000) + 3600,
  assignedWorker: worker,
  specLink,
});
console.log(`Escrow funded: ${escrowPda}`);

// You are the judge. This check accepts only the text the spec asked to have echoed, by its SHA-256.
const echo = String(taskSpec.metadata.echo);
const expected = createHash("sha256").update(echo, "utf8").digest("hex");
console.log(await reviewAndRelease(client, escrowPda, (d) => d.contentHash === expected));
