// Reads what the program recorded for one escrow straight from a Solana RPC, with no Escro service
// in the path: an open escrow from its account, a closed one (every settlement closes the account)
// from the program's events in the address's transaction history. Nothing signs, nothing writes.
import { Connection, PublicKey, SolanaJSONRPCErrorCode, SystemProgram } from "@solana/web3.js";
import {
  EscrowState,
  MAX_REVIEW_WINDOW_SECONDS,
  ONCHAIN_TIMEOUT_SECONDS,
  assertProgramIdNotPlaceholder,
  escrowFee,
  getProgramId,
  type SettlementMode,
  type SolanaCluster,
} from "@escro/shared";
import { deriveEscrowPda, isCanonicalPubkey } from "@escro/shared/solana";
import {
  DEFAULT_JOB_REVIEW_WINDOWS,
  ESCROW_ACCOUNT_ALLOCATIONS,
  ESCROW_ACCOUNT_DISCRIMINATOR as SHARED_ESCROW_ACCOUNT_DISCRIMINATOR,
  ESCROW_ACCOUNT_V1_FIELDS,
  EscrowAccountDecodeError,
  LogTruncatedError,
  MAX_SUPPORTED_TRANSACTION_VERSION,
  decodeEscroEvent,
  decodeEscrowAccount as decodeVersioned,
  isEscroEventDiscriminator,
  nonDefaultJobTerms,
  transactionVersionFetch,
  v1DefaultTerms,
  walkProgramLogs,
  type DecodedEscrowAccount as VersionedEscrowAccount,
  type EscroEvent,
  type EscrowAccountRefusal,
  type EscrowAccountState,
  type EscrowFieldKind,
  type EscrowTerms,
} from "@escro/shared/chain";
import { ClaimBindingError, EscroError } from "./errors.js";
import type { AcceptedEscrowTerms } from "./types.js";

/**
 * The RPC methods the reader calls; a web3.js Connection satisfies it. A history holding a
 * version-1 transaction reads only through a connection {@link chainReadConnection} builds; a
 * custom transport (headers, a proxy, a test double) goes in as its `fetchFn`. A connection built
 * any other way fails a version-1 history with `CHAIN_RPC_FAILED`, whose archival advice does not
 * apply to that failure.
 */
export type ChainReadRpc = Pick<
  Connection,
  "getAccountInfo" | "getSignaturesForAddress" | "getTransaction"
>;

export type ChainReadTarget = { address: string } | { buyer: string; taskId: string };

export interface ReadEscrowFromChainOptions {
  /** Selects the program id through `getProgramId`; a localnet run of the devnet build is "devnet". */
  cluster: SolanaCluster;
  /**
   * The RPC read. A history holding a version-1 transaction reads only through a connection
   * {@link chainReadConnection} builds; a custom transport (headers, a proxy, a test double) goes
   * in as its `fetchFn`. A connection built any other way fails a version-1 history with
   * `CHAIN_RPC_FAILED`, whose archival advice does not apply to that failure.
   */
  rpc: ChainReadRpc;
  /** The most getTransaction calls one read makes; default {@link CHAIN_READ_MAX_TRANSACTIONS}. */
  maxTransactions?: number;
}

/** Every EscrowAccount field by its IDL name (snake_case), u64 as bigint, i64 as number, pubkeys base58. */
export type DecodedEscrowAccount = Record<string, string | number | bigint | null>;

/**
 * The escrow's terms: shared's `EscrowTerms` less the payout network and the arbitrator, which
 * every create writes zero. A version-1 escrow presents `release`, the 24-hour window, the buyer as
 * evaluator, the zero operator and no operator fee.
 */
export type ChainEscrowTerms = Omit<EscrowTerms, "payoutNetwork" | "arbitrator">;

/** A release's operator part, as the program's OperatorFeePaid logs it. */
export interface ChainOperatorFee {
  /** OperatorFeePaid.amount. */
  amountMicro: bigint;
  /** OperatorFeePaid.recipient: the operator's token account, or the treasury's when toOperator is false. */
  recipient: string;
  toOperator: boolean;
}

export interface ChainEscrowFigures {
  address: string;
  buyer: string;
  worker: string | null;
  taskId: string;
  amountMicro: bigint;
  /** The platform's fee_bps stored on the escrow. */
  feeBps: number;
  /** `escrowFee(amountMicro, feeBps + terms.operatorFeeBps)`: one floor over the summed rate. */
  feeMicro: bigint;
  /** What the buyer deposited: amount plus fee. */
  depositMicro: bigint;
  deadline: number;
  specHash: string;
  createdAt: number;
  deliverableHash: string | null;
  proofUri: string | null;
  submittedAt: number | null;
  /** The market stamp: the account's marketplace_id, or EscrowCreated's. */
  marketplaceId: string | null;
}

export interface ChainSettlement {
  kind: "released" | "refunded" | "cancelled";
  /** PaymentReleased.worker_amount. */
  workerAmountMicro: bigint | null;
  /** PaymentReleased.fee_amount. */
  feeAmountMicro: bigint | null;
  /** BuyerRefunded or EscrowCancelled refund_amount. */
  refundAmountMicro: bigint | null;
  /** The event's resolved_at, or cancelled_at for a cancel. */
  resolvedAt: number;
  /** The settling transaction. */
  signature: string;
  /** The OperatorFeePaid directly after the settling PaymentReleased; null on every other settlement. */
  operatorFee: ChainOperatorFee | null;
}

export interface ChainEscrowReading {
  source: "account" | "history";
  cluster: SolanaCluster;
  programId: string;
  /**
   * The EscrowAccount version: the account's version byte; from history, 2 exactly when an
   * EscrowTermsSet directly follows the lifecycle's EscrowCreated.
   */
  version: 1 | 2;
  terms: ChainEscrowTerms;
  /** FUNDED to DISPUTED while open; COMPLETED, REFUNDED or CANCELLED once closed. */
  state: EscrowState;
  /** From an account, the state is DISPUTED; from history, a DisputeRaised is in the lifecycle. */
  disputed: boolean;
  figures: ChainEscrowFigures;
  /** Null while open. */
  settlement: ChainSettlement | null;
  /** From history, the lifecycle's successful transactions, oldest first; from an account, none. */
  signatures: string[];
}

export type ChainReadErrorCode =
  | "CHAIN_ESCROW_NOT_FOUND"
  | "CHAIN_HISTORY_INCOMPLETE"
  | "CHAIN_HISTORY_BUDGET"
  | "CHAIN_LOGS_TRUNCATED"
  | "CHAIN_ACCOUNT_INVALID"
  | "CHAIN_RPC_FAILED"
  | "CHAIN_TRANSACTION_VERSION"
  | "INVALID_INPUT";

export type ChainAccountInvalidReason = "owner" | "discriminator" | "version" | "layout" | "pda";

/**
 * A chain read that gave no reading. `reason` names the failed account check on
 * `CHAIN_ACCOUNT_INVALID`. A `CHAIN_RPC_FAILED` message is fixed text naming the RPC method, a
 * `CHAIN_TRANSACTION_VERSION` one the transaction and the address; the transport's own error, which
 * may echo the RPC URL, is only the `cause`.
 */
export class ChainReadError extends EscroError {
  readonly reason: ChainAccountInvalidReason | undefined;

