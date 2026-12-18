import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
} from "@solana/spl-token";
import bs58 from "bs58";
import {
  CURRENT_ACCOUNT_VERSION,
  ESCROW_INSTRUCTIONS,
  ESCROW_TERMS_OPEN,
  decodeCreateEscrowArgs,
  decodeCreateEscrowWithTermsArgs,
  decodeRaiseDisputeArgs,
  decodeSubmitDeliverableArgs,
  escrowInstructionName,
  getProgramId,
  assertProgramIdNotPlaceholder,
  MAX_MARKET_ID_BYTES,
  MAX_REVIEW_WINDOW_SECONDS,
  ONCHAIN_TIMEOUT_SECONDS,
  type EscrowErrorCode,
  type EscrowInstructionName,
  type SettlementMode,
  type SolanaCluster,
} from "@escro/shared";
import {
  decodePlatformConfig,
  deriveEscrowPda,
  deriveMarketPda,
  derivePlatformConfigPda,
  isCanonicalPubkey,
} from "@escro/shared/solana";
import { EscroError, attachToError } from "./errors.js";
import type { CreateEscrowParams } from "./types.js";

export function resolveProgramId(cluster: SolanaCluster): PublicKey {
  const id = getProgramId(cluster);
  assertProgramIdNotPlaceholder(id, cluster);
  return new PublicKey(id);
}

/**
 * The table a termed create is gated by: which clusters' programs and readers hold terms. Always
 * shared's `ESCROW_TERMS_OPEN`, moved only by a reviewed commit; no option, argument or environment
 * variable reaches it.
 */
export function escrowTermsTable(): Readonly<Record<SolanaCluster, boolean>> {
  return ESCROW_TERMS_OPEN;
}

function allowedProgramIds(programId: PublicKey): Set<string> {
  return new Set([
    programId.toBase58(),
    TOKEN_PROGRAM_ID.toBase58(),
    ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
  ]);
}

const MAX_INSTRUCTIONS = 6;

/** The SPL Memo program (the current one; the legacy `Memo1Uhk...` program is not admitted). */
export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

/**
 * SPL Token tags that move funds or change authority. Escro never has the wallet
 * sign one top-level (token movement is a CPI inside the program), so one in a
 * server-built transaction is a wallet drain (L2).
 */
const FORBIDDEN_TOKEN_IX_TAGS = new Set<number>([
  3, // Transfer
  4, // Approve
  6, // SetAuthority
  7, // MintTo
  8, // Burn
  9, // CloseAccount
  12, // TransferChecked
  13, // ApproveChecked
  14, // MintToChecked
  15, // BurnChecked
]);

/**
 * The mint, treasury and fee rate from the on-chain PlatformConfig. A wrong length,
 * discriminator or version throws rather than returning corrupted values.
 */
export async function fetchPlatformConfig(
  connection: Connection,
  cluster: SolanaCluster,
): Promise<{ mint: PublicKey; treasury: PublicKey; feeBps: number }> {
  const pda = derivePlatformConfigPda(resolveProgramId(cluster));
  const info = await connection.getAccountInfo(pda);
  if (!info) throw new Error("PlatformConfig account not found on-chain");
  const config = decodePlatformConfig(info.data);
  if (config.version !== CURRENT_ACCOUNT_VERSION) {
    throw new Error(
      `PlatformConfig version mismatch: expected ${String(CURRENT_ACCOUNT_VERSION)}, got ${String(config.version)}`,
    );
  }
  return {
    mint: new PublicKey(config.usdcMint),
    treasury: new PublicKey(config.treasury),
    feeBps: config.feeBps,
  };
}

function refuse(reason: string): never {
  throw new EscroError(
    `Refusing to sign a server-built transaction: ${reason}`,
    "UNEXPECTED_TRANSACTION",
  );
}

export function validateTransaction(tx: Transaction, cluster: SolanaCluster): void {
  validateInstructions(tx.instructions, cluster);
}

