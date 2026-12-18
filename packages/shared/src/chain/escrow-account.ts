// The EscrowAccount layouts an off-chain reader decodes by, and their one decoder: the allocation
// and pre-version size tables, the version-1 body's fields, the version-2 terms tail, and the
// decode that dispatches on the version byte. Runtime imports are bs58 and config.ts only (no web3,
// no Anchor); the root, ./solana and ./server never reach this file.
import bs58 from "bs58";

import { ESCROW_READABLE_VERSIONS, ONCHAIN_TIMEOUT_SECONDS } from "../config.js";
import type { SettlementMode } from "../types/x402.js";

/**
 * The allocation of each readable EscrowAccount version: 8 plus the layout's `INIT_SPACE`
 * (version 1 `EscrowAccountV1`, version 2 `EscrowAccount`). MIRROR of the program's compile-time
 * `INIT_SPACE` locks; a test reads the program source and fails on drift.
 */
export const ESCROW_ACCOUNT_ALLOCATIONS = { 1: 537, 2: 672 } as const;

/**
 * The two devnet EscrowAccount layouts that predate the version byte (devnet's legacy accounts):
 * byte 8 of such an account is the first byte of its buyer key, so a reader recognises these sizes
 * before it reads a version byte.
 */
export const PRE_VERSION_ESCROW_ACCOUNT_SIZES = [463, 536] as const;

/**
 * The time gates of the `e2e-short-timeouts` build the localnet stack deploys. MIRROR of the
 * `#[cfg(feature = "e2e-short-timeouts")]` forms of `REFUND_GRACE_SECONDS` (refund_buyer.rs) and
 * `TIMEOUT_SECONDS` (timeout_release.rs); a test reads the program source and fails on drift.
 */
export const E2E_SHORT_REFUND_GRACE_SECONDS = 2 as const;
export const E2E_SHORT_TIMEOUT_SECONDS = 8 as const;

/** sha256("account:EscrowAccount")[0..8]; locked to the frozen version-1 IDL by a test. */
export const ESCROW_ACCOUNT_DISCRIMINATOR: readonly number[] = [36, 69, 48, 18, 128, 225, 125, 135];

/** The program's `EscrowState` variants, IDL names, in discriminant order. */
export const ESCROW_ACCOUNT_STATES = [
  "Created",
  "Funded",
  "InProgress",
  "Submitted",
  "Completed",
  "Disputed",
  "Refunded",
] as const;
export type EscrowAccountState = (typeof ESCROW_ACCOUNT_STATES)[number];

export type EscrowFieldKind =
  | "u8"
  | "u16"
  | "u32"
  | "u64"
  | "i64"
  | "pubkey"
  | "bytes32"
  | "string"
  | "option<pubkey>"
  | "option<string>"
  | "option<i64>"
  | "state"
  | "settlement_mode";

interface EscrowField {
  readonly name: string;
  readonly kind: EscrowFieldKind;
}

/** The version-1 body (`EscrowAccountV1`), IDL names in stored order: the decode walks this list. */
export const ESCROW_ACCOUNT_V1_FIELDS: readonly EscrowField[] = [
  { name: "version", kind: "u8" },
  { name: "buyer", kind: "pubkey" },
  { name: "assigned_worker", kind: "option<pubkey>" },
  { name: "task_id", kind: "string" },
  { name: "amount_usdc", kind: "u64" },
  { name: "fee_bps", kind: "u16" },
  { name: "deadline", kind: "i64" },
  { name: "spec_hash", kind: "string" },
  { name: "deliverable_hash", kind: "option<string>" },
  { name: "proof_uri", kind: "option<string>" },
  { name: "state", kind: "state" },
  { name: "created_at", kind: "i64" },
  { name: "updated_at", kind: "i64" },
  { name: "submitted_at", kind: "option<i64>" },
  { name: "min_amount", kind: "u64" },
  { name: "bump", kind: "u8" },
  { name: "marketplace_id", kind: "option<string>" },
  { name: "referrer_wallet", kind: "option<pubkey>" },
  { name: "referrer_bps", kind: "u16" },
];