  constructor(
    code: ChainReadErrorCode,
    message: string,
    options: { reason?: ChainAccountInvalidReason; cause?: unknown } = {},
  ) {
    super(message, code, undefined, "cause" in options ? { cause: options.cause } : undefined);
    this.name = "ChainReadError";
    this.reason = options.reason;
  }
}

export const ARCHIVAL_RPC_NOTE =
  "A settled escrow is closed on chain and survives only in transaction history; if it is older than this RPC's history, read it through an archival RPC.";

/** getTransaction calls per read: one lifecycle takes at most five, so about ten reuses or spam. */
export const CHAIN_READ_MAX_TRANSACTIONS = 50;
/** getSignaturesForAddress pages per read, of {@link SIGNATURE_PAGE} signatures each. */
export const CHAIN_READ_MAX_SIGNATURE_PAGES = 5;
const SIGNATURE_PAGE = 1000;

/** The eight bytes every EscrowAccount opens with, its Anchor account discriminator. */
export const ESCROW_ACCOUNT_DISCRIMINATOR: readonly number[] = SHARED_ESCROW_ACCOUNT_DISCRIMINATOR;

type FieldKind =
  | "pubkey"
  | "u8"
  | "u16"
  | "u64"
  | "i64"
  | "string"
  | "option<pubkey>"
  | "option<string>"
  | "option<i64>"
  | "enum";

const FIELD_KINDS: readonly FieldKind[] = [
  "pubkey",
  "u8",
  "u16",
  "u64",
  "i64",
  "string",
  "option<pubkey>",
  "option<string>",
  "option<i64>",
];

function fieldKind(kind: EscrowFieldKind): FieldKind {
  if (kind === "state") return "enum";
  const found = FIELD_KINDS.find((k) => k === kind);
  if (found === undefined) throw new Error(`no version-1 EscrowAccount field is of kind ${kind}`);
  return found;
}

/** The version-1 EscrowAccount fields in on-chain order (escrow_account.rs, the committed IDL). */
export const ESCROW_ACCOUNT_LAYOUT: readonly { name: string; kind: FieldKind }[] =
  ESCROW_ACCOUNT_V1_FIELDS.map(({ name, kind }) => ({ name, kind: fieldKind(kind) }));

/**
 * Deprecated from 0.5.3: version 1's allocation (8 + `EscrowAccountV1::INIT_SPACE`)
 * only.
 *
 * @deprecated The version-1 allocation only. An EscrowAccount's size follows its version byte
 * (version 2 is 672 bytes); {@link decodeEscrowAccount} checks it.
 */
export const ESCROW_ACCOUNT_SIZE = ESCROW_ACCOUNT_ALLOCATIONS[1];

const STATE_OF: Record<EscrowAccountState, EscrowState> = {
  Created: EscrowState.CREATED,
  Funded: EscrowState.FUNDED,
  InProgress: EscrowState.IN_PROGRESS,
  Submitted: EscrowState.SUBMITTED,
  Completed: EscrowState.COMPLETED,
  Disputed: EscrowState.DISPUTED,
  Refunded: EscrowState.REFUNDED,
};

const MAX_TASK_ID_BYTES = 32;

class AccountProblem extends Error {
  constructor(
    readonly reason: ChainAccountInvalidReason,
    readonly detail: string,
  ) {
    super(detail);
  }
}

const REASON_OF: Record<EscrowAccountRefusal, ChainAccountInvalidReason> = {
  discriminator: "discriminator",
  "pre-version": "version",
  version: "version",
  size: "layout",
  layout: "layout",
};

/** An i64 as a number; one outside the safe-integer range is a `layout` refusal. */
function safeInteger(name: string, value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new AccountProblem("layout", `${name} is outside the safe integer range`);
  }
  return Number(value);
}

const camelCase = (name: string): string =>
  name.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());

/** The decoded account as this reader's record: the version-1 fields by IDL name, i64 as numbers. */
function recordOf(account: VersionedEscrowAccount): DecodedEscrowAccount {
  const decoded = new Map<string, unknown>(Object.entries(account));
  const record: DecodedEscrowAccount = {};
  for (const { name, kind } of ESCROW_ACCOUNT_V1_FIELDS) {
    const value = decoded.get(camelCase(name));
    if (typeof value === "bigint" && (kind === "i64" || kind === "option<i64>")) {
      record[name] = safeInteger(name, value);
    } else if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "bigint"
    ) {
      record[name] = value;
    } else {
      throw new Error(`the decoded EscrowAccount carries no ${name}`);
    }
  }
  return record;
}

interface ReadAccount {
  account: VersionedEscrowAccount;
  record: DecodedEscrowAccount;
}

/** The shared decoder by the version byte, a version-1 escrow at the 24-hour window, and the IDL-keyed record. */
function decodeTermed(data: Uint8Array): ReadAccount {
  let account: VersionedEscrowAccount;
  try {
    account = decodeVersioned(data, { v1ReviewWindowSeconds: ONCHAIN_TIMEOUT_SECONDS });
  } catch (err) {
    if (!(err instanceof EscrowAccountDecodeError)) throw err;
    throw new AccountProblem(REASON_OF[err.reason], err.message);
  }
  return { account, record: recordOf(account) };
}

/**
 * The decode every path that acts on an escrow takes: {@link decodeTermed}, then the default-job
 * gate (those paths sign, claim or accept a payment on version 1's terms, so a version-2 escrow on
 * any other terms is refused `version`).
 */
function decodeAccount(data: Uint8Array): ReadAccount {
  const { account, record } = decodeTermed(data);
  const terms = nonDefaultJobTerms(account);
  if (terms.length > 0) {
    throw new AccountProblem(
      "version",
      `version ${String(account.version)} with terms other than the default job's (${terms.join(", ")}); this reader reads a version-2 escrow only on the default job's terms`,
    );
  }
  return { account, record };
}

/**
 * Decode EscrowAccount bytes of version 1, or (from 0.5.3) of version 2 on the default
 * job's terms, which read as the version-1 escrow of the same body. The default job's terms are
 * `Release`, the version-1 review window, the buyer as evaluator, and no payout network, operator,
 * operator fee, arbitrator or market. Throws {@link ChainReadError} `CHAIN_ACCOUNT_INVALID` (reason `discriminator`,
 * `version` or `layout`) on anything else; a version-2 escrow on other terms is reason `version`,
 * its message naming each such term. `state` is the IDL variant name (`Funded`, `InProgress`, ...).
 */
export function decodeEscrowAccount(data: Uint8Array): DecodedEscrowAccount {
  try {
    return decodeAccount(data).record;
  } catch (err) {
    if (!(err instanceof AccountProblem)) throw err;
    throw new ChainReadError(
      "CHAIN_ACCOUNT_INVALID",
      `Not a current EscrowAccount: ${err.detail}`,
      { reason: err.reason },
    );
  }
}

// ── Targets ───────────────────────────────────────────────────────────────────

function invalidInput(message: string): ChainReadError {
  return new ChainReadError("INVALID_INPUT", message);
}

/** A canonical base58 key; the refusal never repeats the input, which may be hostile text. */
function parsedKey(value: unknown, what: string): PublicKey {
  let key: PublicKey | null = null;
  if (typeof value === "string") {
    try {
      key = new PublicKey(value);
    } catch {
      key = null;
    }
  }
  if (key === null || key.toBase58() !== value) {
    throw invalidInput(`The ${what} is not a base58 public key`);
  }
  return key;
}