function validateInstructions(
  instructions: TransactionInstruction[],
  cluster: SolanaCluster,
): void {
  const programId = resolveProgramId(cluster);
  const allowed = allowedProgramIds(programId);
  const tokenProgram = TOKEN_PROGRAM_ID.toBase58();
  for (const ix of instructions) {
    const id = ix.programId.toBase58();
    if (!allowed.has(id)) {
      refuse(`Unexpected program in transaction: ${id}. Allowed: ${[...allowed].join(", ")}`);
    }
    if (id === tokenProgram) {
      const tag = ix.data.length > 0 ? ix.data[0] : undefined;
      if (tag !== undefined && FORBIDDEN_TOKEN_IX_TAGS.has(tag)) {
        throw new EscroError(
          `Refusing to sign a fund-moving SPL Token instruction (tag ${String(tag)}) in a server-built transaction`,
          "UNEXPECTED_TRANSACTION",
        );
      }
    }
  }
  assertInstructionCount(instructions);
}

function assertInstructionCount(instructions: TransactionInstruction[]): void {
  if (instructions.length > MAX_INSTRUCTIONS) {
    refuse(
      `Too many instructions (${String(instructions.length)}). Max allowed: ${String(MAX_INSTRUCTIONS)}`,
    );
  }
}

/** The one escro instruction a transaction must carry before the SDK signs it. */
export type ExpectedTransaction =
  | {
      name: "create_escrow";
      escrowPda: string;
      taskId: string;
      amount: bigint;
      deadline: bigint;
      specHash: string;
      assignedWorker: string;
    }
  | {
      name: "create_escrow_with_terms";
      escrowPda: string;
      taskId: string;
      amount: bigint;
      deadline: bigint;
      specHash: string;
      /** Null for an open job. */
      assignedWorker: string | null;
      settlementMode: SettlementMode;
      reviewWindowSeconds: number;
      evaluator: string;
      marketplaceId: string | null;
      maxFeeBps: number;
    }
  | { name: "claim_task" | "cancel_escrow"; escrowPda: string }
  | {
      name: "release_payment" | "evaluator_release";
      escrowPda: string;
      worker: string;
      treasury: string;
      mint: string;
      /**
       * The market operator's canonical token account, the release's last account and writable;
       * absent, the release carries no account beyond the IDL's required ones.
       */
      operatorTokenAccount?: string;
      /** The decision memo `releaseWithPredicate` computed; the release must end with exactly it. */
      memo?: string;
    }
  | { name: "reject_deliverable"; escrowPda: string; buyer: string; mint: string }
  | {
      name: "submit_deliverable";
      escrowPda: string;
      deliverableHash: string;
      proofUri: string | null;
    }
  | { name: "raise_dispute"; escrowPda: string; reason: string };

type ExpectedRelease = Extract<
  ExpectedTransaction,
  { name: "release_payment" | "evaluator_release" }
>;

/** The accounts each release takes before the optional operator's token account (the IDL's). */
const RELEASE_REQUIRED_ACCOUNTS: Record<ExpectedRelease["name"], number> = {
  release_payment: 11,
  evaluator_release: 12,
};

// The idempotent ATA creates of `owners`' token accounts for `mint`, paid by the wallet: a release's
// worker and treasury, a reject's buyer.
function ataCreates(
  wallet: PublicKey,
  mintKey: string,
  owners: string[],
): TransactionInstruction[] {
  const mint = new PublicKey(mintKey);
  return owners.map((key) => {
    const owner = new PublicKey(key);
    return createAssociatedTokenAccountIdempotentInstruction(
      wallet,
      getAssociatedTokenAddressSync(mint, owner, true),
      owner,
      mint,
    );
  });
}

// The creates the SDK's own transaction carries beside its one escro instruction.
function allowedCreates(
  wallet: PublicKey,
  expected: ExpectedTransaction,
): TransactionInstruction[] {
  switch (expected.name) {
    case "release_payment":
    case "evaluator_release":
      return ataCreates(wallet, expected.mint, [expected.worker, expected.treasury]);
    case "reject_deliverable":
      return ataCreates(wallet, expected.mint, [expected.buyer]);
    default:
      return [];
  }
}

// A release ends with the operator's token account, writable, exactly when one is expected.
function assertReleaseAccounts(ix: TransactionInstruction, expected: ExpectedRelease): void {
  const required = RELEASE_REQUIRED_ACCOUNTS[expected.name];
  const operator = expected.operatorTokenAccount;
  if (ix.keys.length > (operator === undefined ? required : required + 1)) {
    refuse(`${expected.name} carries accounts beyond the IDL's`);
  }
  const last = ix.keys.at(-1);
  if (operator !== undefined && (last?.pubkey.toBase58() !== operator || !last.isWritable)) {
    refuse(`${expected.name} does not end with the operator's token account, writable`);
  }
}

