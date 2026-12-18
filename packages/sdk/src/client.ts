import { Connection, PublicKey, SendTransactionError, type EpochInfo } from "@solana/web3.js";
import bs58 from "bs58";
import {
  DEVNET_GENESIS_HASH,
  MAINNET_GENESIS_HASH,
  MIN_REVIEW_WINDOW_SECONDS,
  computeTaskSpecHash,
  disputeReasonError,
  escrowFee,
  escrowTermsOpen,
  getCaip2Network,
  isSafeUrl,
  proofUriError,
  specLinkError,
  verifyBotDescriptorSignature,
} from "@escro/shared";
import type {
  EscrowAccount,
  EscrowErrorCode,
  EscrowState,
  ProtocolStats,
  SolanaCluster,
} from "@escro/shared";
import { isCanonicalPubkey } from "@escro/shared/solana";
import type { ServedWalletReputation } from "./reputation-types.js";
import type {
  ClaimTaskOptions,
  CreateEscrowParams,
  CreateEscrowResult,
  EscroOptions,
  ListOptions,
  PaginatedResult,
  PollOptions,
  RaiseDisputeParams,
  ReleasePaymentOutcome,
  ReleaseWithPredicateOutcome,
  SendOptions,
  SpendCap,
  SubmitDeliverableParams,
  VerifyClaimOptions,
  WorkerCandidate,
  X402SpendCap,
} from "./types.js";
import { ApiClient } from "./api.js";
import {
  ClaimBindingError,
  EscroConfirmError,
  EscroError,
  EscrowNotFoundError,
  attachToError,
} from "./errors.js";
import { EscrowPaymentRouter } from "./payments.js";
import type { PayParams, PaymentResult, PaymentRouter } from "./payments.js";
import { pollUntil } from "./poll.js";
import { assertPublicKey } from "./public-key.js";
import { SPEC_DELIVERED } from "./x402/fund.js";
import { payOver402 } from "./x402/pay.js";
import {
  SPEND_CAP_ERROR_CODES,
  admit,
  assertWithinSpendCap,
  boundedRead,
  dropFailed,
  dropPending,
  isMicroUsdc,
  outstandingFromAnswer,
  pendingMicroUsdc,
  SIGNATURE_STATUS_CHUNK,
  recordSent,
  walletLedger,
  type WalletLedger,
} from "./spend-cap.js";
import {
  assertCreateTerms,
  createTermsOf,
  isTermedCreate,
  termsRecorded,
  type CreateTerms,
  buildEvaluatorReleaseTx,
  buildRejectDeliverableTx,
  buildReleasePaymentTx,
  escrowTermsTable,
  fetchPlatformConfig,
  operatorTokenAccount,
  resolveProgramId,
  signAndSend,
  type ExpectedTransaction,
  type SentTransaction,
} from "./solana.js";
import {
  ChainReadError,
  acceptedTermsOf,
  assertAcceptedTerms,
  assertClaimable,
  decodeEscrowAccountTerms,
  namesAcceptedTerm,
  readEscrowAccountTerms,
  readOpenEscrowAccount,
  verifyClaimedEscrow,
  type ClaimCheckField,
  type DecodedEscrowAccount,
  type EscrowAccountRead,
} from "./chain-read.js";
import { predicateMemo, type DecisionJob, type PredicateResult } from "./predicates/index.js";

// Names no value of the create: process warnings reach logs.
const NO_SPEC_LINK_WARNING =
  "createEscrow without specLink: the escrow carries only the spec's hash, so a worker cannot read the spec unless the buyer delivers it some other way. Pass specLink, an https: URL serving the spec.";
const NO_SPEC_LINK_CODE = "ESCRO_NO_SPEC_LINK";

// How long {@link Escro.confirm} keeps retrying a not-yet-visible transaction.
const CONFIRM_WINDOW_MS = 30_000;
const CONFIRM_FIRST_DELAY_MS = 500;
const CONFIRM_MAX_DELAY_MS = 4_000;
// Codes worth retrying: the transaction is not visible yet, the RPC failed, a
// gateway answered without a server code (502/503/504 from the load balancer),
// or a rate limit (confirm is idempotent).
const RETRYABLE_CONFIRM_CODES = [
  "TX_NOT_FOUND",
  "RPC_UNAVAILABLE",
  "HTTP_502",
  "HTTP_503",
  "HTTP_504",
  "RATE_LIMITED",
  "HTTP_429",
] as const;

function isRetryableConfirmCode(code: string): boolean {
  return (RETRYABLE_CONFIRM_CODES as readonly string[]).includes(code);
}

// A release the API's RPC cannot yet see as settled is refused, retryable.
function isRetryableReleaseCode(code: string): boolean {
  return code === ("ESCROW_NOT_SETTLED" satisfies EscrowErrorCode) || isRetryableConfirmCode(code);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Evidence that a sent create never took effect on chain, so its deposit is not in flight: the
// RPC's preflight simulation refused it for a reason other than its having been processed
// already, or it landed and failed at execution. Anything else after the send (a transport
// error, a confirmation timeout, "already processed", a JSON-RPC error that is not a simulation
// failure, which web3.js raises as the same SendTransactionError) may have landed, so the
// deposit stays counted.
const SIMULATION_FAILED_PREFIX = "Transaction simulation failed";

function neverLanded(err: unknown): boolean {
  if (err instanceof SendTransactionError) {
    const message = err.transactionError.message;
    return message.startsWith(SIMULATION_FAILED_PREFIX) && !/already been processed/i.test(message);
  }
  return err instanceof EscroError && err.code === ("TX_FAILED" satisfies EscrowErrorCode);
}

// A transaction signature as web3.js prints it: base-58, at most 88 characters, 64 bytes.
function isTransactionSignature(value: unknown): value is string {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{1,88}$/.test(value)) return false;
  return bs58.decode(value).length === 64;
}

interface CreatePosted {
  escrowId: string;
  escrowPda: string;
  unsignedTx: string;
  // Set for a termed create: the terms its transaction must carry.
  terms?: CreateTerms;
}

// A create that is not termed names its worker.
function workerOf(params: CreateEscrowParams, escrowPda: string): string {
  if (params.assignedWorker === null) {
    throw new Error(`The create of escrow ${escrowPda} has no worker and no terms`);
  }
  return params.assignedWorker;
}

// The escrows each wallet's claims were refused on definitively, per cluster, shared by every
// `Escro` in the process as the spend-cap ledgers are: address to the latest refusal's field. A
// re-check with other terms or another signature must not turn a definitive refusal into a pass.
const claimRefusals = new Map<string, Map<string, ClaimCheckField>>();

function claimRefusalsOf(cluster: SolanaCluster, wallet: string): Map<string, ClaimCheckField> {
  const key = `${cluster}:${wallet}`;
  let refused = claimRefusals.get(key);
  if (refused === undefined) {
    refused = new Map();
    claimRefusals.set(key, refused);
  }
  return refused;
}

// Keeps a definitive refusal of a post-claim check on `address`; anything else is left alone.
function keepClaimRefusal(
  refused: Map<string, ClaimCheckField>,
  address: string,
  err: unknown,
): void {
  if (err instanceof ClaimBindingError && !err.retryable) refused.set(address, err.field);
}

export class Escro {
  private readonly connection: Connection;
  private readonly api: ApiClient;
  private readonly options: EscroOptions;
  private readonly cluster: SolanaCluster;
  private readonly router: PaymentRouter = new EscrowPaymentRouter();
  private readonly spendCap: Readonly<SpendCap> | undefined;
  private readonly x402SpendCap: Readonly<X402SpendCap> | undefined;
  private warnedNoSpecLink = false;
  // The RPC's genesis hash, kept once read: it names the cluster a termed create is gated by.
  private genesisHash: string | undefined;

