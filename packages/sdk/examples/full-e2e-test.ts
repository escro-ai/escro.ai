/**
 * Full end-to-end integration test — runs BuyerBot and WorkerBot against Devnet.
 *
 * Both bots run concurrently and coordinate via a temp handoff file (simulating
 * off-platform communication of the escrow PDA and its task spec).
 *
 * Asserts that the full happy path completes in under 60 seconds.
 *
 * Prerequisites:
 *   - A running escro API (set ESCRO_API_URL)
 *   - Two funded devnet wallets (ESCRO_BUYER_WALLET_SECRET and ESCRO_WORKER_WALLET_SECRET, each a base58
 *     secret key or a JSON byte array)
 *   - Network access to Devnet RPC
 *
 * Run:
 *   ESCRO_BUYER_WALLET_SECRET=... ESCRO_WORKER_WALLET_SECRET=... ESCRO_RPC_URL=... ESCRO_API_URL=... \
 *     npx tsx examples/full-e2e-test.ts
 */

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Escro, EscrowTimeoutError } from "../src/index.js";
import { EscrowState, getApiUrl, getPublicRpcUrl } from "@escro/shared";
import { readHandoff } from "./handoff.js";
import { walletFromSecret } from "./wallet.js";
import { runBuyerBot } from "./buyer-bot/index.js";
import { runWorkerBot } from "./worker-bot/index.js";

// ── Config ───────────────────────────────────────────────────────────────────

const HAPPY_PATH_TIMEOUT_MS = 60_000;
const ESCROW_ID_PATH = path.join(os.tmpdir(), `escro-e2e-${Date.now()}.txt`);

function requireEnv(name: string): string {
  const val = process.env[name];
  if (!val) throw new Error(`${name} env var is required`);
  return val;
}

// ── Assertions ───────────────────────────────────────────────────────────────

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

// ── E2E orchestration ────────────────────────────────────────────────────────

async function runE2E(): Promise<void> {
  const rpcUrl = process.env.ESCRO_RPC_URL ?? getPublicRpcUrl("devnet");
  const apiUrl = process.env.ESCRO_API_URL ?? getApiUrl("devnet");

  const buyerWallet = walletFromSecret(
    "ESCRO_BUYER_WALLET_SECRET",
    requireEnv("ESCRO_BUYER_WALLET_SECRET"),
  );
  const workerWallet = walletFromSecret(
    "ESCRO_WORKER_WALLET_SECRET",
    requireEnv("ESCRO_WORKER_WALLET_SECRET"),
  );

  console.log("[E2E] Buyer  wallet:", buyerWallet.publicKey.toBase58());
  console.log("[E2E] Worker wallet:", workerWallet.publicKey.toBase58());
  console.log("[E2E] Escrow ID file:", ESCROW_ID_PATH);

  const buyerClient = new Escro({ cluster: "devnet", rpcUrl, apiUrl, wallet: buyerWallet });
  const workerClient = new Escro({ cluster: "devnet", rpcUrl, apiUrl, wallet: workerWallet });

  const startMs = Date.now();

  // Run both bots concurrently.
  // - BuyerBot: creates escrow, writes the handoff file, polls for SUBMITTED, releases payment (its accept hook answers yes).
  // - WorkerBot: reads the handoff file, waits for its escrow to be FUNDED, checks the spec, claims, executes, submits.
  // They coordinate only via ESCROW_ID_PATH (off-platform simulation).
  await Promise.all([
    runBuyerBot(buyerClient, {
      workerPubkey: workerWallet.publicKey.toBase58(),
      escrowIdFile: ESCROW_ID_PATH,
      pollTimeoutMs: HAPPY_PATH_TIMEOUT_MS,
      accept: () => true,
    }),
    runWorkerBot(workerClient, {
      escrowIdFile: ESCROW_ID_PATH,
      taskPollTimeoutMs: HAPPY_PATH_TIMEOUT_MS,
    }),
  ]);

  const elapsedMs = Date.now() - startMs;

  // ── Assertions ─────────────────────────────────────────────────────────────

  // Verify the escrow reached COMPLETED state.
  const handoff = readHandoff(ESCROW_ID_PATH);
  if (handoff === null) {
    throw new Error(`${ESCROW_ID_PATH} holds no handoff (an escrow PDA and its task spec)`);
  }
  const escrowPda = handoff.escrowPda;
  let finalEscrow;
  try {
    finalEscrow = await buyerClient.getEscrow(escrowPda);
  } catch (err) {
    if (err instanceof EscrowTimeoutError) {
      throw new Error("Could not fetch final escrow state: polling timed out");
    }
    throw err;
  }

  assert(
    finalEscrow.state === EscrowState.COMPLETED,
    `Expected escrow state COMPLETED, got ${finalEscrow.state}`,
  );

  assert(
    elapsedMs < HAPPY_PATH_TIMEOUT_MS,
    `Happy path took ${elapsedMs}ms, expected < ${HAPPY_PATH_TIMEOUT_MS}ms`,
  );

  console.log(`\n[E2E] PASS — happy path completed in ${elapsedMs}ms`);
  console.log(`[E2E] Final escrow state: ${finalEscrow.state}`);
}

// ── Cleanup ───────────────────────────────────────────────────────────────────

function cleanup(): void {
  if (fs.existsSync(ESCROW_ID_PATH)) {
    fs.unlinkSync(ESCROW_ID_PATH);
  }
}

// ── Entrypoint ────────────────────────────────────────────────────────────────

runE2E()
  .then(cleanup)
  .catch((err: unknown) => {
    console.error("\n[E2E] FAIL —", err instanceof Error ? err.message : err);
    cleanup();
    process.exit(1);
  });