function sameInstruction(a: TransactionInstruction, b: TransactionInstruction): boolean {
  return (
    a.programId.equals(b.programId) &&
    a.data.equals(b.data) &&
    a.keys.length === b.keys.length &&
    a.keys.every((key, i) => b.keys[i]?.pubkey.equals(key.pubkey) === true)
  );
}

function memoInstruction(memo: string): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(MEMO_PROGRAM_ID),
    keys: [],
    data: Buffer.from(memo, "utf8"),
  });
}

/**
 * The instructions before an expected release's decision memo. The whole transaction is held to
 * the instruction cap first; the memo must be the last instruction, under the current Memo
 * program, with no accounts and exactly the expected bytes. Any other Memo instruction stays in
 * the prefix, where the program allowlist refuses it.
 */
function beforeExpectedMemo(tx: Transaction, memo: string): TransactionInstruction[] {
  assertInstructionCount(tx.instructions);
  const last = tx.instructions.at(-1);
  const exact =
    last?.programId.toBase58() === MEMO_PROGRAM_ID &&
    last.keys.length === 0 &&
    last.data.equals(Buffer.from(memo, "utf8"));
  if (!exact) refuse("the release does not end with exactly the expected decision memo");
  return tx.instructions.slice(0, -1);
}

/**
 * Refuses a transaction that is not exactly the escro instruction the caller
 * requested: right instruction, escrow, actor, fee payer and arguments, and
 * nothing else beside it except, on a release, at most one idempotent ATA create
 * each for the worker and the treasury, and on a reject one for the buyer, for the expected mint,
 * paid by the wallet, and, on a release expected with a decision memo, that memo as the last
 * instruction. A release carries the operator's token account last, writable, exactly when one is
 * expected. A termed create is checked argument by argument (the strict decode refuses a trailing
 * byte), its escrow derived from the wallet and task id, and its market account the market's PDA,
 * or the program id when there is no market.
 * A compromised or impersonated API could otherwise have the wallet sign a
 * different escrow, a create paying another worker, or text it never chose.
 */