  constructor(options: EscroOptions) {
    const cap = options.spendCap;
    if (cap !== undefined && !isMicroUsdc(cap.maxOutstandingMicroUsdc)) {
      throw new EscroError(
        `spendCap.maxOutstandingMicroUsdc must be a whole, non-negative micro-USDC amount: ${String(cap.maxOutstandingMicroUsdc)}`,
        "VALIDATION_ERROR",
      );
    }
    this.spendCap =
      cap === undefined
        ? undefined
        : Object.freeze({
            maxOutstandingMicroUsdc: cap.maxOutstandingMicroUsdc,
            ...(cap.outstanding !== undefined && { outstanding: cap.outstanding.bind(cap) }),
          });
    const x402Cap = options.x402SpendCap;
    if (x402Cap !== undefined && !isMicroUsdc(x402Cap.maxMicroUsdc)) {
      throw new EscroError(
        `x402SpendCap.maxMicroUsdc must be a whole, non-negative micro-USDC amount: ${String(x402Cap.maxMicroUsdc)}`,
        "VALIDATION_ERROR",
      );
    }
    this.x402SpendCap =
      x402Cap === undefined
        ? undefined
        : Object.freeze({
            maxMicroUsdc: x402Cap.maxMicroUsdc,
            ...(x402Cap.spent !== undefined && { spent: x402Cap.spent.bind(x402Cap) }),
          });
    this.options = options;
    this.cluster = options.cluster;
    this.connection = new Connection(options.rpcUrl, "confirmed");
    this.api = new ApiClient(options.apiUrl, options.wallet);
  }

  /**
   * Create a new escrow: registers with the API, signs and submits the
   * on-chain `create_escrow` transaction, then confirms it with the API.
   * Before any request it refuses (`VALIDATION_ERROR`) an `assignedWorker` that is neither a
   * base-58 public key nor `null` or an `amountUsdc` that is not a positive whole number and, on
   * `"mainnet"`, a client constructed without the `spendCap` option (`SPEND_CAP_REQUIRED`).
   *
   * A create is termed when `assignedWorker` is `null` (an open job) or any of its terms (the
   * settlement mode, review window, evaluator, market or fee ceiling) is given; a create that is
   * not termed is exactly the create above. An open job is created only in a market. A termed
   * create signs `create_escrow_with_terms`. Before any read or request it refuses
   * (`VALIDATION_ERROR`) an `assignedWorker` of `null` that names no market, a term out of bounds
   * or of the wrong type, a term given as `null`, a market without `maxFeeBps`, another
   * `evaluator` than the wallet under `"release"`, the wallet as `assignedWorker`, and the
   * `evaluator` as `assignedWorker`. It
   * then reads the RPC's genesis hash once per client (`RPC_UNAVAILABLE` when that read fails); on
   * devnet's or mainnet's genesis a `reviewWindowSeconds` below `MIN_REVIEW_WINDOW_SECONDS` is
   * `VALIDATION_ERROR`, and a cluster whose terms are not open yet (`ESCROW_TERMS_OPEN`) is
   * `TERMS_NOT_OPEN`, before any request. It always sends `maxFeeBps`, the caller's or
   * PlatformConfig's `fee_bps`, and the spend cap holds the deposit at that ceiling. An answer that
   * does not echo the terms asked for (an API that predates them) is `TERMS_NOT_RECORDED`, and its
   * transaction is checked field by field against the caller's terms before it is signed.
   * With a `spendCap` it refuses (`SPEND_CAP_EXCEEDED`), before the create is sent, a create
   * whose deposit would pass the cap; see {@link EscroOptions.spendCap}. With
   * `{ wait: false }` it returns once the create is sent; see {@link SendOptions.wait}. The
   * transaction is signed over the blockhash the SDK reads, and a sent create's hold also ends
   * once that blockhash has expired at finality with the signature unseen; see
   * {@link EscroOptions.spendCap}.
   * The first create on a client that names no `specLink` and passes the checks made before any
   * request emits a Node warning with code `ESCRO_NO_SPEC_LINK` before its first request: the
   * escrow carries only the spec's hash, so a worker cannot read the spec unless the buyer
   * delivers it another way.
   * An error thrown after the transaction was handed to the RPC, unless it shows the transaction
   * never took effect, is the original error with two own string properties set, `escrowPda` and
   * `signature`: the create may have landed, and those name it. A rejection that is not an `Error`
   * becomes a new `Error` carrying the two properties, with the original value as its `cause`.
   * That holds for a failure of the send; a failure of the confirm step is an
   * {@link EscroConfirmError}, which names the escrow as `address`, not `escrowPda`.
   *
   * @returns `{ escrowId, escrowPda, signature }`; use `escrowPda` for all subsequent calls.
   */
  async createEscrow(
    params: CreateEscrowParams,
    options?: SendOptions,
  ): Promise<CreateEscrowResult> {
    const wait = options?.wait ?? true;
    if (params.assignedWorker !== null && !isCanonicalPubkey(params.assignedWorker)) {
      throw new EscroError(
        `assignedWorker must be a base-58 public key: ${JSON.stringify(params.assignedWorker)}`,
        "VALIDATION_ERROR",
      );
    }
    if (!Number.isSafeInteger(params.amountUsdc) || params.amountUsdc <= 0) {
      throw new EscroError(
        `amountUsdc must be a positive whole micro-USDC amount: ${String(params.amountUsdc)}`,
        "VALIDATION_ERROR",
      );
    }
    if (params.specLink !== undefined) {
      const linkError = specLinkError(params.specLink);
      if (linkError !== null) throw new EscroError(linkError, "VALIDATION_ERROR");
    }
    const wallet = this.options.wallet.publicKey.toBase58();
    const termed = isTermedCreate(params);
    if (termed) assertCreateTerms(params, wallet);
    const cap = this.spendCap;
    if (cap === undefined && this.cluster === "mainnet") {
      throw new EscroError(
        "createEscrow on mainnet needs a spend cap: construct Escro with the spendCap option.",
        SPEND_CAP_ERROR_CODES.required,
      );
    }
    if (termed) await this.assertTermsOpen(params);
    if (params.specLink === undefined && !this.warnedNoSpecLink && !(SPEC_DELIVERED in params)) {
      this.warnedNoSpecLink = true;
      process.emitWarning(NO_SPEC_LINK_WARNING, { code: NO_SPEC_LINK_CODE });
    }
    const { escrowId, escrowPda, unsignedTx, terms } =
      cap === undefined
        ? await this.postCreate(params, wallet, termed ? await this.feeCeiling(params) : undefined)
        : await this.admitCreate(cap, wallet, params, termed);
    // Set once the transaction is handed to the RPC: a failure before then holds nothing.
    let sent = false as boolean;
    let signature: string;
    try {
      const body = {
        escrowPda,
        taskId: escrowId,
        amount: BigInt(params.amountUsdc),
        deadline: BigInt(params.deadlineUnix),
        specHash: computeTaskSpecHash(params.taskSpec),
      };
      const expected: ExpectedTransaction =
        terms !== undefined
          ? { name: "create_escrow_with_terms", ...body, ...terms }
          : { name: "create_escrow", ...body, assignedWorker: workerOf(params, escrowPda) };
      signature = await this.send(
        unsignedTx,
        expected,
        (tx) => {
          sent = true;
          // The signed bytes' own signature and blockhash expiry, on every path past the hand-off:
          // a TX_FAILED confirm of this signature ends the hold, and so does its expiry unseen.
          recordSent(this.cluster, wallet, escrowPda, tx.signature, tx.lastValidBlockHeight);
        },
        wait,
      );
    } catch (err) {
      if (!sent || neverLanded(err)) dropPending(this.cluster, wallet, escrowPda);
      else attachToError(err, "escrowPda", escrowPda);
      throw err;
    }
    if (wait) await this.confirm(escrowPda, signature);
    return { escrowId, escrowPda, signature };
  }

  // The cluster's gate for a termed create, by the RPC's genesis: the review window's minimum on a
  // named cluster, then the cluster's entry in the terms table.
  private async assertTermsOpen(params: CreateEscrowParams): Promise<void> {
    const genesis = await this.readGenesisHash();
    const named = genesis === DEVNET_GENESIS_HASH || genesis === MAINNET_GENESIS_HASH;
    const window = params.reviewWindowSeconds;
    if (named && window !== undefined && window < MIN_REVIEW_WINDOW_SECONDS) {
      throw new EscroError(
        `reviewWindowSeconds must be at least ${String(MIN_REVIEW_WINDOW_SECONDS)} on this cluster`,
        "VALIDATION_ERROR",
      );
    }
    if (!escrowTermsOpen(genesis, escrowTermsTable())) {
      throw new EscroError(
        "Escrow terms are not open on this cluster yet: create without terms, naming an assignedWorker",
        "TERMS_NOT_OPEN",
      );
    }
  }

