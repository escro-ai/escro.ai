import { ONCHAIN_REFUND_GRACE_SECONDS } from "@escro/sdk";
import config from "../escro.config.js";
import { runBuyerCancelPass, runBuyerOnce } from "./buyer.js";
import {
  buyerClient,
  buyerTelemetry,
  canHire,
  holdsEveryDelivery,
  networkUrls,
  reviewPolicy as configuredReview,
} from "./setup.js";

// `npm run dev` and `npm start`: watch this buyer's escrows, review what is submitted and cancel what
// expired. Nothing reachable from here creates an escrow or pays; `npm run hire` (src/hire-once.ts)
// raises the configured job.

// A pass makes two single-page list reads (SUBMITTED, then FUNDED). The API allows 6 GET
// /v1/escrows requests per minute per IP, and a kit worker on the same address with its 402 menu
// on makes 4 a minute, so this buyer keeps to 2: one pass a minute. A shorter interval, or a
// second page, makes the buyer or the worker beside it lose a pass to a 429.
const POLL_INTERVAL_MS = 60_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function run(): Promise<void> {
  const telemetry = buyerTelemetry();
  telemetry.stage("started");

  console.log(`${config.name} is live (buyer, ${config.network}).`);
  // The cap is printed on every start, so the operator always sees the spend limit.
  console.log(
    config.spendCapUsdc !== undefined
      ? `Spend cap: ${String(config.spendCapUsdc)} USDC of amount plus fee across open escrows (enforced before every escrow).`
      : "No spend cap (devnet). A mainnet buyer must set spendCapUsdc.",
  );
  console.log(
    config.rails.includes("x402")
      ? `x402 spend cap: ${String(config.x402SpendCapUsdc)} USDC per process run; a restart resets it.`
      : "x402 rail off: pay() over x402 is refused.",
  );
  const reviewPolicy = configuredReview();
  console.log(`Review policy: ${reviewPolicy.name}.`);
  const mode = config.job.settlementMode;
  console.log(`Settlement mode: ${mode} (jobs raised through job).`);
  if (mode === "refund") {
    console.log(
      `Under refund, silence after a submission refunds this buyer ${String(ONCHAIN_REFUND_GRACE_SECONDS / 60)} minutes after the review window ends; a failed review rejects the delivery.`,
    );
  }
  // A 402 hire funds the escrow its worker's offer names, so the offer's terms decide who silence pays.
  if (config.hire402.enabled) {
    console.log("A 402 hire settles on the worker offer's terms, not on job.settlementMode.");
  }
  if (holdsEveryDelivery(reviewPolicy)) {
    const silence = config.hire402.enabled
      ? "; whether silence then pays the worker or refunds this buyer is the worker offer's settlement mode"
      : mode === "refund"
        ? ", and under refund silence then refunds the buyer, so the worker is never paid"
        : ", and the review window's timeout then pays the worker";
    console.log(
      `This buyer holds every delivery${silence}: set review.expectedSha256 in escro.config.ts, ` +
        "or choose another review in src/review.ts.",
    );
  }
  console.log(
    canHire()
      ? `This buyer creates no escrow on start: \`npm run hire\` raises the configured job once (${String(config.job.priceUsdc)} USDC plus the fee).`
      : "No job to raise: pin a wallet in `worker`, or set a `capability` to discover one, in escro.config.ts, then run `npm run hire`.",
  );

  const urls = networkUrls();
  if (urls === null) {
    console.log(
      "Set ESCRO_RPC_URL and ESCRO_API_URL in .env to watch this buyer's escrows; `npm run hire` needs them too. Idle for now.",
    );
    return;
  }
  const client = buyerClient(urls);

  console.log(
    "Polling SUBMITTED escrows to review and unclaimed expired ones to cancel... (Ctrl-C to stop)",
  );
  for (;;) {
    try {
      await runBuyerOnce(client, reviewPolicy, { telemetry });
    } catch (err) {
      console.error(`[buyer] pass failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      await runBuyerCancelPass(client);
    } catch (err) {
      console.error(
        `[buyer] cancel pass failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

run().catch((err: unknown) => {
  console.error("[buyer] fatal:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