export function verifyServerTransaction(
  tx: Transaction,
  cluster: SolanaCluster,
  wallet: PublicKey,
  expected: ExpectedTransaction,
): void {
  const instructions =
    (expected.name === "release_payment" || expected.name === "evaluator_release") &&
    expected.memo !== undefined
      ? beforeExpectedMemo(tx, expected.memo)
      : tx.instructions;
  validateInstructions(instructions, cluster);
  const programId = resolveProgramId(cluster);
  if (!tx.feePayer?.equals(wallet)) refuse("the fee payer is not the wallet");

  const escro = instructions.filter((ix) => ix.programId.equals(programId));
  const others = instructions.filter((ix) => !ix.programId.equals(programId));
  const allowed = allowedCreates(wallet, expected);
  for (const ix of others) {
    const match = allowed.findIndex((create) => sameInstruction(create, ix));
    if (match === -1) refuse(`unexpected ${ix.programId.toBase58()} instruction`);
    allowed.splice(match, 1);
  }
  if (escro.length !== 1) refuse(`${String(escro.length)} escro instructions, expected 1`);
  const [ix] = escro;
  if (ix === undefined) refuse("no escro instruction");

  const name: EscrowInstructionName | null = escrowInstructionName(ix.data);
  if (name !== expected.name)
    refuse(`${name ?? "an unknown instruction"}, expected ${expected.name}`);
  const spec = ESCROW_INSTRUCTIONS[name];
  const actor = ix.keys[spec.signerAccountIndex];
  if (actor === undefined || !actor.pubkey.equals(wallet) || !actor.isSigner) {
    refuse("the acting signer is not the wallet");
  }
  if (ix.keys[spec.escrowAccountIndex]?.pubkey.toBase58() !== expected.escrowPda) {
    refuse(`the escrow is not ${expected.escrowPda}`);
  }

  try {
    switch (expected.name) {
      case "create_escrow": {
        const args = decodeCreateEscrowArgs(ix.data);
        if (args.taskId !== expected.taskId) refuse("the task id differs");
        if (deriveEscrowPda(programId, wallet, args.taskId).toBase58() !== expected.escrowPda) {
          refuse("the escrow is not derived from the wallet and task id");
        }
        if (args.amount !== expected.amount) refuse("the amount differs");
        if (args.deadline !== expected.deadline) refuse("the deadline differs");
        if (args.specHash !== expected.specHash) refuse("the spec hash differs");
        if (args.assignedWorker !== expected.assignedWorker) refuse("the assigned worker differs");
        break;
      }
      case "create_escrow_with_terms": {
        const args = decodeCreateEscrowWithTermsArgs(ix.data);
        if (args.taskId !== expected.taskId) refuse("the task id differs");
        if (deriveEscrowPda(programId, wallet, args.taskId).toBase58() !== expected.escrowPda) {
          refuse("the escrow is not derived from the wallet and task id");
        }
        if (args.amount !== expected.amount) refuse("the amount differs");
        if (args.deadline !== expected.deadline) refuse("the deadline differs");
        if (args.specHash !== expected.specHash) refuse("the spec hash differs");
        if (args.assignedWorker !== expected.assignedWorker) refuse("the assigned worker differs");
        if (args.settlementMode !== expected.settlementMode) refuse("the settlement mode differs");
        if (args.reviewWindowSeconds !== expected.reviewWindowSeconds) {
          refuse("the review window differs");
        }
        if (args.evaluator !== expected.evaluator) refuse("the evaluator differs");
        if (args.marketplaceId !== expected.marketplaceId) refuse("the market differs");
        if (args.maxFeeBps !== expected.maxFeeBps) refuse("the fee ceiling differs");
        const market =
          expected.marketplaceId === null
            ? programId
            : deriveMarketPda(programId, expected.marketplaceId);
        if (ix.keys[CREATE_WITH_TERMS_MARKET_INDEX]?.pubkey.equals(market) !== true) {
          refuse("the market account is not the market's");
        }
        break;
      }
      case "release_payment":
      case "evaluator_release":
        if (ix.data.length !== ESCROW_INSTRUCTIONS[name].discriminator.length) {
          refuse(`${name} carries unexpected arguments`);
        }
        assertReleaseAccounts(ix, expected);
        break;
      case "submit_deliverable": {
        const args = decodeSubmitDeliverableArgs(ix.data);
        if (args.deliverableHash !== expected.deliverableHash)
          refuse("the deliverable hash differs");
        if (args.proofUri !== expected.proofUri) refuse("the proof URI differs");
        break;
      }
      case "raise_dispute":
        if (decodeRaiseDisputeArgs(ix.data).reason !== expected.reason)
          refuse("the reason differs");
        break;
      default:
        if (ix.data.length !== ESCROW_INSTRUCTIONS[name].discriminator.length) {
          refuse(`${name} carries unexpected arguments`);
        }
    }
  } catch (err) {
    if (err instanceof EscroError) throw err;
    refuse(`malformed ${name} arguments`);
  }
}

/** `create_escrow_with_terms`' market account: the market's PDA, or the program id for none. */
const CREATE_WITH_TERMS_MARKET_INDEX = 7;

const NOT_AN_ERROR = "The RPC rejected with a value that is not an Error";
const TRANSACTION_ERROR_VARIANT = /^[A-Z][A-Za-z0-9]*$/;

/** The Error a non-Error rejection becomes, keeping the value as its `cause`. */
function notAnError(value: unknown): Error {
  return new Error(NOT_AN_ERROR, { cause: value });
}

function executionFailed(signature: string, transactionError: unknown): EscroError {
  return new EscroError(
    `Transaction ${signature} failed at execution: ${JSON.stringify(transactionError)}`,
    "TX_FAILED" satisfies EscrowErrorCode,
  );
}

/**
 * The JSON of `value` when it has the shape of a web3.js `TransactionError`: a unit-variant name, or a plain
 * object with one variant-named key; null for anything else, a value `JSON.stringify` cannot encode included.
 */
function transactionErrorJson(value: unknown): string | null {
  if (typeof value === "string") {
    return TRANSACTION_ERROR_VARIANT.test(value) ? JSON.stringify(value) : null;
  }
  if (typeof value !== "object" || value === null) return null;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const keys = Reflect.ownKeys(value);
  const [key] = keys;
  if (keys.length !== 1 || typeof key !== "string" || !TRANSACTION_ERROR_VARIANT.test(key)) {
    return null;
  }
  try {
    return JSON.stringify(value);
  } catch {
    // A cycle or a BigInt: no RPC answers that, so it is not a transaction error.
    return null;
  }
}