  private async readGenesisHash(): Promise<string> {
    if (this.genesisHash !== undefined) return this.genesisHash;
    let hash: string;
    try {
      hash = await boundedRead("The genesis hash read", () => this.connection.getGenesisHash());
    } catch (err) {
      throw new EscroError(
        "The RPC's genesis hash could not be read, so the cluster's terms are unknown; nothing was requested",
        "RPC_UNAVAILABLE",
        undefined,
        { cause: err },
      );
    }
    this.genesisHash = hash;
    return hash;
  }

  // The fee ceiling an uncapped termed create sends: the caller's, else PlatformConfig's fee_bps.
  private async feeCeiling(params: CreateEscrowParams): Promise<number> {
    if (params.maxFeeBps !== undefined) return params.maxFeeBps;
    return (
      await boundedRead("The PlatformConfig read", () =>
        fetchPlatformConfig(this.connection, this.cluster),
      )
    ).feeBps;
  }

  // The create's POST. For a termed create (`ceiling` given) it sends the ceiling and refuses an
  // answer that does not echo the terms asked for, before anything is signed or held.
  private async postCreate(
    params: CreateEscrowParams,
    wallet: string,
    ceiling: number | undefined,
  ): Promise<CreatePosted> {
    if (ceiling === undefined) {
      const { escrowId, escrowPda, unsignedTx } = await this.api.createEscrow(params);
      return { escrowId, escrowPda, unsignedTx };
    }
    const terms = createTermsOf(params, wallet, ceiling);
    const {
      escrowId,
      escrowPda,
      unsignedTx,
      terms: served,
    } = await this.api.createEscrow({
      ...params,
      maxFeeBps: ceiling,
    });
    if (!termsRecorded(served, terms)) {
      throw new EscroError(
        `The API did not record the terms sent with escrow ${escrowPda}; nothing was signed`,
        "TERMS_NOT_RECORDED",
      );
    }
    return { escrowId, escrowPda, unsignedTx, terms };
  }

  /**
   * Release payment to the worker. The wallet in the constructor must be the escrow's evaluator.
   * Reads the escrow's account from chain at `confirmed` (any readable version): the worker, buyer,
   * evaluator and any market operator come from it, never from the API's row. The buyer that is its
   * own escrow's evaluator signs `release_payment`; an evaluator that is not the buyer signs
   * `evaluator_release`; anyone else, the buyer of an escrow naming another evaluator included, is
   * refused `NOT_EVALUATOR` before anything is built, signed or sent. An escrow with an operator fee
   * pays the operator's part to the operator's canonical token account, appended last. No account is
   * a {@link ChainReadError} `CHAIN_ESCROW_NOT_FOUND`, another owner's or undecodable bytes
   * `CHAIN_ACCOUNT_INVALID`; no assigned worker an {@link EscrowNotFoundError}.
   * Builds and submits the release on-chain FIRST (the chain is the
   * source of truth), then has the API record it, retrying as
   * {@link Escro.releasePaymentWithOutcome} does. Use that method to see whether the
   * API recorded the release. With `{ wait: false }` it returns once the release is sent and
   * asks the API to record nothing; see {@link SendOptions.wait}.
   *
   * @returns Solana transaction signature.
   */
  async releasePayment(address: string, options?: SendOptions): Promise<string> {
    if (options?.wait === false) return this.sendRelease(address, false);
    const { signature } = await this.releasePaymentWithOutcome(address);
    return signature;
  }

  /**
   * {@link Escro.releasePayment}, reporting whether the API recorded the release.
   * `ESCROW_NOT_SETTLED` (the API's RPC does not yet show the escrow closed), the codes
   * {@link Escro.confirm} retries and a network failure are retried for about 30 s. A
   * failed record never throws: the release already landed, so the signature is returned
   * with `confirm.landed: false` and an `EscroConfirmError` (the API's code, or
   * `NETWORK_ERROR` when the last call never reached it). A release that failed at
   * execution on chain throws an {@link EscroError} with code `TX_FAILED`, and the API is
   * never asked to record it.
   *
   * @returns `{ signature, confirm }`.
   */
  async releasePaymentWithOutcome(address: string): Promise<ReleasePaymentOutcome> {
    return this.release(address);
  }

  /**
   * Release payment on a passing predicate result, with its decision memo
   * (`escro:predicate:<name>:pass:<record hash>`) as one SPL Memo instruction, last, in the
   * release {@link Escro.releasePayment} builds for the wallet (`release_payment` or
   * `evaluator_release`; `NOT_EVALUATOR` for a wallet that is not the escrow's evaluator). Before anything is signed it refuses, with an
   * {@link EscroError}, an `address` that is not a base-58 public key (`VALIDATION_ERROR`, before
   * any read), then a result whose decision is not `pass` (`PREDICATE_NOT_PASSED`), a record the
   * extension refuses, a record with no `job` included (`PREDICATE_RECORD`), then a record whose
   * `job` names another network (`PREDICATE_NETWORK_MISMATCH`), another program
   * (`PREDICATE_PROGRAM_MISMATCH`) or another escrow (`PREDICATE_JOB_MISMATCH`) than this
   * client's cluster and `address`, all before any read; and, from the escrow's account read on
   * chain, an escrow that is not on chain, not owned by the Escro program, not SUBMITTED, or whose
   * committed `deliverable_hash` is not the record's `deliverableHash`
   * (`PREDICATE_DELIVERABLE_MISMATCH`). The memo is computed from `result.record`, never taken
   * from `result.memo`. The release then runs and is recorded as
   * {@link Escro.releasePaymentWithOutcome} does.
   *
   * @returns `{ signature, confirm, memo }`.
   */
  async releaseWithPredicate(
    address: string,
    result: PredicateResult,
  ): Promise<ReleaseWithPredicateOutcome> {
    assertPublicKey("address", address);
    const { record } = result;
    if (record.decision !== "pass") {
      throw new EscroError(
        `The predicate decided ${record.decision} for escrow ${address}; nothing is released`,
        "PREDICATE_NOT_PASSED",
      );
    }
    const memo = predicateMemo(record);
    this.assertOwnJob(address, record.job);
    const read = await this.assertCommitted(address, record.deliverableHash);
    return { ...(await this.release(address, memo, read)), memo };
  }

  // A record decides one job: a record for another network, program or escrow is a replay.
  private assertOwnJob(address: string, job: DecisionJob): void {
    const refuse = (member: string, own: string, named: string, code: string): void => {
      if (named !== own) {
        throw new EscroError(
          `The record's job.${member} ${named} is not ${own}, the ${member} of escrow ${address} on this client; nothing is released`,
          code,
        );
      }
    };
    refuse("network", getCaip2Network(this.cluster), job.network, "PREDICATE_NETWORK_MISMATCH");
    refuse(
      "program",
      resolveProgramId(this.cluster).toBase58(),
      job.program,
      "PREDICATE_PROGRAM_MISMATCH",
    );
    refuse("id", address, job.id, "PREDICATE_JOB_MISMATCH");
  }

  // The escrow's own account, read from chain at any readable version: SUBMITTED, and committing
  // exactly `deliverableHash`. Returns the account as read, for the release.
  private async assertCommitted(
    address: string,
    deliverableHash: string,
  ): Promise<EscrowAccountRead> {
    const mismatch = (why: string, cause?: unknown): never => {
      throw new EscroError(
        `Escrow ${address} ${why}; the predicate's record is not over its committed deliverable`,
        "PREDICATE_DELIVERABLE_MISMATCH",
        undefined,
        cause === undefined ? undefined : { cause },
      );
    };
    const info = await this.connection.getAccountInfo(new PublicKey(address), "confirmed");
    if (info === null) return mismatch("has no account on chain");
    if (!info.owner.equals(resolveProgramId(this.cluster))) {
      return mismatch("is not owned by the Escro program");
    }
    let read: EscrowAccountRead;
    try {
      read = decodeEscrowAccountTerms(info.data);
    } catch (err) {
      if (!(err instanceof ChainReadError)) throw err;
      return mismatch(`is not an escrow this client releases (${err.message})`, err);
    }
    const { record } = read;
    if (record.state !== "Submitted") {
      return mismatch(`is ${String(record.state)} on chain, not Submitted`);
    }
    if (record.deliverable_hash !== deliverableHash) {
      return mismatch(`commits ${String(record.deliverable_hash)}, not ${deliverableHash}`);
    }
    return read;
  }

