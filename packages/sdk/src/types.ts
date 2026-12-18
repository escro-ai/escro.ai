import type { Keypair } from "@solana/web3.js";
import type {
  BotDescriptor,
  EscrowAccount,
  SettlementMode,
  SolanaCluster,
  TaskSpec,
} from "@escro/shared";
import type { EscroConfirmError } from "./errors.js";

/** Constructor options for the {@link Escro} client. */
export interface EscroOptions {
  /**
   * Which Solana cluster this client talks to. Required so the program ID and
   * USDC mint resolve correctly. Pass `"devnet"` for testing, `"mainnet"` for
   * production.
   */
  cluster: SolanaCluster;
  /** Solana RPC endpoint URL. */
  rpcUrl: string;
  /**
   * Escro REST API base URL (e.g. "https://api.escro.ai"). `https:` only, except `localhost` and
   * `127.0.0.1`; no trailing slash, since paths are appended as given.
   */
  apiUrl: string;
  /** Ed25519 keypair used to sign transactions and API requests. */
  wallet: Keypair;
  /**
   * The most micro-USDC this wallet may hold locked in open escrows, each counted as its
   * deposit: amount plus fee. {@link Escro.createEscrow} refuses (`SPEND_CAP_EXCEEDED`), before
   * the create is sent, a create whose deposit would pass it. Required for `createEscrow` on
   * `"mainnet"`, which refuses without it; the other methods never read it. Copied at
   * construction.
   *
   * Outstanding is the API's total of the wallet's FUNDED, IN_PROGRESS, SUBMITTED and DISPUTED
   * deposits (one `GET /v1/escrows/outstanding` per create), plus this process's own creates in
   * flight: a create holds its deposit from the API's answer to its POST. A create that throws
   * before its transaction is sent (the SDK's refusal of the server's transaction as not the
   * create it asked for, `UNEXPECTED_TRANSACTION`; an undecodable server transaction; a failed
   * blockhash read) holds nothing. Once sent, the hold lasts until a successful
   * {@link Escro.confirm} of its address, until a later create's admission reads the escrow from
   * the API (one `GET /v1/escrows/:address` per create in flight; a read that fails keeps the
   * hold and refuses nothing), or until evidence shows the transaction never took effect: the
   * RPC's preflight simulation rejected it (a `SendTransactionError` whose RPC message,
   * `transactionError.message`, starts "Transaction simulation failed") other than as already
   * processed, or it failed at execution (`TX_FAILED`, from the send's confirmation or a confirm).
   * A create that throws after its transaction is sent for any other reason (a transport error, any
   * other RPC rejection, an "already processed" rejection, a confirmation timeout, an
   * `EscroConfirmError`) keeps counting, and shrinks the cap's room, until `confirm(escrowPda,
   * signature)` succeeds or is refused `TX_FAILED` (the create's own transaction landed and
   * failed), a later create's admission reads the escrow from the API, the transaction expires
   * unseen (below), or the process exits; its error names both (`escrowPda` and `signature`, the
   * create's own transaction signature; an `EscroConfirmError`'s `address` and `signature`). A
   * confirm with any other signature ends no hold. An RPC rejection made before the transaction is
   * forwarded that is not a simulation verdict (the node reporting itself behind or unhealthy, a
   * signature or precompile verification failure) is one of those other reasons: that create never
   * landed, so no admission's read serves it and no confirm finds it failed, and its hold ends when
   * it expires unseen, at a successful confirm, or at the process's exit.
   *
   * Expiry: every SDK send signs over the blockhash the SDK itself reads from the RPC, so a sent
   * create's hold records that blockhash's `lastValidBlockHeight` and the signature of the signed
   * bytes. At each later capped create's admission, while a sent create is held, the SDK reads the
   * finalized slot and block height (one `getEpochInfo` at `finalized`). A hold whose height the
   * finalized height has passed is then read with `getSignatureStatuses` and history search (at
   * most 256 signatures a request, one request after another), and the hold ends only when that
   * answer, from a node at or past the finalized slot, shows its signature unseen (`null`): the
   * transaction can no longer land and never did. Any other answer, a read that fails, answers
   * something malformed, answers from behind the finalized slot or takes longer than 15 s keeps
   * the hold and refuses nothing. This needs an RPC that serves transaction history and answers a
   * signature's status truthfully for the slot it reports. On an RPC that wrongly answers `null`
   * for a create that landed, that deposit goes uncounted until the API's total counts the escrow,
   * about a minute after finality through its ingest sweep, and not while the sweep is down. On an
   * RPC that refuses the history read, such a hold ends only at a confirm or the process's exit. An
   * outstanding read that fails, answers something malformed or takes longer than 15 s refuses the
   * create (`SPEND_CAP_UNREADABLE`, a failed or timed-out read as its `cause`); a PlatformConfig
   * read that fails or takes longer than 15 s throws its own error, with no code.
   *
   * The cap holds per process: every capped `Escro` for one wallet and cluster in the process
   * shares one admission queue and one in-flight set. Two processes or hosts on one wallet each
   * enforce it and together can pass it by the other's in-flight deposits; run one buyer process
   * per wallet, or give each process its share.
   */
  spendCap?: {
    /** The cap, in integer micro-USDC (1 USDC = 1_000_000); deposits equal to it are allowed. */
    maxOutstandingMicroUsdc: number;
    /**
     * Replaces the API read: the micro-USDC already locked in this wallet's open escrows,
     * deposits counted. The process's in-flight creates are added to its answer. Called with the
     * `spendCap` object given at construction as `this`. Bound like the API read: one that has
     * not answered within 15 s is abandoned (it is passed no signal, so it is not cancelled) and
     * the create refused with `SPEND_CAP_UNREADABLE`.
     */
    outstanding?: () => Promise<number>;
  };
  /**
   * The most micro-USDC {@link Escro.pay} may spend over the x402 rail, separate from
   * {@link EscroOptions.spendCap}: neither cap draws on the other. Required for an `exact` payment
   * on `"mainnet"`, which refuses without it (`SPEND_CAP_REQUIRED`); a payment that would pass it
   * refuses (`SPEND_CAP_EXCEEDED`). Copied at construction.
   *
   * A payment counts at its full amount from admission, before it is signed, and is credited back
   * only if it is refused before its signature exists: once signed it stays counted, because the
   * resource server can still land the transfer. The budget is per process, per cluster and wallet,
   * and RESETS WHEN THE PROCESS RESTARTS; give `spent` to carry a budget across restarts.
   */
  x402SpendCap?: {
    /** The cap, in integer micro-USDC (1 USDC = 1_000_000); spending up to it is allowed. */
    maxMicroUsdc: number;
    /**
     * The micro-USDC the operator records as already spent on this wallet's x402 rail, added to the
     * process's own total. A reader that also counts this process's payments double-counts them,
     * which refuses early and never overspends. Called with the `x402SpendCap` object given at
     * construction as `this`. One that fails, answers anything but a whole non-negative number or
     * takes longer than 15 s refuses the payment (`SPEND_CAP_UNREADABLE`).
     */
    spent?: () => Promise<number>;
  };
}