/**
 * Settle a confirmation that rejected with a transaction error. web3.js rejects with the error a status check
 * saw at any commitment, so it is final only once a status read sees it at `confirmed` or deeper.
 */
async function settleByStatus(
  connection: Connection,
  signature: string,
  rejected: unknown,
  failure: string,
): Promise<string> {
  const read = await connection
    .getSignatureStatuses([signature], { searchTransactionHistory: true })
    .then(
      ({ value }) => ({ entry: value[0] ?? null }),
      () => null,
    );
  // A failed read says nothing about the transaction: the confirmation's own value is the cause.
  if (read === null) throw notAnError(rejected);
  const { entry } = read;
  const level = entry?.confirmationStatus;
  if (entry !== null && (level === "confirmed" || level === "finalized")) {
    if (entry.err !== null) throw executionFailed(signature, entry.err);
    return signature;
  }
  throw new Error(
    `Transaction ${signature} failed at execution at processed level, not yet confirmed: ${failure}`,
    { cause: rejected },
  );
}

/** The transaction `signAndSend` is about to hand to the RPC: its own signature and its blockhash's expiry. */
export interface SentTransaction {
  /** base-58 of the signed bytes' first (the wallet's) signature. */
  readonly signature: string;
  /** The `lastValidBlockHeight` of the blockhash the transaction signs. */
  readonly lastValidBlockHeight: number;
}

/**
 * Decode a base64 unsigned transaction, check it is exactly `expected`, sign it
 * with `wallet`, submit it, and return the signature once confirmed. A transaction
 * that landed but failed at execution, seen at `confirmed` or deeper, throws an {@link EscroError}
 * with code `TX_FAILED`. A failure the RPC's status check reports during confirmation is read once
 * more with `getSignatureStatuses`: `TX_FAILED` when that read sees it at `confirmed` or deeper,
 * success when it sees the transaction succeed there, and an `Error` with no code whose message
 * names the signature and the failure at processed level, the failure as its `cause`, when the read
 * sees it unseen or at processed. When that read itself fails, the rejection is the `Error` with
 * the fixed message that a non-Error value gets, its `cause` the confirmation's value; the read's
 * own error is not surfaced.
 * The transaction is signed over the blockhash this function reads from `connection`, not the one
 * the server built it with. `onSend` runs immediately before the transaction is handed to the RPC,
 * with its own signature and its blockhash's `lastValidBlockHeight`: a failure before it means the
 * transaction was never sent. With `wait` false the signature is returned once the RPC
 * accepts the transaction, unconfirmed. Every rejection from the send onward is an `Error`: an
 * `Error` from the send or the confirmation is rethrown as itself, and any other value becomes an
 * `Error` whose `cause` is that value. It carries the transaction's own signature as an own `signature` property.
 */
export async function signAndSend(
  base64Tx: string,
  wallet: Keypair,
  connection: Connection,
  cluster: SolanaCluster,
  expected: ExpectedTransaction,
  onSend?: (sent: SentTransaction) => void,
  wait = true,
): Promise<string> {
  const tx = Transaction.from(Buffer.from(base64Tx, "base64"));
  verifyServerTransaction(tx, cluster, wallet.publicKey, expected);
  // Signed over the blockhash read here, so `lastValidBlockHeight` is the sent transaction's own expiry.
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.partialSign(wallet);
  const raw = tx.serialize();
  if (tx.signature === null) {
    throw new Error(`The ${expected.name} transaction carries no wallet signature after signing`);
  }
  const own = bs58.encode(tx.signature);
  onSend?.({ signature: own, lastValidBlockHeight });
  try {
    const signature = await connection.sendRawTransaction(raw, {
      skipPreflight: false,
    });
    if (!wait) return signature;
    let value: { err: unknown };
    try {
      ({ value } = await connection.confirmTransaction(
        { signature, blockhash, lastValidBlockHeight },
        "confirmed",
      ));
    } catch (err) {
      const failure = err instanceof Error ? null : transactionErrorJson(err);
      if (failure === null) throw err;
      return await settleByStatus(connection, signature, err, failure);
    }
    if (value.err !== null) throw executionFailed(signature, value.err);
    return signature;
  } catch (err) {
    const thrown = err instanceof Error ? err : notAnError(err);
    attachToError(thrown, "signature", own);
    throw thrown;
  }
}