/** Validated before any RPC call: exactly one target form, canonical keys, a seed-sized task id. */
function resolveTarget(target: ChainReadTarget, programId: PublicKey): PublicKey {
  const t = target as Partial<Record<"address" | "buyer" | "taskId", unknown>>;
  const byAddress = t.address !== undefined;
  const byTask = t.buyer !== undefined || t.taskId !== undefined;
  if (byAddress === byTask || (byTask && (t.buyer === undefined || t.taskId === undefined))) {
    throw invalidInput("Give either an address or a buyer with a task id");
  }
  if (byAddress) return parsedKey(t.address, "address");
  const buyer = parsedKey(t.buyer, "buyer");
  if (typeof t.taskId !== "string") throw invalidInput("The task id is not a string");
  const bytes = new TextEncoder().encode(t.taskId).length;
  if (bytes > MAX_TASK_ID_BYTES) {
    throw invalidInput(
      `The task id is ${String(bytes)} bytes in UTF-8; an escrow's task id is at most ${String(MAX_TASK_ID_BYTES)}`,
    );
  }
  return deriveEscrowPda(programId, buyer, t.taskId);
}

// ── RPC ───────────────────────────────────────────────────────────────────────

type ReadMethod = keyof ChainReadRpc;

/**
 * A connection at `rpcUrl` and `confirmed` through which a history holding version-1 transactions
 * reads, a custom transport (headers, a proxy, a test double) going in as `fetchFn` (default
 * `globalThis.fetch`, resolved when called); a connection built any other way fails a version-1
 * history with `CHAIN_RPC_FAILED`, whose archival advice does not apply to that failure.
 */
export function chainReadConnection(rpcUrl: string, fetchFn?: typeof globalThis.fetch): Connection {
  return new Connection(rpcUrl, {
    commitment: "confirmed",
    fetch: transactionVersionFetch(fetchFn ?? globalThis.fetch),
  });
}

function rpcFailed(method: ReadMethod, cause: unknown): ChainReadError {
  const note = method === "getAccountInfo" ? "" : ` ${ARCHIVAL_RPC_NOTE}`;
  return new ChainReadError("CHAIN_RPC_FAILED", `The RPC's ${method} call failed.${note}`, {
    cause,
  });
}

async function call<T>(method: ReadMethod, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (cause) {
    throw rpcFailed(method, cause);
  }
}

/** Whether the RPC refused a transaction above the version the read asked. */
const isVersionRefusal = (cause: unknown): boolean =>
  typeof cause === "object" &&
  cause !== null &&
  "code" in cause &&
  cause.code === SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_UNSUPPORTED_TRANSACTION_VERSION;

/** Transaction `signature` in the history of `at`, at every version the reader reads. */
async function readTransaction(rpc: ChainReadRpc, signature: string, at: string) {
  try {
    return await rpc.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: MAX_SUPPORTED_TRANSACTION_VERSION,
    });
  } catch (cause) {
    if (isVersionRefusal(cause)) {
      throw new ChainReadError(
        "CHAIN_TRANSACTION_VERSION",
        `Transaction ${signature} in the history of ${at} is of a transaction version this reader does not read (it reads legacy, 0 and 1); its events cannot be read`,
        { cause },
      );
    }
    throw rpcFailed("getTransaction", cause);
  }
}

// ── The open path ─────────────────────────────────────────────────────────────

function stringOf(decoded: DecodedEscrowAccount, name: string): string {
  const value = decoded[name];
  if (typeof value !== "string") throw new Error(`EscrowAccount.${name} is not a string`);
  return value;
}

function optionalString(decoded: DecodedEscrowAccount, name: string): string | null {
  return decoded[name] === null ? null : stringOf(decoded, name);
}

function numberOf(decoded: DecodedEscrowAccount, name: string): number {
  const value = decoded[name];
  if (typeof value !== "number") throw new Error(`EscrowAccount.${name} is not a number`);
  return value;
}

function bigintOf(decoded: DecodedEscrowAccount, name: string): bigint {
  const value = decoded[name];
  if (typeof value !== "bigint") throw new Error(`EscrowAccount.${name} is not a u64`);
  return value;
}

/** The figures, the fee at one floor over the platform's and the operator's summed rate. */
function figures(
  base: Omit<ChainEscrowFigures, "feeMicro" | "depositMicro">,
  operatorFeeBps: number,
): ChainEscrowFigures {
  const feeMicro = escrowFee(base.amountMicro, base.feeBps + operatorFeeBps);
  return { ...base, feeMicro, depositMicro: base.amountMicro + feeMicro };
}

function readingTerms(terms: EscrowTerms): ChainEscrowTerms {
  return {
    settlementMode: terms.settlementMode,
    reviewWindowSeconds: terms.reviewWindowSeconds,
    evaluator: terms.evaluator,
    operator: terms.operator,
    operatorFeeBps: terms.operatorFeeBps,
  };
}

function clusterProgramId(cluster: SolanaCluster): PublicKey {
  const id = getProgramId(cluster);
  assertProgramIdNotPlaceholder(id, cluster);
  return new PublicKey(id);
}

function refusedAt(at: string, problem: AccountProblem): ChainReadError {
  return new ChainReadError(
    "CHAIN_ACCOUNT_INVALID",
    `The account at ${at} is not a current EscrowAccount: ${problem.detail}`,
    { reason: problem.reason },
  );
}

/** The account at `at`, owned by the program, decoded by `decode`; else `CHAIN_ACCOUNT_INVALID` naming `at`. */
function ownedAccount(
  at: string,
  owner: PublicKey,
  data: Uint8Array,
  programId: PublicKey,
  decode: (data: Uint8Array) => ReadAccount,
): ReadAccount {
  if (!owner.equals(programId)) {
    throw refusedAt(
      at,
      new AccountProblem(
        "owner",
        `it is owned by ${owner.toBase58()}, not the program ${programId.toBase58()}`,
      ),
    );
  }
  try {
    return decode(data);
  } catch (err) {
    if (err instanceof AccountProblem) throw refusedAt(at, err);
    throw err;
  }
}

/**
 * The open escrow account at `address` on `cluster`, read at `confirmed` and decoded as every SDK
 * read decodes it. Throws {@link ChainReadError}: `CHAIN_ESCROW_NOT_FOUND` when no open account
 * is there, `CHAIN_ACCOUNT_INVALID` for another owner's account or one the decode refuses,
 * `CHAIN_RPC_FAILED` when the read fails.
 */
export async function readOpenEscrowAccount(
  rpc: Pick<ChainReadRpc, "getAccountInfo">,
  address: PublicKey,
  cluster: SolanaCluster,
): Promise<DecodedEscrowAccount> {
  return (await readOpen(rpc, address, cluster, decodeAccount)).record;
}

/** An escrow's account as {@link readEscrowAccountTerms} reads it: the record and the versioned account. */
export type EscrowAccountRead = ReadAccount;

/**
 * The open escrow account at `address`, read at `confirmed` and decoded at any readable version with
 * its terms (no default-job gate), as the evaluator's paths and a claim on accepted terms read it.
 * Throws as {@link readOpenEscrowAccount} does.
 */