/** Version 2's `EscrowTerms` tail, Rust names in stored order, read directly after the body. */
export const ESCROW_TERMS_FIELDS: readonly EscrowField[] = [
  { name: "settlement_mode", kind: "settlement_mode" },
  { name: "review_window_seconds", kind: "u32" },
  { name: "evaluator", kind: "pubkey" },
  { name: "payout_network", kind: "bytes32" },
  { name: "operator", kind: "pubkey" },
  { name: "operator_fee_bps", kind: "u16" },
  { name: "arbitrator", kind: "pubkey" },
];

/** `SettlementMode`'s Borsh byte per variant (`Release` = 0, `Refund` = 1). */
export const SETTLEMENT_MODE_BYTES = { release: 0, refund: 1 } as const;

const ZERO_KEY = bs58.encode(new Uint8Array(32));
const ZERO_HEX32 = "0".repeat(64);
const MAX_U32 = 0xffffffff;

export interface EscrowTerms {
  settlementMode: SettlementMode;
  reviewWindowSeconds: number;
  evaluator: string;
  /** 64 lowercase hex characters (32 bytes). */
  payoutNetwork: string;
  /** Base58; the all-zero key means no operator. */
  operator: string;
  operatorFeeBps: number;
  /** Base58; the all-zero key means the platform's admin_authority. */
  arbitrator: string;
}

export type EscrowReadableVersion = (typeof ESCROW_READABLE_VERSIONS)[number];

export interface DecodedEscrowAccount {
  version: EscrowReadableVersion;
  buyer: string;
  assignedWorker: string | null;
  taskId: string;
  amountUsdc: bigint;
  feeBps: number;
  deadline: bigint;
  specHash: string;
  deliverableHash: string | null;
  proofUri: string | null;
  state: EscrowAccountState;
  createdAt: bigint;
  updatedAt: bigint;
  submittedAt: bigint | null;
  minAmount: bigint;
  bump: number;
  marketplaceId: string | null;
  referrerWallet: string | null;
  referrerBps: number;
  terms: EscrowTerms;
}

/**
 * The terms a version-1 escrow presents: the one off-chain copy of the program's
 * `v1_default_terms` (`Release`, the build's window, the buyer as evaluator, the rest zero).
 */
export function v1DefaultTerms(buyer: string, v1ReviewWindowSeconds: number): EscrowTerms {
  if (
    !Number.isInteger(v1ReviewWindowSeconds) ||
    v1ReviewWindowSeconds < 1 ||
    v1ReviewWindowSeconds > MAX_U32
  ) {
    throw new RangeError(
      `version-1 review window ${String(v1ReviewWindowSeconds)} is not an integer in 1..${String(MAX_U32)}`,
    );
  }
  return {
    settlementMode: "release",
    reviewWindowSeconds: v1ReviewWindowSeconds,
    evaluator: buyer,
    payoutNetwork: ZERO_HEX32,
    operator: ZERO_KEY,
    operatorFeeBps: 0,
    arbitrator: ZERO_KEY,
  };
}

export type EscrowAccountRefusal = "discriminator" | "pre-version" | "version" | "size" | "layout";

/** An account the decoder refuses: its message names the reason, the length, and the version byte and field when known. */
export class EscrowAccountDecodeError extends Error {
  readonly reason: EscrowAccountRefusal;
  readonly dataLength: number;
  /** `data[8]` when it was read, else null. */
  readonly version: number | null;
  /** The field the walk failed on (`layout` only), else null. */
  readonly field: string | null;

  constructor(
    reason: EscrowAccountRefusal,
    dataLength: number,
    version: number | null,
    field: string | null,
    detail: string,
  ) {
    const at = [
      `${String(dataLength)} bytes`,
      ...(version === null ? [] : [`version ${String(version)}`]),
      ...(field === null ? [] : [`field ${field}`]),
    ].join(", ");
    super(`${reason}: ${at}: ${detail}`);
    this.name = "EscrowAccountDecodeError";
    this.reason = reason;
    this.dataLength = dataLength;
    this.version = version;
    this.field = field;
  }
}

