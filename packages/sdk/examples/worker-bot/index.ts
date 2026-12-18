/**
 * WorkerBot — reference implementation of the escrow worker flow.
 *
 * This bot:
 *   1. Reads the handoff file the buyer wrote off-platform: the escrow PDA and the task spec it committed to.
 *   2. Reads that one escrow, pacing its reads under the API's rate limit, until it is FUNDED and assigned
 *      to this wallet; an escrow already worked, settled or assigned elsewhere is left alone.
 *   3. Refuses an escrow too close to its deadline, and a spec that does not hash to the escrow's
 *      committed `taskSpecHash`, before any claim.
 *   4. Claims that escrow with the terms it read, executes the spec via a ServiceAdapter, and submits
 *      the adapter's deliverable.
 *   5. Handles errors gracefully — never leaves a claimed escrow in limbo.
 *
 * The work itself lives behind a ServiceAdapter (default: the Bittensor adapter; the CLI entrypoint
 * uses the echo adapter), so this flow is agnostic to what produced the deliverable and never sees a
 * non-USDC token; the adapter handles any conversion internally.
 *
 * Usage: see README.md
 */

import { fileURLToPath } from "url";
import {
  ClaimBindingError,
  Escro,
  EscroError,
  EscrowNotFoundError,
  EscrowStateError,
  serviceResultToSubmitParams,
} from "../../src/index.js";
import type { ServiceAdapter } from "../../src/index.js";
import { EscrowState, getApiUrl, getPublicRpcUrl } from "@escro/shared";
import type { EscrowAccount, TaskSpec } from "@escro/shared";
import { checkHandoffSpec, readHandoff, type Handoff } from "../handoff.js";
import { walletFromSecret } from "../wallet.js";
import { createBittensorAdapter } from "./bittensor-adapter.js";
import { createEchoAdapter } from "./echo-adapter.js";

// ── Types ────────────────────────────────────────────────────────────────────

export interface WorkerBotOptions {
  /** Path of the handoff file (the escrow PDA and its task spec) written by the BuyerBot. */
  escrowIdFile: string;
  /**
   * This wallet's base-58 public key. Given, the bot works the escrow only when it is the assigned worker.
   */
  workerPubkey?: string;
  /**
   * How long (ms) to wait for a workable escrow before giving up.
   * @default 120_000 (2 minutes)
   */
  taskPollTimeoutMs?: number;
  /**
   * How many seconds before a task's deadline the worker should refuse it.
   * @default 300 (5 minutes)
   */
  deadlineBufferSeconds?: number;
  /**
   * The ServiceAdapter that executes claimed tasks.
   * @default the Bittensor adapter (`createBittensorAdapter()`)
   */
  adapter?: ServiceAdapter;
  /**
   * Resolve the {@link TaskSpec} for the escrow before it is claimed. Escro stores the spec's hash,
   * never its body; the default returns the handoff's spec only when it hashes to
   * `task.taskSpecHash` ({@link checkHandoffSpec}) and throws otherwise. A throw claims nothing.
   */
  resolveTaskSpec?: (task: EscrowAccount) => Promise<TaskSpec>;
  /**
   * Decide whether there is enough time left to safely work on a task. Injectable
   * for testing; defaults to {@link isDeadlineSafe}.
   */
  isDeadlineSafe?: (task: EscrowAccount, bufferSeconds: number) => boolean;
}

export interface WorkerExampleConfig {
  rpcUrl: string;
  apiUrl: string;
  walletSecret: string;
  escrowIdFile: string;
}

// ── Configuration ────────────────────────────────────────────────────────────

const DEFAULT_ESCROW_ID_FILE = "/tmp/escro-e2e-escrow-id.txt";

/** The CLI example's settings from `env`: devnet's hosted API and public RPC unless set. */
export function exampleConfig(env: NodeJS.ProcessEnv): WorkerExampleConfig {
  const walletSecret = env.ESCRO_WALLET_SECRET;
  if (walletSecret === undefined || walletSecret === "") {
    throw new Error(
      "ESCRO_WALLET_SECRET env var is required (base58 secret key or JSON byte array)",
    );
  }
  return {
    walletSecret,
    rpcUrl: env.ESCRO_RPC_URL ?? getPublicRpcUrl("devnet"),
    apiUrl: env.ESCRO_API_URL ?? getApiUrl("devnet"),
    escrowIdFile: env.ESCRO_ESCROW_ID_FILE ?? DEFAULT_ESCROW_ID_FILE,
  };
}