  // The one release body: the plain release and the predicate release differ only by the memo.
  private async release(
    address: string,
    memo?: string,
    read?: EscrowAccountRead,
  ): Promise<ReleasePaymentOutcome> {
    const signature = await this.sendRelease(address, true, memo, read);

    // Record it AFTER the chain settled: /release records COMPLETED only once the API's RPC
    // shows the account closed, and refuses with ESCROW_NOT_SETTLED until then. A failure
    // past the retry window is reported, never thrown: the on-chain signature is authoritative.
    try {
      await this.retryRecord(
        address,
        signature,
        () => this.api.releasePaymentDb(address),
        isRetryableReleaseCode,
      );
    } catch (err) {
      if (!(err instanceof EscroConfirmError)) throw err;
      return { signature, confirm: { landed: false, error: err } };
    }

    return { signature, confirm: { landed: true } };
  }

  // The escrow's account, read from chain at any readable version with its terms.
  private async readEscrowAccount(address: string): Promise<EscrowAccountRead> {
    assertPublicKey("address", address);
    return readEscrowAccountTerms(this.connection, new PublicKey(address), this.cluster);
  }

  // Builds, signs and sends the release the wallet may sign (the buyer evaluating its own escrow:
  // release_payment; a third-party evaluator: evaluator_release), with the memo when given; with
  // `wait`, returns once it confirmed. `read` is the escrow's account when the caller read it.
  private async sendRelease(
    address: string,
    wait: boolean,
    memo?: string,
    read?: EscrowAccountRead,
  ): Promise<string> {
    const { account } = read ?? (await this.readEscrowAccount(address));
    const wallet = this.options.wallet.publicKey;
    const self = wallet.toBase58();
    const { buyer } = account;
    const { evaluator } = account.terms;
    const name =
      self === buyer && evaluator === buyer
        ? "release_payment"
        : self === evaluator && self !== buyer
          ? "evaluator_release"
          : null;
    if (name === null) {
      throw new EscroError(
        `This wallet is not the evaluator of escrow ${address}; only ${evaluator} can release it, and nothing was sent`,
        "NOT_EVALUATOR",
      );
    }
    const worker = account.assignedWorker;
    if (worker === null) {
      throw new EscrowNotFoundError(`Escrow ${address} has no assigned worker`);
    }

    // Fetch platform config for treasury pubkey + usdc mint
    const { treasury, mint } = await fetchPlatformConfig(this.connection, this.cluster);
    // The program pays an operator's part only to the operator's canonical token account.
    const operator =
      account.terms.operatorFeeBps > 0 ? new PublicKey(account.terms.operator) : undefined;

    // Build, sign, and submit the on-chain release FIRST. The API's COMPLETED
    // record must NOT precede settlement: a failed on-chain tx would otherwise leave
    // the escrow COMPLETED in the API's record but funded on-chain, and the oracle
    // would no longer time it out. The chain is the source of truth.
    const common = {
      escrowPda: new PublicKey(address),
      worker: new PublicKey(worker),
      mint,
      treasury,
      connection: this.connection,
      cluster: this.cluster,
      ...(memo === undefined ? {} : { memo }),
      ...(operator === undefined ? {} : { operator }),
    };
    const unsignedTx =
      name === "release_payment"
        ? await buildReleasePaymentTx({ ...common, buyer: wallet })
        : await buildEvaluatorReleaseTx({
            ...common,
            evaluator: wallet,
            buyer: new PublicKey(buyer),
          });
    return this.send(
      unsignedTx,
      {
        name,
        escrowPda: address,
        worker,
        treasury: treasury.toBase58(),
        mint: mint.toBase58(),
        ...(operator === undefined
          ? {}
          : { operatorTokenAccount: operatorTokenAccount(mint, operator).toBase58() }),
        ...(memo === undefined ? {} : { memo }),
      },
      undefined,
      wait,
    );
  }

  /**
   * Reject a SUBMITTED `refund` escrow's deliverable as its evaluator: the buyer is refunded the
   * whole deposit, amount plus fee, and the escrow closes. Reads the escrow's account from chain at
   * `confirmed` (any readable version); a wallet that is not its evaluator is refused
   * `NOT_EVALUATOR`, and an escrow under `release` `WRONG_SETTLEMENT_MODE`, both before anything is
   * built, signed or sent. The transaction creates the buyer's canonical token account first when it
   * is missing, paid by the wallet, then `reject_deliverable`; it is signed, sent and confirmed with
   * the API as {@link Escro.cancelEscrow} is. No account is a {@link ChainReadError}
   * `CHAIN_ESCROW_NOT_FOUND`, another owner's or undecodable bytes `CHAIN_ACCOUNT_INVALID`. With
   * `{ wait: false }` it returns once the reject is sent; see {@link SendOptions.wait}.
   *
   * @returns Solana transaction signature.
   */
  async rejectDeliverable(address: string, options?: SendOptions): Promise<string> {
    const { account } = await this.readEscrowAccount(address);
    const wallet = this.options.wallet.publicKey;
    if (wallet.toBase58() !== account.terms.evaluator) {
      throw new EscroError(
        `This wallet is not the evaluator of escrow ${address}; only ${account.terms.evaluator} can reject it, and nothing was sent`,
        "NOT_EVALUATOR",
      );
    }
    if (account.terms.settlementMode !== "refund") {
      throw new EscroError(
        `Escrow ${address} settles under ${account.terms.settlementMode}, and only a refund escrow is rejected; nothing was sent`,
        "WRONG_SETTLEMENT_MODE",
      );
    }
    const { mint } = await fetchPlatformConfig(this.connection, this.cluster);
    const unsignedTx = await buildRejectDeliverableTx({
      evaluator: wallet,
      escrowPda: new PublicKey(address),
      buyer: new PublicKey(account.buyer),
      mint,
      connection: this.connection,
      cluster: this.cluster,
    });
    return this.sendAndConfirm(
      address,
      unsignedTx,
      {
        name: "reject_deliverable",
        escrowPda: address,
        buyer: account.buyer,
        mint: mint.toBase58(),
      },
      options,
    );
  }

  /**
   * Raise a dispute for an escrow. Either the buyer or the assigned worker
   * may call this. Signs and submits the `raise_dispute` on-chain tx, then confirms it with the API.
   * With `{ wait: false }` it returns once the dispute is sent; `evidence` then is refused
   * (`VALIDATION_ERROR`) before any request: attach it later with
   * `confirm(address, signature, { evidence })`. See {@link SendOptions.wait}.
   *
   * @returns Solana transaction signature.
   */
  async raiseDispute(
    address: string,
    params: RaiseDisputeParams,
    options?: SendOptions,
  ): Promise<string> {
    const wait = options?.wait ?? true;
    const reasonError = disputeReasonError(params.reason);
    if (reasonError !== null) throw new EscroError(reasonError, "VALIDATION_ERROR");
    // Checked before anything lands: confirm validates evidence only after the
    // dispute is on chain, where a rejection would leave it unrecorded.
    if (params.evidence !== undefined && !isSafeUrl(params.evidence)) {
      throw new EscroError(
        `evidence must be an http(s), ipfs or ar URL: ${params.evidence}`,
        "VALIDATION_ERROR",
      );
    }
    // Evidence reaches the arbitrator only through the disputant's confirm, which an async
    // dispute never sends.
    if (!wait && params.evidence !== undefined) {
      throw new EscroError(
        "evidence travels only with the dispute's confirm: raise the dispute with { wait: false } and no evidence, then attach it with confirm(address, signature, { evidence })",
        "VALIDATION_ERROR",
      );
    }
    const { unsignedTx } = await this.api.raiseDispute(address, { reason: params.reason });
    const signature = await this.send(
      unsignedTx,
      {
        name: "raise_dispute",
        escrowPda: address,
        reason: params.reason,
      },
      undefined,
      wait,
    );
    if (!wait) return signature;
    await this.confirm(address, signature, {
      ...(params.evidence !== undefined && { evidence: params.evidence }),
    });
    return signature;
  }