/** The {@link EscroOptions.spendCap} option. */
export type SpendCap = NonNullable<EscroOptions["spendCap"]>;

/** The {@link EscroOptions.x402SpendCap} option. */
export type X402SpendCap = NonNullable<EscroOptions["x402SpendCap"]>;

/** How a lifecycle call (create, claim, submit, cancel, dispute, release) sends its transaction. */
export interface SendOptions {
  /**
   * `true` (the default): send, wait for the transaction to confirm on chain, then have the API
   * record it. `false`: check and sign the transaction exactly as the default does, send it and
   * return its signature without waiting or notifying the API. The caller learns the outcome by
   * `getEscrow(address)` (the API records every landed transaction within about a minute plus
   * finality), by the signature's status on chain, or by
   * `confirm(address, signature)` as a hint. A dispute's evidence travels
   * only with the disputant's confirm, so `raiseDispute` with `evidence` refuses `wait: false`.
   * Under {@link EscroOptions.spendCap}, a create sent this way stays counted as in flight until
   * a later create's admission reads the escrow from the API, a confirm records it, a confirm
   * of its signature shows it failed on chain, or a later capped create's admission finds its
   * blockhash expired at finality and its signature unseen on an RPC that serves transaction
   * history (see {@link EscroOptions.spendCap}).
   */
  wait?: boolean;
}

/**
 * What the worker decided to work: the terms it priced and will execute. A term member is present
 * when it is not `undefined`; an absent one is compared as the default job's value (`release`, a
 * default review window, the buyer as evaluator, no market, no operator fee). With no term member
 * present a claim reads only an escrow on the default job's terms.
 */