/** The least gap between two of the worker's escrow reads: the hosted API's 10 reads a minute per IP, with margin. */
export const ESCROW_READ_GAP_MS = 7_000;

/** How often the handoff file is read: a local read, no API call. */
const FILE_POLL_MS = 2_000;

// ── Deadline guard ───────────────────────────────────────────────────────────

/**
 * Returns true if there is enough time left to safely work on this task:
 * at least `bufferSeconds` remain before the escrow's on-chain deadline. The
 * worker refuses tasks it cannot finish, so it never strands buyer funds against
 * the 24h timeout backstop. The boundary is inclusive (remaining === buffer is
 * safe). `nowMs` is injectable for deterministic tests.
 */
export function isDeadlineSafe(
  task: EscrowAccount,
  bufferSeconds: number,
  nowMs = Date.now(),
): boolean {
  const secondsRemaining = task.deadline - nowMs / 1000;
  return secondsRemaining >= bufferSeconds;
}

// ── Escrow reads ─────────────────────────────────────────────────────────────

/** The escrow, or null while the API has not ingested it yet or rate-limits the read. */
async function readEscrow(client: Escro, escrowPda: string): Promise<EscrowAccount | null> {
  try {
    return await client.getEscrow(escrowPda);
  } catch (err) {
    if (err instanceof EscrowNotFoundError) return null;
    if (err instanceof EscroError && err.code === "RATE_LIMITED") return null;
    throw err;
  }
}

// ── Core logic ───────────────────────────────────────────────────────────────

/**
 * Run the full worker-bot flow: at most one escrow, the one the handoff file names.
 * Exported so it can be called from tests and the E2E script.
 */
export async function runWorkerBot(client: Escro, opts: WorkerBotOptions): Promise<void> {
  const {
    escrowIdFile,
    workerPubkey,
    taskPollTimeoutMs = 120_000,
    deadlineBufferSeconds = 300,
    adapter = createBittensorAdapter(),
    resolveTaskSpec,
    isDeadlineSafe: deadlineSafe = isDeadlineSafe,
  } = opts;

  console.log(`[WorkerBot] Waiting for the handoff at ${escrowIdFile}...`);

  const giveUpAt = Date.now() + taskPollTimeoutMs;
  // The handoff content of the last escrow read, and whether that read asked to be repeated
  // (not found yet, rate-limited, or not yet FUNDED).
  let readContent: string | null = null;
  let readAgain = false;
  let lastReadAt: number | null = null;

  while (true) {
    const handoff = readHandoff(escrowIdFile);
    if (handoff !== null) {
      const content = JSON.stringify(handoff);
      const due = content !== readContent || readAgain;
      const paced = lastReadAt === null || Date.now() - lastReadAt >= ESCROW_READ_GAP_MS;
      if (due && paced) {
        if (content !== readContent) {
          console.log(`[WorkerBot] Handoff names escrow ${handoff.escrowPda}`);
        }
        readContent = content;
        lastReadAt = Date.now();
        const task = await readEscrow(client, handoff.escrowPda);
        if (task === null || task.state === EscrowState.CREATED) {
          readAgain = true;
        } else if (
          task.state === EscrowState.FUNDED &&
          (workerPubkey === undefined || task.taker === workerPubkey)
        ) {
          await workEscrow(client, task, handoff, {
            adapter,
            deadlineBufferSeconds,
            deadlineSafe,
            resolveTaskSpec,
          });
          return;
        } else {
          readAgain = false;
          console.log(
            `[WorkerBot] Escrow ${task.address} is ${task.state}${task.state === EscrowState.FUNDED ? ` for ${task.taker ?? "no worker"}` : ""}: not this run's to claim. Waiting for a new handoff.`,
          );
        }
      }
    }

    const left = giveUpAt - Date.now();
    if (left <= 0) {
      console.log("[WorkerBot] No workable escrow found within timeout. Nothing to do.");
      return;
    }
    await sleep(Math.min(FILE_POLL_MS, left));
  }
}

interface WorkDeps {
  adapter: ServiceAdapter;
  deadlineBufferSeconds: number;
  deadlineSafe: (task: EscrowAccount, bufferSeconds: number) => boolean;
  resolveTaskSpec: WorkerBotOptions["resolveTaskSpec"];
}