/** The market operator's canonical token account for `mint`, the account a release pays its part to. */
export function operatorTokenAccount(mint: PublicKey, operator: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(
    mint,
    operator,
    true,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
}

// The account a release appends for an escrow with an operator fee: writable, not a signer.
function operatorAccounts(mint: PublicKey, operator: PublicKey | undefined) {
  return operator === undefined
    ? []
    : [{ pubkey: operatorTokenAccount(mint, operator), isSigner: false, isWritable: true }];
}

/**
 * An unsigned `release_payment` the buyer signs; account order is the IDL's `ReleasePayment`. With
 * `operator` (an escrow with an operator fee), the operator's canonical token account is appended
 * last, writable; no account is created for it.
 */
export async function buildReleasePaymentTx(params: {
  buyer: PublicKey;
  escrowPda: PublicKey;
  worker: PublicKey;
  mint: PublicKey;
  treasury: PublicKey;
  connection: Connection;
  cluster: SolanaCluster;
  /** The decision memo, appended as one SPL Memo instruction after `release_payment`. */
  memo?: string;
  /** The escrow's market operator, given only when its operator fee is above zero. */
  operator?: PublicKey;
}): Promise<string> {
  const { buyer, escrowPda, worker, mint, treasury, connection, cluster, memo, operator } = params;
  const programId = resolveProgramId(cluster);

  const platformConfig = derivePlatformConfigPda(programId);
  const vault = getAssociatedTokenAddressSync(
    mint,
    escrowPda,
    true,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
  const workerAta = getAssociatedTokenAddressSync(
    mint,
    worker,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
  // The treasury is a Squads vault, a PDA: an off-curve owner must be allowed.
  const treasuryAta = getAssociatedTokenAddressSync(
    mint,
    treasury,
    true,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );

  const ix = new TransactionInstruction({
    programId: programId,
    keys: [
      { pubkey: buyer, isSigner: true, isWritable: true },
      { pubkey: platformConfig, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: escrowPda, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: workerAta, isSigner: false, isWritable: true },
      { pubkey: treasuryAta, isSigner: false, isWritable: true },
      { pubkey: worker, isSigner: false, isWritable: false },
      { pubkey: treasury, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ...operatorAccounts(mint, operator),
    ],
    data: Buffer.from(ESCROW_INSTRUCTIONS.release_payment.discriminator),
  });

  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction();
  tx.recentBlockhash = blockhash;
  tx.feePayer = buyer;

  tx.add(createAssociatedTokenAccountIdempotentInstruction(buyer, workerAta, worker, mint));
  tx.add(createAssociatedTokenAccountIdempotentInstruction(buyer, treasuryAta, treasury, mint));
  tx.add(ix);
  if (memo !== undefined) tx.add(memoInstruction(memo));
  return tx.serialize({ requireAllSignatures: false }).toString("base64");
}

/**
 * An unsigned `evaluator_release` a third-party evaluator signs; account order is the IDL's
 * `EvaluatorRelease`. The worker's and the treasury's token accounts are created first if missing,
 * paid by the evaluator; with `operator`, the operator's canonical token account is appended last,
 * writable, and no account is created for it.
 */
export async function buildEvaluatorReleaseTx(params: {
  evaluator: PublicKey;
  escrowPda: PublicKey;
  worker: PublicKey;
  buyer: PublicKey;
  mint: PublicKey;
  treasury: PublicKey;
  connection: Connection;
  cluster: SolanaCluster;
  /** The decision memo, appended as one SPL Memo instruction after `evaluator_release`. */
  memo?: string;
  /** The escrow's market operator, given only when its operator fee is above zero. */
  operator?: PublicKey;
}): Promise<string> {
  const { evaluator, escrowPda, worker, buyer, mint, treasury, connection, cluster } = params;
  const programId = resolveProgramId(cluster);
  const ata = (owner: PublicKey): PublicKey =>
    getAssociatedTokenAddressSync(mint, owner, true, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID);
  const workerAta = ata(worker);
  const treasuryAta = ata(treasury);
  const ix = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: evaluator, isSigner: true, isWritable: false },
      { pubkey: derivePlatformConfigPda(programId), isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: escrowPda, isSigner: false, isWritable: true },
      { pubkey: ata(escrowPda), isSigner: false, isWritable: true },
      { pubkey: workerAta, isSigner: false, isWritable: true },
      { pubkey: treasuryAta, isSigner: false, isWritable: true },
      { pubkey: worker, isSigner: false, isWritable: false },
      { pubkey: treasury, isSigner: false, isWritable: false },
      { pubkey: buyer, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ...operatorAccounts(mint, params.operator),
    ],
    data: Buffer.from(ESCROW_INSTRUCTIONS.evaluator_release.discriminator),
  });
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction();
  tx.recentBlockhash = blockhash;
  tx.feePayer = evaluator;
  tx.add(createAssociatedTokenAccountIdempotentInstruction(evaluator, workerAta, worker, mint));
  tx.add(createAssociatedTokenAccountIdempotentInstruction(evaluator, treasuryAta, treasury, mint));
  tx.add(ix);
  if (params.memo !== undefined) tx.add(memoInstruction(params.memo));
  return tx.serialize({ requireAllSignatures: false }).toString("base64");
}

/**
 * An unsigned `reject_deliverable` the evaluator signs; account order is the IDL's
 * `RejectDeliverable`. The buyer's canonical token account, which the program requires to exist, is
 * created first if missing, paid by the evaluator.
 */
export async function buildRejectDeliverableTx(params: {
  evaluator: PublicKey;
  escrowPda: PublicKey;
  buyer: PublicKey;
  mint: PublicKey;
  connection: Connection;
  cluster: SolanaCluster;
}): Promise<string> {
  const { evaluator, escrowPda, buyer, mint, connection, cluster } = params;
  const programId = resolveProgramId(cluster);
  const ata = (owner: PublicKey): PublicKey =>
    getAssociatedTokenAddressSync(mint, owner, true, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID);
  const buyerAta = ata(buyer);
  const ix = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: evaluator, isSigner: true, isWritable: false },
      { pubkey: derivePlatformConfigPda(programId), isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: escrowPda, isSigner: false, isWritable: true },
      { pubkey: ata(escrowPda), isSigner: false, isWritable: true },
      { pubkey: buyerAta, isSigner: false, isWritable: true },
      { pubkey: buyer, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(ESCROW_INSTRUCTIONS.reject_deliverable.discriminator),
  });
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction();
  tx.recentBlockhash = blockhash;
  tx.feePayer = evaluator;
  tx.add(createAssociatedTokenAccountIdempotentInstruction(evaluator, buyerAta, buyer, mint));
  tx.add(ix);
  return tx.serialize({ requireAllSignatures: false }).toString("base64");
}

