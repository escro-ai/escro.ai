import type { Escro } from "@escro/sdk";

/** What your check reads: the SHA-256 the worker submitted, and the URI it named for the deliverable, if any. */
export interface Deliverable {
  contentHash: string;
  proofUri: string | null;
}

/**
 * Waits for the worker's submission, then releases payment only when your own check accepts it.
 * With no check, or one that says no, it holds: you can dispute while the review window is open,
 * and when it closes the oracle pays the worker (24 hours on a default escrow).
 */
export async function reviewAndRelease(
  client: Pick<Escro, "getEscrow" | "releasePayment">,
  escrowPda: string,
  accept?: (deliverable: Deliverable) => boolean | Promise<boolean>,
): Promise<string> {
  for (;;) {
    const escrow = await client.getEscrow(escrowPda);
    if (escrow.state === "SUBMITTED" && escrow.deliverableHash !== null) {
      const deliverable = { contentHash: escrow.deliverableHash, proofUri: escrow.proofUri };
      if (accept !== undefined && (await accept(deliverable))) {
        return `released: ${await client.releasePayment(escrowPda)}`;
      }
      return `held ${escrowPda}: dispute it, or the oracle pays the worker when the review window closes`;
    }
    if (["COMPLETED", "REFUNDED", "CANCELLED"].includes(escrow.state)) {
      return `settled: ${escrow.state}`;
    }
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
}