  /**
   * Cancel a funded escrow before any worker has claimed it.
   * Buyer must be the wallet in the constructor. Only valid when state is `FUNDED`.
   * Signs and submits the `cancel_escrow` on-chain tx, then confirms it with the API; full USDC refund to buyer.
   * With `{ wait: false }` it returns once the cancel is sent; see {@link SendOptions.wait}.
   *
   * @returns Solana transaction signature.
   */
  async cancelEscrow(address: string, options?: SendOptions): Promise<string> {
    const { unsignedTx } = await this.api.cancelEscrow(address);
    return this.sendAndConfirm(
      address,
      unsignedTx,
      { name: "cancel_escrow", escrowPda: address },
      options,
    );
  }

  /**
   * Pays an x402 V2 402: `params.url`, which the SDK requests for its 402, or
   * `params.paymentRequired`, a 402 the caller already decoded. Only an entry paying exactly
   * `params.amountMicroUsdc` to `params.to` on this client's cluster is paid; `params.policy` can
   * only narrow the choice. A `job-escrow` (or `on-delivery`) entry is funded through
   * {@link createEscrow}, with `to` as the assigned worker and its spend cap unchanged, and the
   * payment is presented once to the URL that answered the 402 (no redirect followed, nothing
   * retried); the result carries the `create_escrow` signature as `reference`, the escrow PDA, and
   * the paid request's decoded `PAYMENT-RESPONSE` and response.
   *
   * Without a `policy` the escrow rail wins: when a `job-escrow` or `on-delivery` entry matches
   * the caller's terms it is the one paid, whatever the 402's order. An `exact` entry is paid over
   * the x402 rail, from this wallet, under {@link EscroOptions.x402SpendCap} (required on mainnet):
   * the official client builds the transaction, a guarded signer checks it against the entry and
   * the caller's terms before the key runs, and the payment header goes once to the 402's resource
   * URL, never to a facilitator. The result's `reference` is the transaction the resource server
   * reports, unverified: check it on chain before relying on it. An `upto`
   * entry is never paid ({@link EscroPayError} `unsupported_scheme`). A failure after the payment
   * left the process (`settlement`, `presentation`, `redirect`, `timeout`) carries `payment`, the
   * Memo text, amount and `payTo`, to match against the wallet's token-account history; the amount
   * stays counted. x402 V2 has no idempotency key: two calls are two payments, each counted.
   *
   * The first request is bounded by 30 s, the paid request by the entry's `maxTimeoutSeconds`; an
   * entry over 3600 seconds is not paid. A network failure of the first request rejects
   * {@link EscroError} `NETWORK_ERROR`, with nothing funded. Refusals are {@link EscroPayError}s; a
   * failure after the escrow is funded carries `escrowPda` and `createSignature`, and
   * `cancelEscrow(escrowPda)` recovers the deposit while it is Funded. There is no idempotency key:
   * two calls fund two escrows. The signature is FROZEN.
   */
  pay(params: PayParams): Promise<PaymentResult> {
    return payOver402(
      {
        escro: this,
        wallet: this.options.wallet,
        cluster: this.cluster,
        rpc: this.connection,
        router: this.router,
        rpcUrl: this.options.rpcUrl,
        x402SpendCap: this.x402SpendCap,
      },
      params,
    );
  }

  /**
   * Claim a task: an escrow assigned to the wallet, or an open job (no assigned worker), which any
   * wallet but its buyer and its evaluator claims before the deadline. The claim request declares
   * `Escro-Terms: 1`. With `options.accepted` naming any term (`settlementMode`,
   * `reviewWindowSeconds`, `evaluator`, the market, `operatorFeeBps`) the pre-claim read takes
   * an escrow on any terms and compares each term with `accepted`'s, the default job's for each
   * member absent (the operator zero unless a market is accepted), before anything is requested;
   * without one, an escrow on terms other than the default job's is refused as below.
   * From 0.5.3 it reads the escrow's account at `confirmed` first, since a claim
   * commits the worker to the escrow's terms; nothing is requested, signed or sent unless the
   * account decodes as {@link decodeEscrowAccount} reads it (version 1, or version 2 on the
   * default job's terms).
   * Signs and submits the `claim_task` on-chain tx, then confirms it with the API.
   *
   * From 0.5.4 the claim binds the escrow the worker read. A buyer can cancel a Funded escrow and
   * create another at the same address before the claim lands, and the claim then lands on the new
   * one. With `options.accepted` (the terms the caller priced: a listing row's `maker`, `amount`,
   * `taskSpecHash` and `deadline`) the pre-claim read must be Funded, assigned to this wallet or to
   * none, and hold those terms, or a `ClaimBindingError` is thrown before anything is
   * requested or sent. Once the claim confirms, {@link verifyClaimedEscrow} reads the account again
   * with the claim's signature, against `accepted` or, absent, against the pre-claim read; the API
   * is asked to record the claim only after it passes. A definitive refusal (`retryable: false`)
   * leaves this wallet holding an IN_PROGRESS escrow it must not work. Without `accepted` a swap made
   * before the pre-claim read (a listing that lags the chain) passes: pass `accepted` to close it.
   *
   * The process keeps that definitive refusal for this wallet and cluster, shared by every `Escro`
   * on them: {@link Escro.verifyClaim} then refuses the address, whatever terms or signature it is
   * given, until a later claim on it with `wait` true passes its post-claim check, which clears it at
   * the pass, before the API is asked to record the claim. The pre-claim refusal, a `retryable`
   * refusal and a claim with `{ wait: false }` neither keep nor clear one.
   *
   * Run {@link Escro.verifyClaim} (or `verifyClaimedEscrow`) with the claim's signature yourself,
   * before any work, after a claim with `{ wait: false }` (which returns once the claim is sent and
   * checks nothing; with `accepted` it is refused, `VALIDATION_ERROR`, before any request), after a
   * caught send error that carries `signature` (the claim may have landed), and after a `retryable`
   * refusal. See {@link SendOptions.wait}.
   *
   * @throws From 0.5.3, {@link ChainReadError} before any API request:
   * `CHAIN_ESCROW_NOT_FOUND` with no open account at `address`, `CHAIN_ACCOUNT_INVALID` for another
   * owner's account or one the decode refuses (reason `version` names a version-2 escrow's terms
   * other than the default job's), `CHAIN_RPC_FAILED` when the read fails. Before 0.5.3 a missing
   * escrow is an {@link EscrowNotFoundError} from the API. From 0.5.4, `ClaimBindingError`
   * before the claim (with `accepted`) or after it lands, and {@link EscroConfirmError} only after
   * the post-claim check passed.
   * @returns Solana transaction signature.
   */
  async claimTask(address: string, options?: ClaimTaskOptions): Promise<string> {
    assertPublicKey("address", address);
    const wait = options?.wait ?? true;
    const accepted = options?.accepted;
    if (accepted !== undefined) {
      // The check runs once the claim confirms, which an asynchronous claim never waits for.
      if (!wait) {
        throw new EscroError(
          "accepted is checked after the claim confirms, which a claim with { wait: false } does not wait for: claim with { wait: false } and no accepted, then run verifyClaimedEscrow with the claim's signature before any work",
          "VALIDATION_ERROR",
        );
      }
      assertAcceptedTerms(accepted);
    }
    const worker = this.options.wallet.publicKey.toBase58();
    let before: DecodedEscrowAccount;
    if (accepted !== undefined && namesAcceptedTerm(accepted)) {
      // A worker that names terms is held to them, so the read admits any terms.
      const read = await readEscrowAccountTerms(
        this.connection,
        new PublicKey(address),
        this.cluster,
      );
      before = read.record;
      assertClaimable(address, before, worker, accepted, read.account.terms);
    } else {
      before = await readOpenEscrowAccount(this.connection, new PublicKey(address), this.cluster);
      if (accepted !== undefined) assertClaimable(address, before, worker, accepted);
    }
    const { unsignedTx } = await this.api.claimTask(address);
    const signature = await this.send(
      unsignedTx,
      { name: "claim_task", escrowPda: address },
      undefined,
      wait,
    );
    if (!wait) return signature;
    const refused = claimRefusalsOf(this.cluster, worker);
    try {
      await verifyClaimedEscrow(this.connection, {
        address,
        cluster: this.cluster,
        worker,
        claimSignature: signature,
        accepted: accepted ?? acceptedTermsOf(before),
      });
    } catch (err) {
      keepClaimRefusal(refused, address, err);
      throw err;
    }
    // Cleared at the pass, so a confirm refused after it leaves the escrow verifiable.
    refused.delete(address);
    await this.confirm(address, signature);
    return signature;
  }