type FieldValue = number | bigint | string | null;

/** One stored field's bytes: from `start` to `end` (exclusive), offsets from the account's byte 0. */
export interface EscrowAccountFieldSpan {
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

/** A Borsh walk over one account from byte 8; a read past the data is a `layout` refusal naming the field. */
class Walk {
  private at = 8;
  private readonly values = new Map<string, FieldValue>();
  readonly spans: EscrowAccountFieldSpan[] = [];
  private readonly utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  private readonly data: Uint8Array;
  private readonly version: number;

  constructor(data: Uint8Array, version: number) {
    this.data = data;
    this.version = version;
  }

  fields(list: readonly EscrowField[]): void {
    for (const { name, kind } of list) {
      const start = this.at;
      this.values.set(name, this.read(name, kind));
      this.spans.push({ name, start, end: this.at });
    }
  }

  private refuse(field: string, detail: string): EscrowAccountDecodeError {
    return new EscrowAccountDecodeError("layout", this.data.length, this.version, field, detail);
  }

  private take(field: string, n: number): Uint8Array {
    if (this.at + n > this.data.length) {
      throw this.refuse(
        field,
        `${String(n)} bytes at offset ${String(this.at)} run past the account`,
      );
    }
    const bytes = this.data.subarray(this.at, this.at + n);
    this.at += n;
    return bytes;
  }

  private view(field: string, n: number): DataView {
    const bytes = this.take(field, n);
    return new DataView(bytes.buffer, bytes.byteOffset, n);
  }

  private optionTag(field: string): boolean {
    const tag = this.view(field, 1).getUint8(0);
    if (tag > 1) throw this.refuse(field, `option tag ${String(tag)} is neither 0 nor 1`);
    return tag === 1;
  }

  private read(field: string, kind: EscrowFieldKind): FieldValue {
    switch (kind) {
      case "u8":
        return this.view(field, 1).getUint8(0);
      case "u16":
        return this.view(field, 2).getUint16(0, true);
      case "u32":
        return this.view(field, 4).getUint32(0, true);
      case "u64":
        return this.view(field, 8).getBigUint64(0, true);
      case "i64":
        return this.view(field, 8).getBigInt64(0, true);
      case "pubkey":
        return bs58.encode(this.take(field, 32));
      case "bytes32":
        return Array.from(this.take(field, 32), (b) => b.toString(16).padStart(2, "0")).join("");
      case "string": {
        const length = this.view(field, 4).getUint32(0, true);
        const bytes = this.take(field, length);
        try {
          return this.utf8.decode(bytes);
        } catch {
          throw this.refuse(field, "the string is not valid UTF-8");
        }
      }
      case "option<pubkey>":
        return this.optionTag(field) ? this.read(field, "pubkey") : null;
      case "option<string>":
        return this.optionTag(field) ? this.read(field, "string") : null;
      case "option<i64>":
        return this.optionTag(field) ? this.read(field, "i64") : null;
      case "state": {
        const byte = this.view(field, 1).getUint8(0);
        const state = ESCROW_ACCOUNT_STATES[byte];
        if (state === undefined) throw this.refuse(field, `state byte ${String(byte)}`);
        return state;
      }
      case "settlement_mode": {
        const byte = this.view(field, 1).getUint8(0);
        if (byte === SETTLEMENT_MODE_BYTES.release) return "release";
        if (byte === SETTLEMENT_MODE_BYTES.refund) return "refund";
        throw this.refuse(field, `settlement mode byte ${String(byte)}`);
      }
    }
  }

  private value(name: string): FieldValue {
    if (!this.values.has(name)) throw new Error(`EscrowAccount field ${name} was not read`);
    return this.values.get(name) ?? null;
  }

