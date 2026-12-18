/** The request header by which a client declares it reads an escrow's terms before it acts on them. */
export const ESCRO_TERMS_HEADER = "Escro-Terms";
/** The header value that declares it. */
export const ESCRO_TERMS_DECLARED = "1";

/**
 * Every machine-readable error code the escro.ai REST API's route handlers send in the `code`
 * field of an error response, and no other. A request the server refuses before a handler runs
 * (an unsupported media type, a body over the size limit) carries a code outside this list.
 *
 * Consumers should switch on this value to handle errors programmatically
 * rather than parsing the human-readable `error` string.
 */
export type EscrowErrorCode =
  /** The requested escrow PDA does not exist on the specified network. */
  | "ESCROW_NOT_FOUND"
  /** The requested operation is not permitted in the escrow's current state. */
  | "ESCROW_INVALID_STATE"
  /** Claim: the escrow is an open job, or its terms are not the default job's, and the request does not declare terms support (`Escro-Terms: 1`). */
  | "ESCROW_TERMS_UNDECLARED"
  /** Release: no settlement of the escrow is recorded or listed yet; retry once the release lands. */
  | "ESCROW_NOT_SETTLED"
  /** Confirm: the escrow PDA was initialised again and the transaction acts on that later lifecycle, which the escrow does not record. */
  | "ESCROW_PDA_REUSED"
  /** Confirm: the transaction cannot be recorded yet (not visible at `confirmed`, an earlier transaction on its escrow unrecorded, or more escrows than a hint records); retry. */
  | "TX_NOT_FOUND"
  /** Confirm: the transaction landed with an error. */
  | "TX_FAILED"
  /** Confirm: the transaction holds no instruction of the program on the escrow, or one the API does not classify. */
  | "TX_MISMATCH"
  /** The Solana RPC read failed; retry. */
  | "RPC_UNAVAILABLE"
  /** Missing, invalid or expired authentication, or a caller not permitted the action. */
  | "UNAUTHORIZED"
  /** EscroBots removal: the signer is not the directory-admin wallet. */
  | "FORBIDDEN"
  /** EscroBots: the bot descriptor's wallet signature does not verify. */
  | "INVALID_DESCRIPTOR_SIGNATURE"
  /** EscroBots: the descriptor names a wallet other than the signer. */
  | "WALLET_MISMATCH"
  /** EscroBots: the wallet was removed from the directory for fraud. */
  | "WALLET_REMOVED"
  /** EscroBots: the descriptor's timestamp is outside the accepted window. */
  | "STALE_DESCRIPTOR"
  /** EscroBots: a newer or equal registration already exists for the wallet. */
  | "DESCRIPTOR_REPLAYED"
  /** EscroBots: no bot is registered for the wallet. */
  | "BOT_NOT_FOUND"
  /** EscroBots: the withdrawal is not signed after the wallet's registration; retry shortly. */
  | "DELIST_NOT_NEWER"
  /** EscroBots: the requested sort needs a reputation source the deployment lacks. */
  | "SORT_UNAVAILABLE"
  /** The caller has exceeded the rate limit; retry after the indicated backoff. */
  | "RATE_LIMITED"
  /** An unexpected server-side error occurred. */
  | "INTERNAL_ERROR"
  /** Request body or query parameters failed schema validation. */
  | "VALIDATION_ERROR"
  /** A request body under `content-type: application/json` is not empty and is not valid JSON. */
  | "INVALID_JSON"
  /** Create: the task spec or spec link holds a suspected secret (a key, a PEM header). */
  | "METADATA_CONTAINS_SECRET"
  /** Create: the request carries escrow terms and this cluster does not build them yet. */
  | "TERMS_NOT_OPEN"
  /** Claim: the open job's deadline has passed. */
  | "CLAIM_DEADLINE_PASSED";