  /**
   * Run the post-claim check again for a claim this wallet holds: read the escrow's account at
   * `confirmed` and pass only when it is IN_PROGRESS, assigned to this client's wallet, and holds
   * `options.accepted`, as `claimTask` checks a claim that lands (see {@link verifyClaimedEscrow}).
   * Pass the `accepted` given to `claimTask` (for a claim made without it, the terms read before the
   * claim), never a listing read after the claim, which can already show the swapped escrow.
   *
   * Call it, before any work, after a `retryable` {@link ClaimBindingError}, after a claim with
   * `{ wait: false }`, and after a caught send error that carries `signature`. A `retryable: false`
   * refusal means start no work. It makes no API request and builds, signs and sends nothing.
   *
   * A `retryable: false` refusal, from this check or from `claimTask`'s post-claim check, with or
   * without a `claimSignature`, is kept for this wallet and cluster for the life of the process,
   * shared by every `Escro` on them: every later call on the address is refused with no read, whatever
   * terms or signature it passes, until a claim on it with `wait` true passes its post-claim check.
   * A call with a wrong `accepted` against an honest landed claim is refused definitively too, and
   * the address is then refused for the life of the process (or until such a claim passes); the
   * stateless {@link verifyClaimedEscrow} is the way to check it again.
   *
   * @throws {@link EscroError} `VALIDATION_ERROR` before any read for an `address` that is not a
   * base-58 public key, `options` or `options.accepted` absent, an `accepted` that
   * `claimTask` would refuse, or a `claimSignature` that is not a base-58 transaction signature
   * (64 bytes); the message leaves the value out. {@link ClaimBindingError} as
   * `verifyClaimedEscrow` throws it: `retryable: true` after `CLAIM_CHECK_ATTEMPTS` indeterminate
   * reads, `retryable: false` on any other failing read. {@link ClaimBindingError} with
   * `retryable: false` before any read for an address a definitive refusal is kept for: `field` the
   * kept refusal's, `claimSignature` this call's, and a message naming the address that ends "start
   * no work on it".
   * @returns The escrow's account as read.
   */
  async verifyClaim(address: string, options: VerifyClaimOptions): Promise<DecodedEscrowAccount> {
    assertPublicKey("address", address);
    const given: unknown = options;
    if (typeof given !== "object" || given === null) {
      throw new EscroError("verifyClaim needs options with accepted", "VALIDATION_ERROR");
    }
    const accepted: unknown = options.accepted;
    if (typeof accepted !== "object" || accepted === null) {
      throw new EscroError("options.accepted is required", "VALIDATION_ERROR");
    }
    assertAcceptedTerms(options.accepted);
    const { claimSignature } = options;
    if (claimSignature !== undefined && !isTransactionSignature(claimSignature)) {
      throw new EscroError(
        "claimSignature must be a base-58 transaction signature of 64 bytes",
        "VALIDATION_ERROR",
      );
    }
    const refused = claimRefusalsOf(this.cluster, this.options.wallet.publicKey.toBase58());
    const kept = refused.get(address);
    if (kept !== undefined) {
      const claim = claimSignature === undefined ? "" : ` (claim ${claimSignature})`;
      throw new ClaimBindingError({
        address,
        claimSignature,
        field: kept,
        retryable: false,
        message: `The escrow at ${address}${claim} was refused definitively and is never checked again: start no work on it`,
      });
    }
    try {
      return await verifyClaimedEscrow(this.connection, {
        address,
        cluster: this.cluster,
        worker: this.options.wallet.publicKey.toBase58(),
        accepted: options.accepted,
        ...(claimSignature !== undefined && { claimSignature }),
      });
    } catch (err) {
      keepClaimRefusal(refused, address, err);
      throw err;
    }
  }

  /**
   * Submit a deliverable for the buyer to review. Worker must be the wallet.
   * Signs and submits the `submit_deliverable` on-chain tx, then confirms it with the API.
   * With `{ wait: false }` it returns once the submit is sent; see {@link SendOptions.wait}.
   *
   * A `proofUri` that `proofUriError` refuses (over 128 bytes of UTF-8, a scheme other than
   * `http(s)`, `ipfs` or `ar`, or holding U+0000) is refused with `VALIDATION_ERROR` before any
   * request is made or anything is signed; a URI that fits is sent exactly as given.
   *
   * @returns Solana transaction signature.
   * @throws {EscroError} `VALIDATION_ERROR` when `proofUri` is given and `proofUriError` refuses it.
   */
  async submitDeliverable(
    address: string,
    params: SubmitDeliverableParams,
    options?: SendOptions,
  ): Promise<string> {
    if (params.proofUri !== undefined) {
      const proofUriProblem = proofUriError(params.proofUri);
      if (proofUriProblem !== null) throw new EscroError(proofUriProblem, "VALIDATION_ERROR");
    }
    const { unsignedTx } = await this.api.submitDeliverable(address, params);
    return this.sendAndConfirm(
      address,
      unsignedTx,
      {
        name: "submit_deliverable",
        escrowPda: address,
        deliverableHash: params.contentHash,
        proofUri: params.proofUri ?? null,
      },
      options,
    );
  }

  /**
   * List tasks assigned to the wallet's public key.
   * Optionally filter by state(s) and paginate results.
   *
   * If `options.poll` is true, polls at a stepped interval (15 s for 5 min, 30 s to 30 min,
   * then 60 s) until at least one task is returned.
   *
   * Serves open tasks only (FUNDED, IN_PROGRESS, SUBMITTED); a DISPUTED or settled
   * escrow assigned to the wallet comes from {@link getMyAssignedEscrows}.
   *
   * Claim a FUNDED escrow assigned to you before doing its work: until the claim the buyer may
   * cancel it and take the deposit back, so work done before the claim can go unpaid.
   *
   * @param state   - A state filter (from 0.6.1): the states are sent as one filter,
   *                  and an escrow in any of them matches. A state outside FUNDED, IN_PROGRESS and
   *                  SUBMITTED matches nothing here; read those with {@link getMyAssignedEscrows}.
   * @param options - Polling, pagination (limit/offset).
   */
  async getMyTasks(
    state?: EscrowState[],
    options?: PollOptions & ListOptions,
  ): Promise<PaginatedResult<EscrowAccount>> {
    const assignedTo = this.options.wallet.publicKey.toBase58();
    const params: Parameters<ApiClient["listEscrows"]>[0] = {
      assignedTo,
      ...(state != null && state.length > 0 && { state }),
      ...(options?.limit != null && { limit: options.limit }),
      ...(options?.offset != null && { offset: options.offset }),
    };

    if (!options?.poll) {
      return this.api.listEscrows(params);
    }

    const fetcher = () =>
      this.api.listEscrows(params).then((result) => (result.items.length > 0 ? result : null));

    return pollUntil(
      assignedTo,
      fetcher,
      (r): r is PaginatedResult<EscrowAccount> => r !== null,
      options.timeoutMs,
    );
  }

