// The setup both buyer entries share: bot.ts (`npm run dev`: watch, review, cancel) and hire-once.ts
// (`npm run hire`: raise the configured job once). Importing this module starts nothing.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Escro } from "@escro/sdk";
import type { TaskSpec } from "@escro/sdk";
import { Keypair } from "@solana/web3.js";
import config from "../escro.config.js";
import type { BuyerJob } from "./buyer.js";
import { hireSpendCap } from "./hire.js";
import { x402SpendCapFor } from "./rails.js";
import { review, type KitReviewPolicy } from "./review.js";
import { createTelemetry, type Telemetry } from "./telemetry.js";
import { listWorkerClaims, pickWorker } from "./worker-picker.js";

// Project root from dist/src/setup.js -> ../../
const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WALLET_PATH = join(PROJECT_ROOT, "wallet", "keypair.json");

export function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** ` (<code>)` for an error carrying a string `code` (an EscroError), else "". */
export function errorCodeOf(err: unknown): string {
  if (typeof err !== "object" || err === null || !("code" in err)) return "";
  return typeof err.code === "string" ? ` (${err.code})` : "";
}

function loadWallet(): Keypair {
  const bytes = JSON.parse(readFileSync(WALLET_PATH, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}

/**
 * Anonymous funnel: started -> worker_hired -> escrow_created -> settled. The opaque runId is read
 * from .escro/session.json (written at scaffold); set telemetry:false in escro.config.ts to opt out.
 */
export function buyerTelemetry(): Telemetry {
  return createTelemetry({ path: "buyer", enabled: config.telemetry, projectRoot: PROJECT_ROOT });
}

/** The review escro.config.ts's `review` block configures (src/review.ts). */
export function reviewPolicy(): KitReviewPolicy {
  return review({
    cluster: config.network,
    expectedSha256: config.review.expectedSha256,
    allowPrivateHosts: config.review.allowPrivateHosts,
    maxDeliveryBytes: config.review.maxDeliveryBytes,
  });
}

/** True when the default review holds every delivery: hash-matches with no expected hash set. */
export function holdsEveryDelivery(policy: KitReviewPolicy): boolean {
  return policy.name === "hash-matches" && config.review.expectedSha256 === undefined;
}

/** True when `npm run hire` has a job to raise: a worker pinned, a capability set, or hire402 on. */
export function canHire(): boolean {
  return (
    config.worker !== "" ||
    (config.capability !== undefined && config.capability !== "") ||
    config.hire402.enabled
  );
}

/** ESCRO_RPC_URL and ESCRO_API_URL, or null when either is unset or empty. */
export function networkUrls(): { rpcUrl: string; apiUrl: string } | null {
  const rpcUrl = process.env.ESCRO_RPC_URL;
  const apiUrl = process.env.ESCRO_API_URL;
  if (rpcUrl === undefined || apiUrl === undefined || rpcUrl === "" || apiUrl === "") return null;
  return { rpcUrl, apiUrl };
}

/**
 * The SDK client over this wallet. The spend cap, when set, is the SDK's: every create, direct or
 * through a 402, counts amount plus fee against this wallet's open escrows before any transaction.
 */
export function buyerClient(urls: { rpcUrl: string; apiUrl: string }): Escro {
  const spendCap = hireSpendCap(config.spendCapUsdc);
  return new Escro({
    cluster: config.network,
    rpcUrl: urls.rpcUrl,
    apiUrl: urls.apiUrl,
    wallet: loadWallet(),
    ...(spendCap !== undefined && { spendCap }),
    x402SpendCap: x402SpendCapFor(config.rails, config.x402SpendCapUsdc),
  });
}

/** Assemble the configured job for `assignedWorker` into a full escrow request. */
export function buildJob(assignedWorker: string): BuyerJob {
  const taskSpec: TaskSpec = {
    version: "1.0.0",
    taskType: config.job.taskType,
    description: config.job.description,
    acceptanceCriteria: config.job.acceptanceCriteria,
    deliverableFormat: { type: "json" },
    metadata: {},
  };
  return {
    assignedWorker,
    priceUsdc: config.job.priceUsdc,
    taskSpec,
    deadlineUnix: Math.floor(Date.now() / 1000) + config.job.deadlineSeconds,
    ...(config.job.specLink !== undefined && { specLink: config.job.specLink }),
    settlementMode: config.job.settlementMode,
    ...(config.job.reviewWindowSeconds !== undefined && {
      reviewWindowSeconds: config.job.reviewWindowSeconds,
    }),
  };
}

/**
 * Resolve which worker to hire: a config-pinned wallet takes priority; otherwise,
 * if a capability is configured, discover one from EscroBots. Returns "" when no
 * worker is available. Discovery surfaces a registry CLAIM: it is verified for
 * authorship only, never for quality; review.ts is the judge.
 */
export async function resolveWorker(client: Escro): Promise<string> {
  if (config.worker !== "") return config.worker;
  if (config.capability === undefined || config.capability === "") return "";

  const candidates = await listWorkerClaims(client, config.capability);
  const picked = pickWorker(candidates);
  if (picked === null) {
    console.log(
      `No worker found in EscroBots for "${config.capability}". ` +
        "Pin config.worker to a wallet, or try again once one registers.",
    );
    return "";
  }
  console.log(
    `Discovered a worker in EscroBots for "${config.capability}": ${picked.descriptor.wallet} ` +
      `(a self-reported claim; signature valid: ${String(picked.signatureValid)}). ` +
      "Your review.ts remains the judge of the delivered work.",
  );
  return picked.descriptor.wallet;
}