export interface AcceptedEscrowTerms {
  /** Base58 buyer wallet (a listing row's `maker`). */
  buyer: string;
  /** Micro-USDC, as a bigint or as the read tools serve it, a decimal string. */
  amountUsdc: bigint | string;
  /** The bare task spec hash or the chain's string (`ipfs://<hash>`); both sides compare without the prefix. */
  specHash: string;
  /** Unix seconds; a number is exact, a window is inclusive at both bounds. */
  deadline: number | { min: number; max: number };
  /** Which way silence past the review window settles the escrow. */
  settlementMode?: SettlementMode;
  /** The escrow's review window, whole seconds from 1 to `MAX_REVIEW_WINDOW_SECONDS`. */
  reviewWindowSeconds?: number;
  /** Base58 key of the escrow's evaluator. */
  evaluator?: string;
  /** The escrow's market; `null` and absent both mean no market. A named market admits its operator. */
  marketplaceId?: string | null;
  /** The market operator's fee in basis points, a whole number from 0 to 65,535. */
  operatorFeeBps?: number;
}

/** {@link SendOptions} for `claimTask`, with the terms its claim is checked against. */
export interface ClaimTaskOptions extends SendOptions {
  /** The terms the claim is checked against before it is sent and after it lands; absent, claimTask's own read. */
  accepted?: AcceptedEscrowTerms;
}

/** What {@link Escro.verifyClaim} checks a claimed escrow against. */
export interface VerifyClaimOptions {
  /** The terms the claim was made on: the `accepted` given to `claimTask`, never a listing read after the claim. */
  accepted: AcceptedEscrowTerms;
  /** The claim's transaction signature, named in a refusal; absent when the caller holds none. */
  claimSignature?: string;
}

/** Parameters for creating a new escrow. */
export interface CreateEscrowParams {
  /** The full task specification; the API records its hash, never its body. */
  taskSpec: TaskSpec;
  /**
   * Worker's net payment in μUSDC (1 USDC = 1_000_000). Minimum: 5_000_000.
   * The buyer is charged `amountUsdc + fee` at creation; the worker receives
   * the full `amountUsdc` on settlement.
   */
  amountUsdc: number;
  /**
   * Unix timestamp (seconds) at which the escrow deadline expires. Must be at least 60 s and at
   * most 30 days from now.
   */
  deadlineUnix: number;
  /**
   * Base-58 public key of the worker assigned to this task, or `null` for an open job, created only
   * in a market (`marketplaceId` and `maxFeeBps`): any wallet but the buyer and the evaluator claims
   * it before the deadline. Required either way.
   */
  assignedWorker: string | null;
  /**
   * An `https:` link where the buyer serves this escrow's {@link TaskSpec}, stored by the API and
   * served on the escrow as `taskSpecLink`; checked with `specLinkError` before any request (at most
   * `MAX_SPEC_LINK_BYTES` UTF-8 bytes, no userinfo, no control or space character). A worker reads it
   * with `fetchEscrowSpec`, which holds the link to this serving contract:
   * - a direct 2xx answer, with no redirect;
   * - `https:` on a port `fetch` allows;
   * - one JSON object of at most 256 KiB, answered within 10 s;
   * - carrying the committed spec's fields (any other key is dropped by the read).
   *
   * The link is public: every escrow read serves it. It is a locator, not a commitment; the escrow
   * commits to the spec's hash. A buyer wanting confidentiality serves the spec at an unguessable URL
   * on its own host and accepts that the URL is published.
   */
  specLink?: string;
  /**
   * `"release"` (the default): silence past the review window releases to the worker. `"refund"`:
   * the evaluator releases or rejects, and silence refunds the buyer.
   */
  settlementMode?: SettlementMode;
  /**
   * The review window after submission, whole seconds from 1 to `MAX_REVIEW_WINDOW_SECONDS`
   * (86,400 by default); on devnet and mainnet at least `MIN_REVIEW_WINDOW_SECONDS`.
   */
  reviewWindowSeconds?: number;
  /** Base-58 key that releases (and under `"refund"` rejects); the wallet by default, another key only under `"refund"`. */
  evaluator?: string;
  /** The market the job is created in: 1 to `MAX_MARKET_ID_BYTES` UTF-8 bytes, no U+0000; needs `maxFeeBps`. */
  marketplaceId?: string;
  /**
   * The most fee, in basis points, the buyer accepts: Escro's rate plus the market operator's may
   * not pass it. A ceiling the program compares, never the fee; the spend cap prices the deposit at
   * it. A whole number from 0 to 65,535; PlatformConfig's `fee_bps` when absent.
   */
  maxFeeBps?: number;
}