export async function readEscrowAccountTerms(
  rpc: Pick<ChainReadRpc, "getAccountInfo">,
  address: PublicKey,
  cluster: SolanaCluster,
): Promise<EscrowAccountRead> {
  return readOpen(rpc, address, cluster, decodeTermed);
}

/** Whether the escrow carries a market stamp: its account's marketplace_id is set. */
export function hasMarketStamp(read: EscrowAccountRead): boolean {
  return read.account.marketplaceId !== null;
}

/**
 * `data` decoded at any readable version with its terms; {@link ChainReadError}
 * `CHAIN_ACCOUNT_INVALID` on bytes the decoder refuses.
 */
export function decodeEscrowAccountTerms(data: Uint8Array): EscrowAccountRead {
  try {
    return decodeTermed(data);
  } catch (err) {
    if (!(err instanceof AccountProblem)) throw err;
    throw new ChainReadError(
      "CHAIN_ACCOUNT_INVALID",
      `Not a current EscrowAccount: ${err.detail}`,
      { reason: err.reason },
    );
  }
}

async function readOpen(
  rpc: Pick<ChainReadRpc, "getAccountInfo">,
  address: PublicKey,
  cluster: SolanaCluster,
  decode: (data: Uint8Array) => ReadAccount,
): Promise<ReadAccount> {
  const programId = clusterProgramId(cluster);
  const at = address.toBase58();
  const account = await call("getAccountInfo", () =>
    rpc.getAccountInfo(address, { commitment: "confirmed" }),
  );
  if (
    account === null ||
    (account.owner.equals(SystemProgram.programId) && account.data.length === 0)
  ) {
    throw new ChainReadError("CHAIN_ESCROW_NOT_FOUND", `No open escrow account at ${at}`);
  }
  return ownedAccount(at, account.owner, account.data, programId, decode);
}

// ── The claim check ───────────────────────────────────────────────────────────

/** Reads {@link verifyClaimedEscrow} makes of an account it cannot tell about before it refuses it. */
export const CLAIM_CHECK_ATTEMPTS = 5;
/** The default wait between two of {@link verifyClaimedEscrow}'s reads, in ms. */
export const CLAIM_CHECK_INTERVAL_MS = 500;

/**
 * How the claim check treats an EscrowAccount field: `compared` against the accepted terms (or the
 * default job's), `after_create` written by a transition after the create, `not_a_term` fixed by the
 * address or by every create, or not one the worker prices.
 */
export type ClaimCheckClass = "compared" | "after_create" | "not_a_term";

/** "account" (no readable account) or an EscrowAccount field name the check tests. */
export type ClaimCheckField = string;

const ZERO_TERM = "Zero, what every create writes";
const WRITTEN_BY_SUBMIT = "Written by the submit";

/** Every EscrowAccount field of the version-1 body and the version-2 terms tail, with its class. */
export const CLAIM_CHECK_FIELDS: Readonly<
  Record<string, { class: ClaimCheckClass; reason: string }>
> = {
  version: {
    class: "not_a_term",
    reason:
      "The decoder reads a version-2 account only on the default job's terms, as the version-1 body; the terms it could change are the tail fields",
  },
  buyer: { class: "compared", reason: "accepted.buyer" },
  assigned_worker: {
    class: "after_create",
    reason:
      "Written by an open escrow's first claim; tested as the claim's outcome, equal to the worker",
  },
  task_id: {
    class: "not_a_term",
    reason:
      "The address derives from the buyer and the task id, so an account at it has this task id",
  },
  amount_usdc: { class: "compared", reason: "accepted.amountUsdc" },
  fee_bps: {
    class: "not_a_term",
    reason: "The fee is additive: the buyer pays it on top and the worker receives the full amount",
  },
  deadline: { class: "compared", reason: "accepted.deadline, inclusive" },
  spec_hash: {
    class: "compared",
    reason: "accepted.specHash, each side without a leading ipfs://",
  },
  deliverable_hash: { class: "after_create", reason: WRITTEN_BY_SUBMIT },
  proof_uri: { class: "after_create", reason: WRITTEN_BY_SUBMIT },
  state: {
    class: "after_create",
    reason: "Written by every transition; tested as the claim's outcome, InProgress",
  },
  created_at: {
    class: "not_a_term",
    reason: "When the create ran; no instruction pays or gates by it",
  },
  updated_at: { class: "after_create", reason: "Written by every transition" },
  submitted_at: { class: "after_create", reason: WRITTEN_BY_SUBMIT },
  min_amount: {
    class: "not_a_term",
    reason: "The program's MIN_ESCROW_AMOUNT, written by every create",
  },
  bump: { class: "not_a_term", reason: "The PDA's bump, fixed by the address" },
  marketplace_id: {
    class: "compared",
    reason: "accepted.marketplaceId, the default job's (none) when absent",
  },
  referrer_wallet: { class: "compared", reason: "None, what every create writes" },
  referrer_bps: { class: "compared", reason: "0, what every create writes" },
  settlement_mode: {
    class: "compared",
    reason: "accepted.settlementMode, the default job's (release) when absent",
  },
  review_window_seconds: {
    class: "compared",
    reason:
      "accepted.reviewWindowSeconds, the default job's (a window in DEFAULT_JOB_REVIEW_WINDOWS) when absent",
  },
  evaluator: {
    class: "compared",
    reason: "accepted.evaluator, the default job's (accepted.buyer) when absent",
  },
  payout_network: { class: "compared", reason: ZERO_TERM },
  operator: {
    class: "compared",
    reason: "Zero unless accepted.marketplaceId names a market, whose operator the program copies",
  },
  operator_fee_bps: {
    class: "compared",
    reason: "accepted.operatorFeeBps, the default job's (0) when absent",
  },
  arbitrator: { class: "compared", reason: ZERO_TERM },
};

export interface VerifyClaimedEscrowParams {
  address: string;
  cluster: SolanaCluster;
  /** The claiming wallet, base58. */
  worker: string;
  /** The claim's own signature; undefined only on a resume, which holds none. */
  claimSignature?: string;
  accepted: AcceptedEscrowTerms;
  /** Between reads; default CLAIM_CHECK_INTERVAL_MS. */
  intervalMs?: number;
}

/**
 * `accepted` normalised: the amount a bigint, the spec hash without `ipfs://`, the deadline a window,
 * and each term member given (undefined when absent).
 */
interface ClaimTerms {
  buyer: string;
  amount: bigint;
  specHash: string;
  min: number;
  max: number;
  settlementMode: SettlementMode | undefined;
  reviewWindowSeconds: number | undefined;
  evaluator: string | undefined;
  marketplaceId: string | null | undefined;
  operatorFeeBps: number | undefined;
}

/** The term members of {@link AcceptedEscrowTerms}. */
const ACCEPTED_TERM_MEMBERS = [
  "settlementMode",
  "reviewWindowSeconds",
  "evaluator",
  "marketplaceId",
  "operatorFeeBps",
] as const;

/** Whether `accepted` names any term: a member present when it is not `undefined`. */
export function namesAcceptedTerm(accepted: AcceptedEscrowTerms): boolean {
  return ACCEPTED_TERM_MEMBERS.some((member) => accepted[member] !== undefined);
}

const U16_MAX = 0xffff;

/** The first field a read fails on, what was expected and what was found. */
interface Mismatch {
  field: ClaimCheckField;
  expected: string;
  found: string;
  /** The read could not tell: it failed, found no account, or found the claim not landed yet. */
  indeterminate: boolean;
}

