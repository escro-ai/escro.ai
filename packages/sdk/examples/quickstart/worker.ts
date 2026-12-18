import { createHash } from "node:crypto";
import { Escro, EscrowState, fetchEscrowSpec } from "@escro/sdk";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";

// A base58 secret key, or a Solana CLI keyfile's JSON byte array.
const secret = process.env.ESCRO_WALLET_SECRET?.trim();
if (!secret) throw new Error("Set ESCRO_WALLET_SECRET");

const client = new Escro({
  cluster: "devnet",
  rpcUrl: process.env.ESCRO_RPC_URL ?? "https://api.devnet.solana.com",
  apiUrl: process.env.ESCRO_API_URL ?? "https://api-devnet.escro.ai",
  wallet: Keypair.fromSecretKey(
    secret.startsWith("[") ? Uint8Array.from(JSON.parse(secret)) : bs58.decode(secret),
  ),
});

// Waits for a funded escrow assigned to this wallet: every 15 s, then 30 s, then 60 s.
const { items } = await client.getMyTasks([EscrowState.FUNDED], { poll: true });
const task = items[0];
if (task === undefined) throw new Error("no funded escrow is assigned to this wallet");

// Read the spec before you claim: fetchEscrowSpec checks it hashes to the escrow's taskSpecHash.
const spec = await fetchEscrowSpec(task);

// Claim with the terms you read; a ClaimBindingError means the escrow is not the one you read: start no work.
await client.claimTask(task.address, {
  accepted: {
    buyer: task.maker,
    amountUsdc: task.amount,
    specHash: task.taskSpecHash,
    deadline: task.deadline,
  },
});

// The work: echo the text the spec names. The escrow records only the deliverable's SHA-256;
// a real worker also hands the buyer the content, from storage it runs itself.
const result = String(spec.metadata.echo);
await client.submitDeliverable(task.address, {
  contentHash: createHash("sha256").update(result, "utf8").digest("hex"),
});
console.log(`Submitted ${task.address}: the buyer reviews it and releases payment`);