  /**
   * List every escrow assigned to the wallet's public key in any served state,
   * DISPUTED and the settled states (COMPLETED, REFUNDED, CANCELLED) included, unlike
   * {@link getMyTasks}, which serves open tasks only. Optionally filter by state
   * and paginate. Never polls.
   *
   * A Worker Bot uses this to read its DISPUTED escrows, whose fronted cost stays
   * committed until arbitration settles them.
   *
   * Claim a FUNDED escrow assigned to you before doing its work: until the claim the buyer may
   * cancel it and take the deposit back, so work done before the claim can go unpaid.
   *
   * @param state   - A state filter (from 0.6.1): the states are sent as one filter,
   *                  and an escrow in any of them matches.
   * @param options - Pagination (limit/offset).
   */
  async getMyAssignedEscrows(
    state?: EscrowState[],
    options?: ListOptions,
  ): Promise<PaginatedResult<EscrowAccount>> {
    return this.api.listEscrows({
      taker: this.options.wallet.publicKey.toBase58(),
      ...(state != null && state.length > 0 && { state }),
      ...(options?.limit != null && { limit: options.limit }),
      ...(options?.offset != null && { offset: options.offset }),
    });
  }

  /**
   * List every escrow this wallet evaluates (`evaluator` is the wallet), in any served state: the
   * evaluator's counterpart of {@link getMyAssignedEscrows}. Optionally filter by state and
   * paginate. Never polls. An API that does not apply the filter is refused `FILTER_NOT_APPLIED`
   * (see {@link ApiClient.listEscrows}).
   *
   * @param state   - A state filter (from 0.6.1): the states are sent as one filter,
   *                  and an escrow in any of them matches.
   * @param options - Pagination (limit/offset).
   */
  async getMyEvaluations(
    state?: EscrowState[],
    options?: ListOptions,
  ): Promise<PaginatedResult<EscrowAccount>> {
    return this.api.listEscrows({
      evaluator: this.options.wallet.publicKey.toBase58(),
      ...(state != null && state.length > 0 && { state }),
      ...(options?.limit != null && { limit: options.limit }),
      ...(options?.offset != null && { offset: options.offset }),
    });
  }

  /**
   * List escrows this wallet created as the buyer (the maker), in any served state: the
   * mirror of {@link getMyTasks} for the buyer side. Optionally filter by state
   * and paginate. If `options.poll` is true, polls at {@link getMyTasks}'s interval until at
   * least one escrow is returned.
   *
   * A Buyer Bot uses this to sum its own outstanding (still-locked) escrows for
   * the client-side spend cap: the program is the source of truth, so the total
   * is read from chain state (via the API), never a local tally a crash could lose.
   *
   * @param state   - A state filter (from 0.6.1): the states are sent as one filter,
   *                  and an escrow in any of them matches.
   * @param options - Polling, pagination (limit/offset).
   */
  async getMyEscrows(
    state?: EscrowState[],
    options?: PollOptions & ListOptions,
  ): Promise<PaginatedResult<EscrowAccount>> {
    const maker = this.options.wallet.publicKey.toBase58();
    const params: Parameters<ApiClient["listEscrows"]>[0] = {
      maker,
      ...(state != null && state.length > 0 && { state }),
      ...(options?.limit != null && { limit: options.limit }),
      ...(options?.offset != null && { offset: options.offset }),
    };

    if (!options?.poll) {
      return this.api.listEscrows(params);
    }

    const fetcher = () =>
      this.api.listEscrows(params).then((result) => (result.items.length > 0 ? result : null));

    return pollUntil(
      maker,
      fetcher,
      (r): r is PaginatedResult<EscrowAccount> => r !== null,
      options.timeoutMs,
    );
  }

  /**
   * Find worker bots in the EscroBots registry, optionally filtered by
   * capability. Queries `GET /v1/bots?role=worker` (the API includes `both`
   * bots) and returns candidates in REGISTRY ORDER: this method does no
   * ranking, scoring, or reordering: the directory is an open index with no
   * curation, not a marketplace. Escro-shipped code never ranks; the caller's own bot decides.
   *
   * Each candidate keeps the CLAIM (`descriptor`) separate from the AUTHORSHIP
   * check (`signatureValid`, verified locally so a third party need not trust the
   * API). Capabilities remain unverified claims; on-chain history (EscroRep)
   * is their verification, deliberately not merged in here.
   */
  async findWorkers(
    params: { capability?: string } & ListOptions = {},
  ): Promise<WorkerCandidate[]> {
    const { items } = await this.api.listBots({
      role: "worker",
      ...(params.capability != null && { capability: params.capability }),
      ...(params.limit != null && { limit: params.limit }),
      ...(params.offset != null && { offset: params.offset }),
    });
    return items.map((descriptor) => ({
      descriptor,
      signatureValid: verifyBotDescriptorSignature(descriptor),
    }));
  }

  /**
   * Fetch the EscroRep bulk export: every indexed wallet's RAW reputation
   * components, each wallet exactly once, in one fetch. Returns
   * the raw components verbatim - this method does NO ranking, scoring, or default
   * weighting (Escro-shipped code never ranks; the caller's own bot weights and
   * decides). Selection layers join these components to {@link findWorkers}
   * candidates by wallet. Throws {@link ReputationUnavailableError} when the
   * deployment mounts no reputation source (HTTP 404).
   */
  async listReputations(): Promise<ServedWalletReputation[]> {
    return this.api.listReputations();
  }

  /**
   * Fetch protocol-wide stats from the public `GET /v1/stats` endpoint.
   *
   * @returns protocol-wide {@link ProtocolStats}.
   */
  async getStats(): Promise<ProtocolStats> {
    const data = await this.api.getStats();
    return data as ProtocolStats;
  }

  /**
   * Ask the API to record the create, claim, submit, cancel or dispute that the
   * landed `signature` carries; the API verifies it on chain first. Retries a
   * not-yet-visible transaction, an RPC failure, a gateway error or a rate limit
   * for about 30 s (waiting at least a sent Retry-After), never a rejection. Throws
   * {@link EscroConfirmError}; calling again is safe (a replay of a recorded
   * transition succeeds). An `address` that is not a base-58 public key throws an
   * {@link EscroError} with code `VALIDATION_ERROR` before any request, not an
   * `EscroConfirmError`. A successful confirm of a create ends its in-flight hold under
   * {@link EscroOptions.spendCap}. A confirm refused `TX_FAILED` (the create landed and failed)
   * ends it only when `signature` is the create's own transaction signature, the first signature of
   * the bytes it signed: the one its send returned, or the `signature` its send's error carries. A
   * hold a confirm never ends also ends at a later capped create's admission once its blockhash
   * has expired at finality and a history status read shows its signature unseen; see
   * {@link EscroOptions.spendCap}.
   */
  async confirm(
    address: string,
    signature: string,
    opts: { evidence?: string } = {},
  ): Promise<EscrowAccount> {
    assertPublicKey("address", address);
    const wallet = this.options.wallet.publicKey.toBase58();
    let escrow: EscrowAccount;
    try {
      escrow = await this.retryRecord(
        address,
        signature,
        () => this.api.confirm(address, signature, opts.evidence),
        isRetryableConfirmCode,
      );
    } catch (err) {
      // The create's own transaction failed at execution, so it moved no deposit.
      if (err instanceof EscroConfirmError && err.code === "TX_FAILED") {
        dropFailed(this.cluster, wallet, address, signature);
      }
      throw err;
    }
    // The API now counts the escrow, so the spend cap stops holding it as in flight.
    dropPending(this.cluster, wallet, address);
    return escrow;
  }

  // Calls `record` until the API records the landed `signature`: a code `retryable` accepts or
  // a network failure is retried for about 30 s (waiting at least a sent Retry-After), any
  // other refusal is not. Throws EscroConfirmError.
  private async retryRecord<T>(
    address: string,
    signature: string,
    record: () => Promise<T>,
    retryable: (code: string) => boolean,
  ): Promise<T> {
    const deadline = Date.now() + CONFIRM_WINDOW_MS;
    let delay = CONFIRM_FIRST_DELAY_MS;
    for (;;) {
      let code: string;
      let message: string;
      let retryAfterMs: number | undefined;
      let wait = delay;
      try {
        return await record();
      } catch (err) {
        if (err instanceof EscroError) {
          if (!retryable(err.code)) {
            throw new EscroConfirmError(
              address,
              signature,
              err.code,
              err.message,
              err.retryAfterMs,
            );
          }
          code = err.code;
          message = err.message;
          retryAfterMs = err.retryAfterMs;
          wait = Math.max(delay, err.retryAfterMs ?? 0);
        } else {
          // A network failure: the request may not have reached the API.
          code = "NETWORK_ERROR";
          message = err instanceof Error ? err.message : String(err);
        }
      }
      if (Date.now() + wait > deadline) {
        throw new EscroConfirmError(address, signature, code, message, retryAfterMs);
      }
      await sleep(wait);
      delay = Math.min(delay * 2, CONFIRM_MAX_DELAY_MS);
    }
  }