/** Guard, check, claim, execute and submit one FUNDED escrow assigned to this wallet. */
async function workEscrow(
  client: Escro,
  task: EscrowAccount,
  handoff: Handoff,
  deps: WorkDeps,
): Promise<void> {
  const { adapter, deadlineBufferSeconds, deadlineSafe, resolveTaskSpec } = deps;
  console.log(`[WorkerBot] Processing task: ${task.address}`);

  if (!deadlineSafe(task, deadlineBufferSeconds)) {
    console.log(
      `[WorkerBot]   Refusing ${task.address}: less than ${String(deadlineBufferSeconds)}s remaining.`,
    );
    return;
  }

  let spec: TaskSpec;
  try {
    spec =
      resolveTaskSpec === undefined
        ? checkHandoffSpec(task, handoff.taskSpec)
        : await resolveTaskSpec(task);
  } catch (err) {
    console.warn(
      `[WorkerBot]   Not claiming ${task.address}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return;
  }
  console.log(`[WorkerBot]   Task spec hash: ${task.taskSpecHash}`);

  let claimed = false;

  try {
    // ── Claim the task ────────────────────────────────────────────────────

    console.log("[WorkerBot]   Claiming task...");
    // The terms this bot read and will work: a claim that lands on any other escrow is refused.
    const claimSig = await client.claimTask(task.address, {
      accepted: {
        buyer: task.maker,
        amountUsdc: task.amount,
        specHash: task.taskSpecHash,
        deadline: task.deadline,
      },
    });
    claimed = true;
    console.log(`[WorkerBot]   Claimed. Tx: ${claimSig}`);

    // ── Execute the task via the ServiceAdapter ──────────────────────────

    console.log(`[WorkerBot]   Executing via adapter ${adapter.id}...`);
    const result = await adapter.execute(spec);
    console.log(`[WorkerBot]   Execution complete. Content hash: ${result.contentHash}`);
    if (result.proofUri !== undefined) {
      console.log(`[WorkerBot]   Proof URI: ${result.proofUri}`);
    }

    // ── Submit deliverable ───────────────────────────────────────────────

    console.log("[WorkerBot]   Submitting deliverable...");
    const submitSig = await client.submitDeliverable(
      task.address,
      serviceResultToSubmitParams(result),
    );
    console.log(`[WorkerBot]   Submitted. Tx: ${submitSig}`);
  } catch (err) {
    if (err instanceof ClaimBindingError) {
      // Not the escrow this bot read: it does no work on it.
      console.warn(`[WorkerBot]   Skipping ${task.address}: ${err.message}`);
      return;
    }
    if (err instanceof EscrowStateError) {
      // Task was already claimed by another worker, or state changed unexpectedly.
      console.warn(`[WorkerBot]   State conflict on ${task.address}: ${err.message}`);
      return;
    }

    // If we claimed but failed to submit, log a clear warning so a human can
    // intervene. Re-throw for unexpected errors.
    if (claimed) {
      console.error(
        `[WorkerBot]   ERROR: task ${task.address} was claimed but deliverable submission failed.`,
      );
      console.error(
        `[WorkerBot]   WARNING: escrow may be stuck — manual intervention needed at ${task.address}`,
      );
      console.error(`[WorkerBot]   Cause: ${(err as Error).message}`);
      return;
    }

    throw err;
  }
}

// ── Entrypoint ────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const { rpcUrl, apiUrl, walletSecret, escrowIdFile } = exampleConfig(process.env);

  const wallet = walletFromSecret("ESCRO_WALLET_SECRET", walletSecret);
  const workerPubkey = wallet.publicKey.toBase58();
  console.log(`[WorkerBot] Wallet: ${workerPubkey}`);

  const client = new Escro({ cluster: "devnet", rpcUrl, apiUrl, wallet });

  await runWorkerBot(client, { escrowIdFile, workerPubkey, adapter: createEchoAdapter() });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Only run when executed directly (not when imported by tests or other modules).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    // The stack without the cause chain: a wallet refusal's cause is the parser's error, which can quote the secret.
    console.error(
      "[WorkerBot] Fatal error:",
      err instanceof Error ? (err.stack ?? err.message) : String(err),
    );
    process.exit(1);
  });
}