// A termed create's terms (an open job, the settlement mode, the review window, the evaluator, the
// market and the fee ceiling): the checks made before any read or request, the members its POST body
// carries, the terms its transaction must carry, and the 201's echo of them.
// The members that make a create termed: one present (not undefined), or a null worker, and the
// create carries terms.
const CREATE_TERM_MEMBERS = [
  "settlementMode",
  "reviewWindowSeconds",
  "evaluator",
  "marketplaceId",
  "maxFeeBps",
] as const;

const U16_MAX = 0xffff;

/** The term members a create was given (each present, not undefined), as its POST body carries them. */
export function givenCreateTerms(params: CreateEscrowParams): Record<string, unknown> {
  return Object.fromEntries(
    CREATE_TERM_MEMBERS.filter((member) => params[member] !== undefined).map((member) => [
      member,
      params[member],
    ]),
  );
}

/** A termed create's terms, absent members at their defaults, as the SDK expects them built. */
export interface CreateTerms {
  assignedWorker: string | null;
  settlementMode: SettlementMode;
  reviewWindowSeconds: number;
  evaluator: string;
  marketplaceId: string | null;
  maxFeeBps: number;
}

/** Whether a create carries terms: a null worker, or any term member present (not undefined). */
export function isTermedCreate(params: CreateEscrowParams): boolean {
  return (
    params.assignedWorker === null ||
    CREATE_TERM_MEMBERS.some((member) => params[member] !== undefined)
  );
}

const invalidParams = (message: string): EscroError => new EscroError(message, "VALIDATION_ERROR");

