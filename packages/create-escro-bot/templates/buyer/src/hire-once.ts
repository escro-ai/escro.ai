// `npm run hire`: raise the configured job once, directly for the pinned or discovered worker or
// through the worker's 402 when `hire402` is on, print what the review will do with its delivery,
// and exit. Exit status 0 after one create, 1 when nothing was created. A failed create is not
// retried here: each invocation is one intent, and the SDK's spend cap bounds every create.

import { ONCHAIN_REFUND_GRACE_SECONDS, parseUsdc, paramsHash } from "@escro/sdk";
import type { Escro } from "@escro/sdk";
import config from "../escro.config.js";
import { runBuyerCreatePass } from "./buyer.js";
import { hireOver402 } from "./hire.js";
import { README_REVIEW_SECTION } from "./review.js";
import {
  buildJob,
  buyerClient,
  buyerTelemetry,
  errorCodeOf,
  errorMessageOf,
  holdsEveryDelivery,
  networkUrls,
  resolveWorker,
  reviewPolicy,
} from "./setup.js";
import type { Telemetry } from "./telemetry.js";

type Mode = "release" | "refund";

interface Hired {
  /** The created escrow's PDA, when the hire reports one. */
  escrow: string | undefined;
  /** Who silence pays on the created escrow, or undefined when it could not be read. */
  mode: Mode | undefined;
}

/** Hires over the worker's 402; the offer decides the mode, so it is read back from the escrow. */
async function hireThrough402(client: Escro, telemetry: Telemetry): Promise<Hired> {
  const hire = config.hire402;
  const expectedSha256 = config.review.expectedSha256;
  const paid = await hireOver402(
    client,
    {
      url: hire.url,
      worker: config.worker,
      amountMicroUsdc: parseUsdc(String(config.job.priceUsdc)),
      deadlineSeconds: config.job.deadlineSeconds,
      cluster: config.network,
      method: hire.method,
      allowPrivateHosts: config.review.allowPrivateHosts,
      ...(hire.input !== undefined && { input: hire.input }),
      ...(expectedSha256 !== undefined && {
        acceptance: { name: "hash-matches", paramsHash: paramsHash({ sha256: expectedSha256 }) },
      }),
    },
    { telemetry },
  );
  const escrow = paid.escrow;
  if (escrow === undefined) return { escrow, mode: undefined };
  try {
    const account = await client.getEscrow(escrow);
    return { escrow, mode: account.settlementMode ?? "release" };
  } catch (err) {
    console.error(
      `[buyer] Could not read escrow ${escrow}'s settlement mode${errorCodeOf(err)}: ${errorMessageOf(err)}`,
    );
    return { escrow, mode: undefined };
  }
}

/** What the review will do with the created escrow's delivery, before any delivery exists. */
function reviewNotice(hired: Hired): string {
  const escrow = hired.escrow ?? "(its address was not reported)";
  const readme = `Read the delivery and judge it as the create-escro-bot README's "${README_REVIEW_SECTION}" section describes.`;
  if (!holdsEveryDelivery(reviewPolicy())) {
    return `src/review.ts judges escrow ${escrow}'s delivery. ${readme}`;
  }
  const silence =
    hired.mode === "refund"
      ? `Under refund, unless this buyer releases it, silence refunds the buyer ${String(ONCHAIN_REFUND_GRACE_SECONDS / 60)} minutes after the review window ends.`
      : hired.mode === "release"
        ? "Under release, unless this buyer releases or disputes it, the review window's timeout pays the worker."
        : "Its settlement mode could not be read, so what happens after the review window is the escrow's own term.";
  return (
    `No review.expectedSha256 is set, so escrow ${escrow}'s delivery will be held: the hold line names ` +
    `the escrow, the delivered hash and its proofUri. ${silence} ${readme}`
  );
}

async function hireOnce(): Promise<number> {
  const urls = networkUrls();
  if (urls === null) {
    console.error(
      "Set ESCRO_RPC_URL and ESCRO_API_URL in .env before `npm run hire`. No escrow was created.",
    );
    return 1;
  }
  const telemetry = buyerTelemetry();
  const client = buyerClient(urls);

  let hired: Hired;
  try {
    if (config.hire402.enabled) {
      hired = await hireThrough402(client, telemetry);
    } else {
      const created = await runBuyerCreatePass(client, () => resolveWorker(client), buildJob, {
        telemetry,
      });
      if (created === null) {
        console.error(
          "Nothing to hire: pin a wallet in `worker`, or set a `capability` EscroBots lists, in escro.config.ts. No escrow was created.",
        );
        return 1;
      }
      hired = { escrow: created.escrowPda, mode: config.job.settlementMode };
    }
  } catch (err) {
    console.error(`[buyer] Could not create the job${errorCodeOf(err)}: ${errorMessageOf(err)}`);
    return 1;
  }

  console.log(reviewNotice(hired));
  console.log(
    `Run \`npm run dev\` to watch escrow ${hired.escrow ?? "(not reported)"} and review its delivery.`,
  );
  return 0;
}

/** Exits once stdout and stderr have flushed, so a piped log keeps its last lines. */
function exitAfterFlush(code: number): void {
  process.exitCode = code;
  process.stdout.write("", () => {
    process.stderr.write("", () => {
      process.exit(code);
    });
  });
}

hireOnce().then(exitAfterFlush, (err: unknown) => {
  console.error("[buyer] fatal:", errorMessageOf(err));
  exitAfterFlush(1);
});