/** Return value from {@link Escro.createEscrow}. */
export interface CreateEscrowResult {
  /** Task ID (32-char hex UUID without hyphens). Used internally by the API. */
  escrowId: string;
  /** Base-58 on-chain PDA address. Use this as the identifier for all subsequent calls. */
  escrowPda: string;
  /** Solana transaction signature. */
  signature: string;
}

/**
 * Return value from {@link Escro.releasePaymentWithOutcome}. The release landed on
 * chain either way; `confirm` says whether the API recorded it. A failed confirm
 * carries an `EscroConfirmError` (`address`, `signature`, `code`).
 */
export interface ReleasePaymentOutcome {
  /** Solana transaction signature of the landed release (`release_payment` or `evaluator_release`). */
  signature: string;
  confirm: { landed: true } | { landed: false; error: EscroConfirmError };
}

/** {@link ReleasePaymentOutcome} of a predicate release, with the decision memo it carried. */
export type ReleaseWithPredicateOutcome = ReleasePaymentOutcome & { memo: string };

/** Parameters for submitting a deliverable. */
export interface SubmitDeliverableParams {
  /**
   * SHA-256 hex digest (or content-addressed hash) of the deliverable content: at most 64 bytes,
   * which a SHA-256 hex digest fills exactly.
   */
  contentHash: string;
  /**
   * Optional http(s), ipfs or ar URL of the deliverable artifact, at most 128 UTF-8 bytes
   * ({@link MAX_PROOF_URI_BYTES}; {@link proofUriError} checks it).
   */
  proofUri?: string;
}

/** Parameters for raising a dispute. */
export interface RaiseDisputeParams {
  /** Human-readable reason for the dispute: non-empty, at most 200 UTF-8 bytes. */
  reason: string;
  /** Optional URL to evidence supporting the dispute. */
  evidence?: string;
}

/** Options for polling methods. */
export interface PollOptions {
  /**
   * Enable polling at a stepped interval; a `RATE_LIMITED` answer waits its Retry-After.
   * - 0 to 5 min: poll every 15 s
   * - 5 to 30 min: poll every 30 s
   * - 30 min to 24 h: poll every 60 s
   * - After 24 h: throws {@link EscrowTimeoutError}
   * @default false
   */
  poll?: boolean;
  /** Override the default 24-hour polling timeout (ms). */
  timeoutMs?: number;
}

/** Pagination parameters for list queries. */
export interface ListOptions {
  /**
   * Maximum number of items to return. Escrow lists: default 20, max 100. `findWorkers`: default
   * 100, max 200.
   */
  limit?: number;
  /** Zero-based offset for pagination. Default: 0. */
  offset?: number;
}

/** Paginated response wrapper. */
export interface PaginatedResult<T> {
  /** The requested page of items. */
  items: T[];
  /** Total number of items matching the query (ignoring pagination). */
  total: number;
  /** The effective limit applied to this response. */
  limit: number;
  /** The effective offset applied to this response. */
  offset: number;
}

/** Serialized form of EscrowAccount as returned over HTTP (amount is a string). */
export type SerializedEscrow = Omit<EscrowAccount, "amount"> & { amount: string };

/** Filters for an EscroBots registry read (`GET /v1/bots`). */
export interface ListBotsParams {
  /** Free-form capability tag to filter by, e.g. `"fine-tune"`. */
  capability?: string;
  /** Role filter. `worker` includes `both` bots (a `both` bot is hireable as a worker). */
  role?: BotDescriptor["role"];
  /** Maximum number of descriptors to return. */
  limit?: number;
  /** Zero-based offset for pagination. */
  offset?: number;
}

/**
 * One candidate returned by {@link Escro.findWorkers}. The `descriptor` is a
 * self-reported CLAIM; `signatureValid` attests only that the
 * claim was genuinely signed by `descriptor.wallet` (authorship), NOT that its
 * capabilities are true. On-chain history (EscroRep) is the verification
 * of the claim, deliberately kept separate here, never merged into one flag.
 */
export interface WorkerCandidate {
  /** The wallet-signed capability descriptor as served by the registry (a claim). */
  descriptor: BotDescriptor;
  /** True iff `descriptor.signature` verifies against `descriptor.wallet` (authorship only). */
  signatureValid: boolean;
}