const U64_MAX = 2n ** 64n - 1n;
const IPFS_PREFIX = "ipfs://";

const withoutIpfs = (hash: string): string =>
  hash.startsWith(IPFS_PREFIX) ? hash.slice(IPFS_PREFIX.length) : hash;

const invalidTerms = (message: string): EscroError => new EscroError(message, "VALIDATION_ERROR");

/** Validates `accepted` before any read; anything malformed is `VALIDATION_ERROR`, never a refusal. */
function claimTermsOf(accepted: AcceptedEscrowTerms): ClaimTerms {
  if (!isCanonicalPubkey(accepted.buyer)) {
    throw invalidTerms("accepted.buyer is not a base58 public key");
  }
  const raw = accepted.amountUsdc;
  if (typeof raw === "string" && !/^[0-9]+$/.test(raw)) {
    throw invalidTerms("accepted.amountUsdc is not a decimal string of micro-USDC digits");
  }
  const amount = BigInt(raw);
  if (amount < 0n || amount > U64_MAX) {
    throw invalidTerms("accepted.amountUsdc is outside the u64 range");
  }
  const window =
    typeof accepted.deadline === "number"
      ? { min: accepted.deadline, max: accepted.deadline }
      : accepted.deadline;
  if (!Number.isSafeInteger(window.min) || !Number.isSafeInteger(window.max)) {
    throw invalidTerms("accepted.deadline is not whole Unix seconds");
  }
  if (window.min > window.max) {
    throw invalidTerms("accepted.deadline's window has min greater than max");
  }
  // Read as unknown: a caller outside TypeScript can pass any value, and a malformed term is refused
  // here rather than compared as a value and refused as a swap.
  const mode: unknown = accepted.settlementMode;
  if (mode !== undefined && mode !== "release" && mode !== "refund") {
    throw invalidTerms('accepted.settlementMode is not "release" or "refund"');
  }
  const reviewWindow: unknown = accepted.reviewWindowSeconds;
  if (
    reviewWindow !== undefined &&
    (typeof reviewWindow !== "number" ||
      !Number.isInteger(reviewWindow) ||
      reviewWindow < 1 ||
      reviewWindow > MAX_REVIEW_WINDOW_SECONDS)
  ) {
    throw invalidTerms(
      `accepted.reviewWindowSeconds is not whole seconds from 1 to ${String(MAX_REVIEW_WINDOW_SECONDS)}`,
    );
  }
  const evaluator: unknown = accepted.evaluator;
  if (evaluator !== undefined && (typeof evaluator !== "string" || !isCanonicalPubkey(evaluator))) {
    throw invalidTerms("accepted.evaluator is not a base58 public key");
  }
  const market: unknown = accepted.marketplaceId;
  if (market !== undefined && market !== null && typeof market !== "string") {
    throw invalidTerms("accepted.marketplaceId is not a string or null");
  }
  const operatorFee: unknown = accepted.operatorFeeBps;
  if (
    operatorFee !== undefined &&
    (typeof operatorFee !== "number" ||
      !Number.isInteger(operatorFee) ||
      operatorFee < 0 ||
      operatorFee > U16_MAX)
  ) {
    throw invalidTerms(
      `accepted.operatorFeeBps is not a whole number from 0 to ${String(U16_MAX)}`,
    );
  }
  return {
    buyer: accepted.buyer,
    amount,
    specHash: withoutIpfs(accepted.specHash),
    min: window.min,
    max: window.max,
    settlementMode: accepted.settlementMode,
    reviewWindowSeconds: accepted.reviewWindowSeconds,
    evaluator: accepted.evaluator,
    marketplaceId: accepted.marketplaceId,
    operatorFeeBps: accepted.operatorFeeBps,
  };
}

function shown(value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  return typeof value;
}

/**
 * The first term of the version-2 tail, in stored order, that is not what `terms` expects: each
 * accepted member, else the default job's value (`release`, a window in DEFAULT_JOB_REVIEW_WINDOWS,
 * the buyer as evaluator, no operator fee); the payout network and the arbitrator always zero, and
 * the operator zero unless a market is accepted.
 */
function termMismatch(stored: EscrowTerms, terms: ClaimTerms): Mismatch | undefined {
  const zero = v1DefaultTerms(terms.buyer, ONCHAIN_TIMEOUT_SECONDS);
  const evaluator = terms.evaluator ?? terms.buyer;
  const operatorFee = terms.operatorFeeBps ?? 0;
  const window = terms.reviewWindowSeconds;
  const checks: [string, boolean, string, unknown][] = [
    [
      "settlement_mode",
      stored.settlementMode === (terms.settlementMode ?? "release"),
      terms.settlementMode ?? "release",
      stored.settlementMode,
    ],
    [
      "review_window_seconds",
      window === undefined
        ? DEFAULT_JOB_REVIEW_WINDOWS.includes(stored.reviewWindowSeconds)
        : stored.reviewWindowSeconds === window,
      window === undefined ? DEFAULT_JOB_REVIEW_WINDOWS.join(" or ") : String(window),
      stored.reviewWindowSeconds,
    ],
    ["evaluator", stored.evaluator === evaluator, evaluator, stored.evaluator],
    ["payout_network", stored.payoutNetwork === zero.payoutNetwork, "none", stored.payoutNetwork],
    [
      "operator",
      typeof terms.marketplaceId === "string" || stored.operator === zero.operator,
      "none",
      stored.operator,
    ],
    [
      "operator_fee_bps",
      stored.operatorFeeBps === operatorFee,
      String(operatorFee),
      stored.operatorFeeBps,
    ],
    ["arbitrator", stored.arbitrator === zero.arbitrator, "none", stored.arbitrator],
  ];
  const failed = checks.find(([, holds]) => !holds);
  if (failed === undefined) return undefined;
  const [field, , expected, found] = failed;
  return { field, expected, found: shown(found), indeterminate: false };
}

/**
 * The first field of `record`, in stored order (the body, then the tail), that is not what the
 * claim accepted: `before` the claim the escrow is Funded and assigned to the worker or to none,
 * `after` it InProgress under the worker. Funded after the claim, assigned to the worker or (an open
 * job's claim) to none, is a node lagging the claim. `stored` is the account's terms; absent, the
 * record was read through the default-job gate and the tail is not compared.
 */
