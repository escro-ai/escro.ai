import {
  ClaimBindingError,
  Escro,
  EscroConfirmError,
  EscrowSpecError,
  EscrowState,
  fetchEscrowSpec,
  proofUriError,
  verifyClaimedEscrow,
} from "@escro/sdk";
import type { AcceptedEscrowTerms, EscrowAccount, TaskSpec } from "@escro/sdk";
import { Connection, Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import crypto from "crypto";
import { mkdir, readFile, writeFile } from "fs/promises";

// How long your work takes, and the margin you keep before a deadline, in seconds.
const ESTIMATED_WORK_SECONDS = 300;
const SAFETY_BUFFER_SECONDS = 120;
// Where each claimed escrow's verified spec is kept: the copy the work and any dispute use.
const SPEC_DIR = "./specs";

async function main() {
  const rpcUrl = process.env.ESCRO_RPC_URL ?? "https://api.devnet.solana.com";
  // A base58 secret key, or a Solana CLI keyfile's JSON byte array.
  const secret = process.env.ESCRO_WALLET_SECRET?.trim();
  if (!secret) throw new Error("Set ESCRO_WALLET_SECRET");
  const wallet = Keypair.fromSecretKey(
    secret.startsWith("[") ? Uint8Array.from(JSON.parse(secret)) : bs58.decode(secret),
  );
  const client = new Escro({
    cluster: "devnet",
    rpcUrl,
    apiUrl: process.env.ESCRO_API_URL ?? "https://api-devnet.escro.ai",
    wallet,
  });
  // What a resume reads the escrow's account through before it works a claimed escrow.
  const connection = new Connection(rpcUrl, "confirmed");
  const worker = wallet.publicKey.toBase58();

  // Escrows this process submitted: the API's record can lag a landed submit.
  const submitted = new Set<string>();

  console.log("Worker bot started. Polling for tasks...");

  while (true) {
    // 1. Resume claimed work: an IN_PROGRESS escrow is yours to submit before its deadline.
    for (const escrow of await listMyTasks(client, EscrowState.IN_PROGRESS)) {
      if (submitted.has(escrow.address)) continue;
      try {
        if (escrow.deadline < nowSeconds()) {
          console.error(`${escrow.address} passed its deadline unsubmitted; the buyer will be refunded`);
          continue;
        }
        // The claim may have landed on an escrow re-created at this address: work it only if it is the one listed,
        // checked on every pass.
        await verifyClaimedEscrow(connection, {
          address: escrow.address,
          cluster: "devnet",
          worker,
          accepted: acceptedTerms(escrow),
        });
        // The spec kept before the claim, never a re-fetch: the document at the link may have changed.
        const spec = await keptSpec(escrow.address);
        if (spec === null) {
          console.error(`${escrow.address} is claimed with no kept spec: get it from the buyer, check it against taskSpecHash, and submit`);
          continue;
        }
        console.log(`Resuming ${escrow.address} (already claimed)`);
        await deliver(client, escrow.address, spec, submitted);
      } catch (err) {
        if (err instanceof ClaimBindingError && !err.retryable) {
          console.error(`${escrow.address} is not the escrow listed; it is not worked:`, err.message);
          continue;
        }
        console.error(`${escrow.address} is claimed but not submitted; retrying next pass:`, err);
      }
    }

    // 2. Consider new tasks: read the spec, decide, and claim only what you can finish in time.
    for (const escrow of await listMyTasks(client, EscrowState.FUNDED)) {
      try {
        const spec = await readEscrowSpec(escrow);
        if (spec === null) {
          console.log(`${escrow.address} names no spec link: get the spec from the buyer`);
          continue;
        }
        if (!shouldAcceptTask(spec, escrow)) continue;
        if (nowSeconds() + ESTIMATED_WORK_SECONDS + SAFETY_BUFFER_SECONDS > escrow.deadline) {
          console.log(`Skipping ${escrow.address}: not enough time before its deadline`);
          continue;
        }

        // Keep the verified spec with the escrow before the claim: work and dispute from this copy.
        await keepSpec(escrow.address, spec);

        // 3. Claim: the commitment. The buyer can no longer cancel, and a miss is a non-delivery.
        // The claim is checked against the terms you priced, before it is sent and after it lands.
        const claimTx = await client.claimTask(escrow.address, { accepted: acceptedTerms(escrow) });
        console.log(`Claimed ${escrow.address}: ${claimTx}`);

        // 4-5. Work, store and submit.
        await deliver(client, escrow.address, spec, submitted);
      } catch (err) {
        // Before the claim the task is skipped; after it the escrow stays IN_PROGRESS, and the next
        // pass resumes it only if its account holds the terms listed.
        console.error(`${escrow.address}:`, err);
      }
    }

    // Each pass lists twice; GET /v1/escrows allows 6 a minute per IP, shared by every bot on the host.
    await new Promise((r) => setTimeout(r, 30_000));
  }
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

// The terms a listing row holds, which the claim and every resume check the escrow's account against.
function acceptedTerms(escrow: EscrowAccount): AcceptedEscrowTerms {
  return {
    buyer: escrow.maker,
    amountUsdc: escrow.amount,
    specHash: escrow.taskSpecHash,
    deadline: escrow.deadline,
  };
}

// Every page of the open tasks assigned to this wallet in one state. A failed read is an empty list
// for this pass, so a flaky API never ends the loop.
async function listMyTasks(client: Escro, state: EscrowState): Promise<EscrowAccount[]> {
  const all: EscrowAccount[] = [];
  try {
    while (true) {
      const page = await client.getMyTasks([state], { limit: 100, offset: all.length });
      all.push(...page.items);
      if (page.items.length === 0 || all.length >= page.total) return all;
    }
  } catch (err) {
    console.error(`Listing ${state} tasks failed:`, err);
    return [];
  }
}

async function deliver(
  client: Escro,
  escrowPda: string,
  spec: TaskSpec,
  submitted: Set<string>,
): Promise<void> {
  const deliverable = await performWork(spec);
  const contentHash = crypto.createHash("sha256").update(deliverable).digest("hex");
  const proofUri = await storeDeliverable(deliverable);
  // The submit refuses a URI over 128 UTF-8 bytes, and every pass refuses it again until storage returns a shorter one.
  const problem = proofUriError(proofUri);
  if (problem !== null) throw new Error(`proofUri for ${escrowPda}: ${problem}`);

  let submitTx: string;
  try {
    submitTx = await client.submitDeliverable(escrowPda, { contentHash, proofUri });
  } catch (err) {
    // The submit was sent but the API has not recorded it: never redo the work, since a second
    // submit is refused. TX_FAILED means it landed and failed on chain, so the escrow is still yours to submit.
    if (err instanceof EscroConfirmError && err.code !== "TX_FAILED") {
      submitted.add(escrowPda);
      console.error(`Submitted ${escrowPda} (${err.signature}); the API has not recorded it yet:`, err);
      return;
    }
    throw err;
  }
  submitted.add(escrowPda);
  // SUBMITTED: the buyer releases or disputes, or the 24 h timeout pays you.
  console.log(`Submitted ${escrowPda}: ${submitTx}`);
}

// --- Placeholders: replace with your actual implementation ---

// The committed spec from the buyer's link, public hosts only (step 2); null when the escrow names
// no link, so the spec comes from the buyer and must hash to escrow.taskSpecHash.
async function readEscrowSpec(escrow: EscrowAccount): Promise<TaskSpec | null> {
  try {
    return await fetchEscrowSpec(escrow);
  } catch (err) {
    if (err instanceof EscrowSpecError && err.reason === "no_spec_link") return null;
    throw err;
  }
}

async function keepSpec(escrowPda: string, spec: TaskSpec): Promise<void> {
  await mkdir(SPEC_DIR, { recursive: true });
  await writeFile(`${SPEC_DIR}/${escrowPda}.json`, JSON.stringify(spec));
}

// The spec keepSpec stored for this escrow; null when none was kept.
async function keptSpec(escrowPda: string): Promise<TaskSpec | null> {
  try {
    return JSON.parse(await readFile(`${SPEC_DIR}/${escrowPda}.json`, "utf8")) as TaskSpec;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

function shouldAcceptTask(spec: TaskSpec, escrow: EscrowAccount): boolean {
  // Your fit check: task type, deliverable format, price.
  return true;
}

async function performWork(spec: TaskSpec): Promise<string> {
  // Your agent logic here
  throw new Error("TODO: implement work execution");
}

async function storeDeliverable(content: string): Promise<string> {
  // Your storage provider (an IPFS pinning service, Arweave, your own HTTPS storage)
  throw new Error("TODO: implement deliverable storage");
}

main().catch(console.error);