  num(name: string): number {
    const v = this.value(name);
    if (typeof v !== "number") throw new Error(`EscrowAccount field ${name} is not a number`);
    return v;
  }

  big(name: string): bigint {
    const v = this.value(name);
    if (typeof v !== "bigint")
      throw new Error(`EscrowAccount field ${name} is not a 64-bit integer`);
    return v;
  }

  str(name: string): string {
    const v = this.value(name);
    if (typeof v !== "string") throw new Error(`EscrowAccount field ${name} is not a string`);
    return v;
  }

  optStr(name: string): string | null {
    return this.value(name) === null ? null : this.str(name);
  }

  optBig(name: string): bigint | null {
    return this.value(name) === null ? null : this.big(name);
  }

  state(): EscrowAccountState {
    const v = this.str("state");
    const state = ESCROW_ACCOUNT_STATES.find((s) => s === v);
    if (state === undefined) throw new Error(`EscrowAccount state ${v} is not a variant`);
    return state;
  }

  settlementMode(): SettlementMode {
    const v = this.str("settlement_mode");
    if (v !== "release" && v !== "refund") {
      throw new Error(`EscrowAccount settlement mode ${v} is not a variant`);
    }
    return v;
  }
}

function isReadableVersion(byte: number): byte is EscrowReadableVersion {
  return (ESCROW_READABLE_VERSIONS as readonly number[]).includes(byte);
}

/**
 * The checks and the walk every EscrowAccount read takes: the discriminator, then the pre-version
 * sizes, then `data[8]` against the readable versions and the length against that version's
 * allocation, then a Borsh walk of the version-1 body and, on version 2, the terms tail directly
 * after it. Nothing after the body (version 1) or the tail (version 2) is read.
 */
function walkEscrowAccount(data: Uint8Array): { walk: Walk; version: EscrowReadableVersion } {
  const length = data.length;
  if (length < 8 || ESCROW_ACCOUNT_DISCRIMINATOR.some((byte, i) => data[i] !== byte)) {
    throw new EscrowAccountDecodeError(
      "discriminator",
      length,
      null,
      null,
      "not the EscrowAccount discriminator",
    );
  }
  if ((PRE_VERSION_ESCROW_ACCOUNT_SIZES as readonly number[]).includes(length)) {
    throw new EscrowAccountDecodeError(
      "pre-version",
      length,
      null,
      null,
      "a layout that predates the version byte",
    );
  }
  const versionByte = data[8];
  if (versionByte === undefined) {
    throw new EscrowAccountDecodeError("size", length, null, null, "no version byte");
  }
  if (!isReadableVersion(versionByte)) {
    throw new EscrowAccountDecodeError(
      "version",
      length,
      versionByte,
      null,
      `not a readable version (${ESCROW_READABLE_VERSIONS.join(", ")})`,
    );
  }
  const allocation = ESCROW_ACCOUNT_ALLOCATIONS[versionByte];
  if (length !== allocation) {
    throw new EscrowAccountDecodeError(
      "size",
      length,
      versionByte,
      null,
      `version ${String(versionByte)} is allocated ${String(allocation)} bytes`,
    );
  }

  const walk = new Walk(data, versionByte);
  walk.fields(ESCROW_ACCOUNT_V1_FIELDS);
  if (versionByte === 2) walk.fields(ESCROW_TERMS_FIELDS);
  return { walk, version: versionByte };
}

/**
 * Decode an EscrowAccount by its version byte, through the checks and the walk of
 * {@link walkEscrowAccount}. A version-1 account presents the default terms at the caller's
 * version-1 window, which has no default.
 */
export function decodeEscrowAccount(
  data: Uint8Array,
  opts: { v1ReviewWindowSeconds: number },
): DecodedEscrowAccount {
  const { walk, version: versionByte } = walkEscrowAccount(data);
  const buyer = walk.str("buyer");
  const terms: EscrowTerms =
    versionByte === 1
      ? v1DefaultTerms(buyer, opts.v1ReviewWindowSeconds)
      : {
          settlementMode: walk.settlementMode(),
          reviewWindowSeconds: walk.num("review_window_seconds"),
          evaluator: walk.str("evaluator"),
          payoutNetwork: walk.str("payout_network"),
          operator: walk.str("operator"),
          operatorFeeBps: walk.num("operator_fee_bps"),
          arbitrator: walk.str("arbitrator"),
        };
  return {
    version: versionByte,
    buyer,
    assignedWorker: walk.optStr("assigned_worker"),
    taskId: walk.str("task_id"),
    amountUsdc: walk.big("amount_usdc"),
    feeBps: walk.num("fee_bps"),
    deadline: walk.big("deadline"),
    specHash: walk.str("spec_hash"),
    deliverableHash: walk.optStr("deliverable_hash"),
    proofUri: walk.optStr("proof_uri"),
    state: walk.state(),
    createdAt: walk.big("created_at"),
    updatedAt: walk.big("updated_at"),
    submittedAt: walk.optBig("submitted_at"),
    minAmount: walk.big("min_amount"),
    bump: walk.num("bump"),
    marketplaceId: walk.optStr("marketplace_id"),
    referrerWallet: walk.optStr("referrer_wallet"),
    referrerBps: walk.num("referrer_bps"),
    terms,
  };
}

/**
 * Each stored field's byte span, in stored order: the version-1 body's fields and, on version 2,
 * the terms tail's. The same checks and walk as {@link decodeEscrowAccount}, so it refuses exactly
 * what the decoder refuses, with the same reason.
 */
export function escrowAccountFieldSpans(data: Uint8Array): readonly EscrowAccountFieldSpan[] {
  return walkEscrowAccount(data).walk.spans;
}

/**
 * The review windows a default job is written with: the program's `TIMEOUT_SECONDS`, and on the
 * `e2e-short-timeouts` build localnet runs, its short form. The default-job predicate reads an
 * account's stored terms the same way whichever create wrote them. No deployed build writes the
 * short window, so on a deployed cluster the review-window gate is the 24-hour window alone.
 */
export const DEFAULT_JOB_REVIEW_WINDOWS: readonly number[] = [
  ONCHAIN_TIMEOUT_SECONDS,
  E2E_SHORT_TIMEOUT_SECONDS,
];

/** Each tail field's IDL name and its `EscrowTerms` key, in stored order (`ESCROW_TERMS_FIELDS`). */
const TERM_KEYS: readonly (readonly [string, keyof EscrowTerms])[] = [
  ["settlement_mode", "settlementMode"],
  ["review_window_seconds", "reviewWindowSeconds"],
  ["evaluator", "evaluator"],
  ["payout_network", "payoutNetwork"],
  ["operator", "operator"],
  ["operator_fee_bps", "operatorFeeBps"],
  ["arbitrator", "arbitrator"],
];

/**
 * The terms of `account` that differ from the default job's (`Release`, a window in
 * `DEFAULT_JOB_REVIEW_WINDOWS`, the buyer as evaluator, the rest zero, no market stamp), by IDL
 * name in stored order: the tail's fields, then `marketplace_id`. Empty for every version-1
 * account, whose terms are the default by construction, and for a version-2 default job. A reader
 * that assumes version 1's terms reads a version-2 account only when this is empty.
 */
export function nonDefaultJobTerms(account: DecodedEscrowAccount): readonly string[] {
  if (account.version === 1) return [];
  const { terms } = account;
  const window = DEFAULT_JOB_REVIEW_WINDOWS.includes(terms.reviewWindowSeconds)
    ? terms.reviewWindowSeconds
    : ONCHAIN_TIMEOUT_SECONDS;
  const expected = v1DefaultTerms(account.buyer, window);
  const found = TERM_KEYS.filter(([, key]) => terms[key] !== expected[key]).map(([name]) => name);
  return account.marketplaceId === null ? found : [...found, "marketplace_id"];
}