function firstMismatch(
  record: DecodedEscrowAccount,
  stored: EscrowTerms | undefined,
  terms: ClaimTerms,
  worker: string,
  stage: "before" | "after",
): Mismatch | undefined {
  const state = stage === "before" ? "Funded" : "InProgress";
  const market = terms.marketplaceId ?? null;
  // A Funded read with no worker after the claim is a node that has not seen an open job's claim.
  const lagging = stage === "after" && record.state === "Funded";
  const expectations: Record<string, { holds: (found: unknown) => boolean; expected: string }> = {
    buyer: { holds: (found) => found === terms.buyer, expected: terms.buyer },
    assigned_worker: {
      holds: (found) => found === worker || ((stage === "before" || lagging) && found === null),
      expected: stage === "before" ? `${worker} or none` : worker,
    },
    amount_usdc: { holds: (found) => found === terms.amount, expected: terms.amount.toString() },
    deadline: {
      holds: (found) => typeof found === "number" && found >= terms.min && found <= terms.max,
      expected:
        terms.min === terms.max
          ? String(terms.min)
          : `from ${String(terms.min)} to ${String(terms.max)}`,
    },
    spec_hash: {
      holds: (found) => typeof found === "string" && withoutIpfs(found) === terms.specHash,
      expected: JSON.stringify(terms.specHash),
    },
    state: { holds: (found) => found === state, expected: state },
    marketplace_id: {
      holds: (found) => found === market,
      expected: market === null ? "none" : JSON.stringify(market),
    },
    referrer_wallet: { holds: (found) => found === null, expected: "none" },
    referrer_bps: { holds: (found) => found === 0, expected: "0" },
  };
  for (const { name } of ESCROW_ACCOUNT_V1_FIELDS) {
    const expectation = expectations[name];
    const found = record[name];
    if (expectation === undefined || expectation.holds(found)) continue;
    return {
      field: name,
      expected: expectation.expected,
      found: shown(found),
      indeterminate: stage === "after" && name === "state" && found === "Funded",
    };
  }
  return stored === undefined ? undefined : termMismatch(stored, terms);
}

function refusal(
  address: string,
  claimSignature: string | undefined,
  mismatch: Mismatch,
  reads: number,
  cause?: unknown,
): ClaimBindingError {
  const claim = claimSignature === undefined ? "" : ` (claim ${claimSignature})`;
  const detail = `${mismatch.field} expected ${mismatch.expected}, found ${mismatch.found}`;
  const message = mismatch.indeterminate
    ? `The escrow at ${address}${claim} could not be checked in ${String(reads)} reads (${detail}): check it again before any work`
    : `The escrow at ${address}${claim} is not the escrow accepted (${detail}): start no work on it`;
  return new ClaimBindingError(
    {
      address,
      claimSignature,
      field: mismatch.field,
      retryable: mismatch.indeterminate,
      message,
    },
    cause === undefined ? undefined : { cause },
  );
}

/** One read of the claimed account: its record when every compared field holds, else the first that does not. */
async function readClaimed(
  rpc: Pick<ChainReadRpc, "getAccountInfo">,
  address: PublicKey,
  programId: PublicKey,
  worker: string,
  terms: ClaimTerms,
): Promise<{ record: DecodedEscrowAccount } | { mismatch: Mismatch; cause?: unknown }> {
  const unreadable = (expected: string, found: string, indeterminate: boolean) => ({
    field: "account",
    expected,
    found,
    indeterminate,
  });
  let info: Awaited<ReturnType<ChainReadRpc["getAccountInfo"]>>;
  try {
    info = await rpc.getAccountInfo(address, { commitment: "confirmed" });
  } catch (cause) {
    return { mismatch: unreadable("a readable account", "the read failed", true), cause };
  }
  if (info === null || (info.owner.equals(SystemProgram.programId) && info.data.length === 0)) {
    return { mismatch: unreadable("an open escrow account", "no account", true) };
  }
  if (!info.owner.equals(programId)) {
    return {
      mismatch: unreadable(
        `an account of the program ${programId.toBase58()}`,
        `an account owned by ${info.owner.toBase58()}`,
        false,
      ),
    };
  }
  let account: VersionedEscrowAccount;
  let record: DecodedEscrowAccount;
  try {
    account = decodeVersioned(info.data, { v1ReviewWindowSeconds: ONCHAIN_TIMEOUT_SECONDS });
    record = recordOf(account);
  } catch (err) {
    if (err instanceof EscrowAccountDecodeError || err instanceof AccountProblem) {
      return {
        mismatch: unreadable(
          "a current EscrowAccount",
          `bytes that do not decode (${err.reason})`,
          false,
        ),
      };
    }
    throw err;
  }
  const mismatch = firstMismatch(record, account.terms, terms, worker, "after");
  return mismatch === undefined ? { record } : { mismatch };
}

function claimKey(value: string, what: string): PublicKey {
  if (!isCanonicalPubkey(value)) throw invalidTerms(`The ${what} is not a base58 public key`);
  return new PublicKey(value);
}

/**
 * Checks a claim that confirmed: reads the account at `address` at `confirmed` and passes only when
 * it is InProgress, assigned to `worker`, and holds `accepted`'s buyer, amount, spec hash (each
 * side without a leading `ipfs://`) and a deadline in `accepted.deadline` (a number exact, a window
 * inclusive), no referrer, and `accepted`'s terms: each term member given, the default job's value
 * for each one absent (`release`, a default review window, the buyer as evaluator, no market, no
 * operator fee), the operator zero unless a market is accepted, and no payout network or arbitrator.
 * Returns the post-claim record.
 *
 * A read that fails, finds no account, or still shows Funded (assigned to `worker`, or to none: a
 * node lagging the claim of an open job) is read again, up to {@link CLAIM_CHECK_ATTEMPTS} reads
 * `intervalMs` apart, then refused
 * {@link ClaimBindingError} with `retryable: true`. Any other failing read (another state, another
 * worker, another owner's account, bytes that do not decode, a field off `accepted`) is refused at
 * once with `retryable: false`. The refusal names the address, the claim's signature, and the
 * first failing field (`account` when no account could be read) with what was expected and found.
 * A malformed `accepted`, `address` or `worker` throws {@link EscroError} `VALIDATION_ERROR` before
 * any read.
 */
export async function verifyClaimedEscrow(
  rpc: Pick<ChainReadRpc, "getAccountInfo">,
  params: VerifyClaimedEscrowParams,
): Promise<DecodedEscrowAccount> {
  const terms = claimTermsOf(params.accepted);
  const address = claimKey(params.address, "address");
  claimKey(params.worker, "worker");
  const intervalMs = params.intervalMs ?? CLAIM_CHECK_INTERVAL_MS;
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 0) {
    throw invalidTerms("intervalMs must be a non-negative integer of milliseconds");
  }
  const programId = clusterProgramId(params.cluster);
  for (let reads = 1; ; reads += 1) {
    const outcome = await readClaimed(rpc, address, programId, params.worker, terms);
    if ("record" in outcome) return outcome.record;
    const { mismatch } = outcome;
    if (!mismatch.indeterminate || reads >= CLAIM_CHECK_ATTEMPTS) {
      throw refusal(params.address, params.claimSignature, mismatch, reads, outcome.cause);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, intervalMs));
  }
}

/**
 * `accepted` validated, before any read: throws {@link EscroError} `VALIDATION_ERROR` on a
 * malformed one.
 */
export function assertAcceptedTerms(accepted: AcceptedEscrowTerms): void {
  claimTermsOf(accepted);
}

/**
 * The comparison {@link verifyClaimedEscrow} makes, on `claimTask`'s pre-claim read: the escrow must
 * be Funded, assigned to `worker` or to none, and hold `accepted`; with `stored`, the account's
 * terms, those are compared too. Throws {@link ClaimBindingError} (`retryable: false`, no claim
 * signature) otherwise.
 */
export function assertClaimable(
  address: string,
  record: DecodedEscrowAccount,
  worker: string,
  accepted: AcceptedEscrowTerms,
  stored?: EscrowTerms,
): void {
  const mismatch = firstMismatch(record, stored, claimTermsOf(accepted), worker, "before");
  if (mismatch === undefined) return;
  const detail = `${mismatch.field} expected ${mismatch.expected}, found ${mismatch.found}`;
  throw new ClaimBindingError({
    address,
    claimSignature: undefined,
    field: mismatch.field,
    retryable: false,
    message: `The escrow at ${address} is not the escrow accepted (${detail}): nothing was claimed`,
  });
}