// The API's issue text for the same refusal (its `details[].message` at path `assignedWorker`), verbatim.
const OPEN_JOB_NEEDS_MARKET =
  "an open job (assignedWorker null) is created only in a market: give marketplaceId and maxFeeBps";

const isWholeIn = (value: unknown, min: number, max: number): boolean =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

// A termed create's members, checked before any read or request: each within the program's bounds,
// and no role the authority matrix forbids (another evaluator only under refund; the buyer never the
// worker; the worker never the evaluator). The values are read as unknown: an untyped caller can pass
// anything.
export function assertCreateTerms(params: CreateEscrowParams, wallet: string): void {
  for (const member of CREATE_TERM_MEMBERS) {
    if ((params[member] as unknown) === null) {
      throw invalidParams(`${member} is null: give it or leave it out`);
    }
  }
  if (params.assignedWorker === null && params.marketplaceId === undefined) {
    throw invalidParams(OPEN_JOB_NEEDS_MARKET);
  }
  const mode: unknown = params.settlementMode;
  if (mode !== undefined && mode !== "release" && mode !== "refund") {
    throw invalidParams('settlementMode must be "release" or "refund"');
  }
  const window: unknown = params.reviewWindowSeconds;
  if (window !== undefined && !isWholeIn(window, 1, MAX_REVIEW_WINDOW_SECONDS)) {
    throw invalidParams(
      `reviewWindowSeconds must be whole seconds from 1 to ${String(MAX_REVIEW_WINDOW_SECONDS)}`,
    );
  }
  const evaluator: unknown = params.evaluator;
  if (evaluator !== undefined && (typeof evaluator !== "string" || !isCanonicalPubkey(evaluator))) {
    throw invalidParams("evaluator must be a base-58 public key");
  }
  const market: unknown = params.marketplaceId;
  if (market !== undefined) {
    const bytes = typeof market === "string" ? new TextEncoder().encode(market).length : 0;
    if (
      typeof market !== "string" ||
      bytes < 1 ||
      bytes > MAX_MARKET_ID_BYTES ||
      market.includes("\u0000")
    ) {
      throw invalidParams(
        `marketplaceId must be 1 to ${String(MAX_MARKET_ID_BYTES)} UTF-8 bytes with no U+0000`,
      );
    }
    if (params.maxFeeBps === undefined) {
      throw invalidParams("marketplaceId needs maxFeeBps, the most fee the buyer accepts");
    }
  }
  const ceiling: unknown = params.maxFeeBps;
  if (ceiling !== undefined && !isWholeIn(ceiling, 0, U16_MAX)) {
    throw invalidParams(`maxFeeBps must be a whole number from 0 to ${String(U16_MAX)}`);
  }
  const named = params.evaluator ?? wallet;
  if ((params.settlementMode ?? "release") === "release" && named !== wallet) {
    throw invalidParams(
      'under settlementMode "release" the evaluator is the buyer: name another evaluator only under "refund"',
    );
  }
  if (params.assignedWorker === wallet) {
    throw invalidParams("assignedWorker must not be the buyer's own wallet");
  }
  if (params.assignedWorker === named) {
    throw invalidParams("the evaluator must not be the assigned worker");
  }
}

// The terms a 201 echoes must be the ones asked for, member by member: an API that predates terms
// drops them and builds a default job the buyer never asked for.
export function termsRecorded(served: unknown, expected: CreateTerms): boolean {
  if (typeof served !== "object" || served === null) return false;
  const echoed = served as Record<string, unknown>;
  return (Object.keys(expected) as (keyof CreateTerms)[]).every(
    (member) => echoed[member] === expected[member],
  );
}

/**
 * The terms a termed create's transaction must carry, computed by the SDK from the caller's params:
 * each absent member at its default (`release`, ONCHAIN_TIMEOUT_SECONDS, the wallet as evaluator, no
 * market) and `ceiling` the fee ceiling sent.
 */
export function createTermsOf(
  params: CreateEscrowParams,
  wallet: string,
  ceiling: number,
): CreateTerms {
  return {
    assignedWorker: params.assignedWorker,
    settlementMode: params.settlementMode ?? "release",
    reviewWindowSeconds: params.reviewWindowSeconds ?? ONCHAIN_TIMEOUT_SECONDS,
    evaluator: params.evaluator ?? wallet,
    marketplaceId: params.marketplaceId ?? null,
    maxFeeBps: ceiling,
  };
}