  // Prices the deposit (a termed create at its fee ceiling), checks the cap and POSTs inside the
  // wallet's admission, then holds the deposit as in flight: the API counts no CREATED escrow, so
  // without the hold a concurrent create of the same wallet would read a total that misses this
  // one. The fee is read inside so a create is priced at the fee in force after every create
  // admitted before it.
  private async admitCreate(
    cap: Readonly<SpendCap>,
    wallet: string,
    params: CreateEscrowParams,
    termed: boolean,
  ): Promise<CreatePosted> {
    const ledger = walletLedger(this.cluster, wallet);
    return admit(ledger, async () => {
      // A termed create is priced at its fee ceiling, never below what the program takes.
      const rate =
        termed && params.maxFeeBps !== undefined
          ? params.maxFeeBps
          : (
              await boundedRead("The PlatformConfig read", () =>
                fetchPlatformConfig(this.connection, this.cluster),
              )
            ).feeBps;
      const amount = BigInt(params.amountUsdc);
      const deposit = amount + escrowFee(amount, rate);
      await this.dropServed(ledger);
      await this.dropExpired(ledger);
      // Taken before the read: a create confirmed during the read leaves the in-flight set and
      // may be missing from the read, and the reverse order would count it nowhere.
      const inFlight = pendingMicroUsdc(ledger);
      const read = await this.readOutstanding(cap, wallet);
      // A total past 2^53 rounds as a number but stays above every cap, a safe integer.
      assertWithinSpendCap({
        maxOutstandingMicroUsdc: cap.maxOutstandingMicroUsdc,
        outstandingMicroUsdc: Number(inFlight + BigInt(read)),
        proposedMicroUsdc: Number(deposit),
      });
      const created = await this.postCreate(params, wallet, termed ? rate : undefined);
      // A new create's escrow is never one already in flight: a repeated answer would replace
      // that create's hold, and a failed send of this one would drop it.
      if (ledger.pending.has(created.escrowPda)) {
        throw new EscroError(
          `The API answered a create with escrow ${created.escrowPda}, which this wallet already has in flight`,
          "UNEXPECTED_TRANSACTION",
        );
      }
      ledger.pending.set(created.escrowPda, { deposit });
      return created;
    });
  }

  // Ends the hold of each in-flight create the API now serves (an unconfirmed create is never
  // served, so a served escrow landed and its deposit is in the API's own count while open). A
  // read that fails keeps the hold: it only overcounts.
  private async dropServed(ledger: WalletLedger): Promise<void> {
    await Promise.all(
      [...ledger.pending.keys()].map(async (address) => {
        try {
          await boundedRead("The escrow read", () => this.api.getEscrow(address));
        } catch {
          return;
        }
        ledger.pending.delete(address);
      }),
    );
  }

  // Ends the hold of each sent create whose transaction can no longer land and never did: the
  // finalized block height is past its blockhash's lastValidBlockHeight, and a history status read
  // from a node at the finalized slot answers its signature null. Every failed, abandoned, lagging
  // or malformed read keeps the holds it covers: it only overcounts.
  private async dropExpired(ledger: WalletLedger): Promise<void> {
    const sent: { address: string; signature: string; lastValidBlockHeight: number }[] = [];
    for (const [address, { signature, lastValidBlockHeight }] of ledger.pending) {
      if (signature !== undefined && lastValidBlockHeight !== undefined) {
        sent.push({ address, signature, lastValidBlockHeight });
      }
    }
    if (sent.length === 0) return;
    let finalized: EpochInfo;
    try {
      finalized = await boundedRead("The finalized epoch read", () =>
        this.connection.getEpochInfo("finalized"),
      );
    } catch {
      // No finalized height: every hold stays.
      return;
    }
    const { absoluteSlot, blockHeight } = finalized;
    if (
      blockHeight === undefined ||
      !Number.isSafeInteger(blockHeight) ||
      !Number.isSafeInteger(absoluteSlot)
    ) {
      return;
    }
    const expired = sent.filter((hold) => hold.lastValidBlockHeight < blockHeight);
    for (let start = 0; start < expired.length; start += SIGNATURE_STATUS_CHUNK) {
      const chunk = expired.slice(start, start + SIGNATURE_STATUS_CHUNK);
      let answer: Awaited<ReturnType<Connection["getSignatureStatuses"]>>;
      try {
        answer = await boundedRead("The signature status read", () =>
          this.connection.getSignatureStatuses(
            chunk.map((hold) => hold.signature),
            { searchTransactionHistory: true },
          ),
        );
      } catch {
        // This chunk's holds stay; a later chunk is still read.
        continue;
      }
      // A node behind the finalized slot may not yet hold a transaction that landed by it.
      if (!(answer.context.slot >= absoluteSlot)) continue;
      chunk.forEach((hold, i) => {
        // A missing element is no answer; a hold a confirm ended meanwhile is not touched.
        if (
          answer.value[i] === null &&
          ledger.pending.get(hold.address)?.signature === hold.signature
        ) {
          ledger.pending.delete(hold.address);
        }
      });
    }
  }

  // The deposits the API counts for the wallet, or the injected `outstanding()`. Any failure is
  // `SPEND_CAP_UNREADABLE`: an unread total is never taken as zero.
  private async readOutstanding(cap: Readonly<SpendCap>, wallet: string): Promise<number> {
    let value: number;
    try {
      value =
        cap.outstanding === undefined
          ? outstandingFromAnswer(await this.api.getOutstandingDeposits(wallet), wallet)
          : await boundedRead("spendCap.outstanding()", cap.outstanding);
    } catch (err) {
      if (err instanceof EscroError && err.code === SPEND_CAP_ERROR_CODES.unreadable) throw err;
      throw new EscroError(
        `The outstanding deposits could not be read: ${err instanceof Error ? err.message : String(err)}`,
        SPEND_CAP_ERROR_CODES.unreadable,
        undefined,
        { cause: err },
      );
    }
    if (!isMicroUsdc(value)) {
      throw new EscroError(
        `The outstanding deposits read as ${String(value)}, not a whole micro-USDC amount a number holds exactly`,
        SPEND_CAP_ERROR_CODES.unreadable,
      );
    }
    return value;
  }

  private send(
    unsignedTx: string,
    expected: ExpectedTransaction,
    onSend?: (sent: SentTransaction) => void,
    wait = true,
  ): Promise<string> {
    return signAndSend(
      unsignedTx,
      this.options.wallet,
      this.connection,
      this.cluster,
      expected,
      onSend,
      wait,
    );
  }

  private async sendAndConfirm(
    address: string,
    unsignedTx: string,
    expected: ExpectedTransaction,
    options?: SendOptions,
  ): Promise<string> {
    const wait = options?.wait ?? true;
    const signature = await this.send(unsignedTx, expected, undefined, wait);
    if (wait) await this.confirm(address, signature);
    return signature;
  }

  /**
   * Fetch an escrow by its PDA address.
   * If `options.poll` is true, polls at a stepped interval (15 s for 5 min, 30 s to 30 min,
   * then 60 s) until the escrow appears (useful immediately after a create tx before the API
   * records it).
   * An `address` that is not a base-58 public key throws an {@link EscroError} with code
   * `VALIDATION_ERROR` at once, with or without `poll`.
   *
   * Claim a FUNDED escrow assigned to you before doing its work: until the claim the buyer may
   * cancel it and take the deposit back, so work done before the claim can go unpaid.
   */
  async getEscrow(address: string, options?: PollOptions): Promise<EscrowAccount> {
    if (!options?.poll) {
      return this.api.getEscrow(address);
    }

    return pollUntil(
      address,
      () =>
        this.api.getEscrow(address).catch((e: unknown) => {
          if (e instanceof EscrowNotFoundError) return null;
          throw e instanceof Error ? e : new Error(String(e));
        }),
      (r): r is EscrowAccount => r !== null,
      options.timeoutMs,
    );
  }
}