/** The terms a decoded escrow holds, as {@link verifyClaimedEscrow} compares them, the deadline exact. */
export function acceptedTermsOf(record: DecodedEscrowAccount): AcceptedEscrowTerms {
  return {
    buyer: stringOf(record, "buyer"),
    amountUsdc: bigintOf(record, "amount_usdc"),
    specHash: stringOf(record, "spec_hash"),
    deadline: numberOf(record, "deadline"),
  };
}

function readAccount(
  address: PublicKey,
  owner: PublicKey,
  data: Uint8Array,
  programId: PublicKey,
  cluster: SolanaCluster,
): ChainEscrowReading {
  const at = address.toBase58();
  const { account, record: decoded } = ownedAccount(at, owner, data, programId, decodeTermed);
  const buyer = stringOf(decoded, "buyer");
  const taskId = stringOf(decoded, "task_id");
  const derived =
    new TextEncoder().encode(taskId).length <= MAX_TASK_ID_BYTES
      ? deriveEscrowPda(programId, new PublicKey(buyer), taskId)
      : null;
  if (!derived?.equals(address)) {
    throw refusedAt(
      at,
      new AccountProblem("pda", "its buyer and task id do not derive this address"),
    );
  }
  const state = STATE_OF[stringOf(decoded, "state") as EscrowAccountState];
  return {
    source: "account",
    cluster,
    programId: programId.toBase58(),
    version: account.version,
    terms: readingTerms(account.terms),
    state,
    disputed: state === EscrowState.DISPUTED,
    figures: figures(
      {
        address: at,
        buyer,
        worker: optionalString(decoded, "assigned_worker"),
        taskId,
        amountMicro: bigintOf(decoded, "amount_usdc"),
        feeBps: numberOf(decoded, "fee_bps"),
        deadline: numberOf(decoded, "deadline"),
        specHash: stringOf(decoded, "spec_hash"),
        createdAt: numberOf(decoded, "created_at"),
        deliverableHash: optionalString(decoded, "deliverable_hash"),
        proofUri: optionalString(decoded, "proof_uri"),
        submittedAt: decoded.submitted_at === null ? null : numberOf(decoded, "submitted_at"),
        marketplaceId: account.marketplaceId,
      },
      account.terms.operatorFeeBps,
    ),
    settlement: null,
    signatures: [],
  };
}

// ── The closed path ───────────────────────────────────────────────────────────

interface LifecycleTransaction {
  signature: string;
  events: EscroEvent[];
}

function base64Bytes(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

/** A transaction in the history of `address` whose events this reader cannot read exactly. */
function unreadableEvents(signature: string, address: string, detail: string): ChainReadError {
  return new ChainReadError(
    "CHAIN_LOGS_TRUNCATED",
    `Transaction ${signature} in the history of ${address} ${detail}; its events cannot be read`,
  );
}

/**
 * Whether one transaction's events hold an event `name` whose preceding event there is not
 * `before`: the program logs EscrowTermsSet only directly after EscrowCreated, and OperatorFeePaid
 * only directly after PaymentReleased.
 */
function misplaced(
  events: readonly EscroEvent[],
  name: "EscrowTermsSet" | "OperatorFeePaid",
  before: "EscrowCreated" | "PaymentReleased",
): boolean {
  return events.some((e, i) => e.name === name && events[i - 1]?.name !== before);
}

/**
 * The program's events for `address` in one transaction's logs, in log order. A payload in one of
 * the program's frames that opens with no event discriminator the program logs, or an
 * EscrowTermsSet that does not directly follow its EscrowCreated, refuses the transaction.
 */
function eventsFor(
  logs: readonly string[],
  programId: string,
  address: string,
  signature: string,
): EscroEvent[] {
  const unreadable = (detail: string): ChainReadError =>
    unreadableEvents(signature, address, detail);
  let walked;
  try {
    walked = walkProgramLogs(logs, programId);
  } catch (err) {
    if (err instanceof LogTruncatedError) throw unreadable("has truncated logs");
    throw unreadable("has logs whose frames do not nest");
  }
  const events: EscroEvent[] = [];
  for (const line of walked.events) {
    let data: Uint8Array;
    try {
      data = base64Bytes(line.data);
    } catch {
      throw unreadable("logs an event that does not decode");
    }
    if (!isEscroEventDiscriminator(data))
      throw unreadable("logs an event this reader does not know");
    let event: EscroEvent | null;
    try {
      event = decodeEscroEvent(data);
    } catch {
      throw unreadable("logs an event that does not decode");
    }
    if (event !== null && event.escrow === address) events.push(event);
  }
  if (misplaced(events, "EscrowTermsSet", "EscrowCreated")) {
    throw unreadable("logs an EscrowTermsSet that does not directly follow its EscrowCreated");
  }
  return events;
}

/** `transaction` as one of the lifecycle's: refused when it logs an OperatorFeePaid out of place. */
function lifecycleTransaction(
  transaction: LifecycleTransaction,
  address: string,
): LifecycleTransaction {
  if (misplaced(transaction.events, "OperatorFeePaid", "PaymentReleased")) {
    throw unreadableEvents(
      transaction.signature,
      address,
      "logs an OperatorFeePaid that does not directly follow a PaymentReleased",
    );
  }
  return transaction;
}

/**
 * The newest lifecycle at `address`: the listing newest first (block order, never re-sorted),
 * failed entries skipped unfetched, back to the transaction holding the newest EscrowCreated.
 */
async function readLifecycle(
  rpc: ChainReadRpc,
  address: PublicKey,
  programId: string,
  maxTransactions: number,
): Promise<LifecycleTransaction[]> {
  const at = address.toBase58();
  const newestFirst: LifecycleTransaction[] = [];
  let pages = 0;
  let fetched = 0;
  let listed = false;
  let before: string | undefined;
  for (;;) {
    if (pages === CHAIN_READ_MAX_SIGNATURE_PAGES) {
      throw new ChainReadError(
        "CHAIN_HISTORY_BUDGET",
        `Reading the history of ${at} needs more than ${String(CHAIN_READ_MAX_SIGNATURE_PAGES)} pages of ${String(SIGNATURE_PAGE)} signatures`,
      );
    }
    const page = await call("getSignaturesForAddress", () =>
      rpc.getSignaturesForAddress(
        address,
        { limit: SIGNATURE_PAGE, ...(before !== undefined && { before }) },
        "confirmed",
      ),
    );
    pages += 1;
    if (page.length > 0) listed = true;
    for (const entry of page) {
      if (entry.err !== null) continue;
      if (fetched === maxTransactions) {
        throw new ChainReadError(
          "CHAIN_HISTORY_BUDGET",
          `Reading the history of ${at} needs more than ${String(maxTransactions)} transactions`,
        );
      }
      const tx = await readTransaction(rpc, entry.signature, at);
      fetched += 1;
      if (tx === null) {
        throw new ChainReadError(
          "CHAIN_HISTORY_INCOMPLETE",
          `This RPC does not serve transaction ${entry.signature} in the history of ${at}. ${ARCHIVAL_RPC_NOTE}`,
        );
      }
      if (tx.meta === null) {
        throw new ChainReadError(
          "CHAIN_HISTORY_INCOMPLETE",
          `This RPC serves transaction ${entry.signature} in the history of ${at} without its logs. ${ARCHIVAL_RPC_NOTE}`,
        );
      }
      if (tx.meta.err !== null) continue;
      const logs = tx.meta.logMessages;
      if (logs === null || logs === undefined) {
        throw new ChainReadError(
          "CHAIN_HISTORY_INCOMPLETE",
          `This RPC serves transaction ${entry.signature} in the history of ${at} without its logs. ${ARCHIVAL_RPC_NOTE}`,
        );
      }
      const events = eventsFor(logs, programId, at, entry.signature);
      const created = events.map((e) => e.name).lastIndexOf("EscrowCreated");
      if (created !== -1) {
        newestFirst.push(
          lifecycleTransaction({ signature: entry.signature, events: events.slice(created) }, at),
        );
        return newestFirst.reverse();
      }
      if (events.length > 0) {
        newestFirst.push(lifecycleTransaction({ signature: entry.signature, events }, at));
      }
    }
    const last = page.at(-1);
    if (page.length < SIGNATURE_PAGE || last === undefined) break;
    before = last.signature;
  }
  if (!listed) {
    throw new ChainReadError(
      "CHAIN_ESCROW_NOT_FOUND",
      `No account and no transaction at ${at} on this RPC. ${ARCHIVAL_RPC_NOTE}`,
    );
  }
  throw new ChainReadError(
    "CHAIN_HISTORY_INCOMPLETE",
    `The history of ${at} on this RPC does not reach the EscrowCreated of its latest lifecycle. ${ARCHIVAL_RPC_NOTE}`,
  );
}

function readHistory(
  lifecycle: LifecycleTransaction[],
  address: string,
  programId: string,
  cluster: SolanaCluster,
): ChainEscrowReading {
  const events = lifecycle.flatMap((t) =>
    t.events.map((event) => ({ event, signature: t.signature })),
  );
  const create = events[0]?.event;
  if (create?.name !== "EscrowCreated") {
    throw new Error(`the lifecycle of ${address} does not open with EscrowCreated`);
  }
  // A release's OperatorFeePaid follows its PaymentReleased, which settles the escrow.
  const lastEvent = events.at(-1);
  const feePaid = lastEvent?.event.name === "OperatorFeePaid" ? lastEvent.event : null;
  const last = feePaid === null ? lastEvent : events.at(-2);
  if (last === undefined) {
    throw new Error(`the lifecycle of ${address} holds no settling event`);
  }
  const termsSet = events[1]?.event;
  const terms: ChainEscrowTerms =
    termsSet?.name === "EscrowTermsSet"
      ? {
          settlementMode: termsSet.settlementMode,
          reviewWindowSeconds: termsSet.reviewWindowSeconds,
          evaluator: termsSet.evaluator,
          operator: termsSet.operator,
          operatorFeeBps: termsSet.operatorFeeBps,
        }
      : readingTerms(v1DefaultTerms(create.buyer, ONCHAIN_TIMEOUT_SECONDS));
  let settlement: ChainSettlement;
  let state: EscrowState;
  const settled = last.event;
  if (settled.name === "PaymentReleased") {
    state = EscrowState.COMPLETED;
    settlement = {
      kind: "released",
      workerAmountMicro: settled.workerAmount,
      feeAmountMicro: settled.feeAmount,
      refundAmountMicro: null,
      resolvedAt: settled.resolvedAt,
      signature: last.signature,
      operatorFee:
        feePaid === null
          ? null
          : {
              amountMicro: feePaid.amount,
              recipient: feePaid.recipient,
              toOperator: feePaid.toOperator,
            },
    };
  } else if (settled.name === "BuyerRefunded" || settled.name === "EscrowCancelled") {
    const cancelled = settled.name === "EscrowCancelled";
    state = cancelled ? EscrowState.CANCELLED : EscrowState.REFUNDED;
    settlement = {
      kind: cancelled ? "cancelled" : "refunded",
      workerAmountMicro: null,
      feeAmountMicro: null,
      refundAmountMicro: settled.refundAmount,
      resolvedAt: cancelled ? settled.cancelledAt : settled.resolvedAt,
      signature: last.signature,
      operatorFee: null,
    };
  } else {
    throw new ChainReadError(
      "CHAIN_HISTORY_INCOMPLETE",
      `The latest lifecycle at ${address} is not settled in its history and has no account. ${ARCHIVAL_RPC_NOTE}`,
    );
  }
  let claimedBy: string | null = null;
  let submitted: { deliverableHash: string; proofUri: string | null; submittedAt: number } | null =
    null;
  let disputed = false;
  for (const { event } of events) {
    if (event.name === "TaskClaimed") claimedBy = event.worker;
    if (event.name === "DeliverableSubmitted") submitted = event;
    if (event.name === "DisputeRaised") disputed = true;
  }
  return {
    source: "history",
    cluster,
    programId,
    version: termsSet?.name === "EscrowTermsSet" ? 2 : 1,
    terms,
    state,
    disputed,
    figures: figures(
      {
        address,
        buyer: create.buyer,
        worker: create.assignedWorker ?? claimedBy,
        taskId: create.taskId,
        amountMicro: create.amountUsdc,
        feeBps: create.feeBps,
        deadline: create.deadline,
        specHash: create.specHash,
        createdAt: create.createdAt,
        deliverableHash: submitted?.deliverableHash ?? null,
        proofUri: submitted?.proofUri ?? null,
        submittedAt: submitted?.submittedAt ?? null,
        marketplaceId: create.marketplaceId,
      },
      terms.operatorFeeBps,
    ),
    settlement,
    signatures: lifecycle.map((t) => t.signature),
  };
}

/**
 * What the program recorded for one escrow, read from `options.rpc` alone. An open escrow reads
 * from its account and makes no history call; a closed one is rebuilt from the program's events
 * in the address's history, its newest lifecycle only. Throws {@link ChainReadError}.
 */
export async function readEscrowFromChain(
  target: ChainReadTarget,
  options: ReadEscrowFromChainOptions,
): Promise<ChainEscrowReading> {
  const maxTransactions = options.maxTransactions ?? CHAIN_READ_MAX_TRANSACTIONS;
  if (!Number.isSafeInteger(maxTransactions) || maxTransactions < 1) {
    throw invalidInput("maxTransactions must be a positive integer");
  }
  const programId = clusterProgramId(options.cluster);
  const id = programId.toBase58();
  const address = resolveTarget(target, programId);
  const rpc = options.rpc;
  const account = await call("getAccountInfo", () =>
    rpc.getAccountInfo(address, { commitment: "confirmed" }),
  );
  // Anyone can send lamports to a closed escrow's address; the System-owned, empty account that
  // leaves is no escrow, and the escrow's record is its history.
  const closedButFunded =
    account !== null && account.owner.equals(SystemProgram.programId) && account.data.length === 0;
  if (account !== null && !closedButFunded) {
    return readAccount(address, account.owner, account.data, programId, options.cluster);
  }
  const lifecycle = await readLifecycle(rpc, address, id, maxTransactions);
  return readHistory(lifecycle, address.toBase58(), id, options.cluster);
}
