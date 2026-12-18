import bs58 from "bs58";
import { ESCROW_INSTRUCTIONS } from "./instructions.js";
import type { SettlementMode } from "./types/x402.js";

// The decoders invert the encoders: the SDK checks a server-built instruction through them
// before signing.

function borshString(s: string): Buffer {
  const bytes = Buffer.from(s, "utf8");
  const len = Buffer.allocUnsafe(4);
  len.writeUInt32LE(bytes.length, 0);
  return Buffer.concat([len, bytes]);
}

function borshU64(n: bigint): Buffer {
  const buf = Buffer.allocUnsafe(8);
  buf.writeBigUInt64LE(n, 0);
  return buf;
}

function borshI64(n: bigint): Buffer {
  const buf = Buffer.allocUnsafe(8);
  buf.writeBigInt64LE(n, 0);
  return buf;
}

function borshOption(payload: Buffer | null): Buffer {
  if (payload === null) return Buffer.from([0]);
  return Buffer.concat([Buffer.from([1]), payload]);
}

function disc(
  name: "create_escrow" | "create_escrow_with_terms" | "submit_deliverable" | "raise_dispute",
): Buffer {
  return Buffer.from(ESCROW_INSTRUCTIONS[name].discriminator);
}

export interface CreateEscrowArgs {
  taskId: string;
  amount: bigint;
  deadline: bigint;
  specHash: string;
  /** base58 on decode; raw 32 bytes on encode. */
  assignedWorker: string | null;
}

export function encodeCreateEscrowArgs(
  args: Omit<CreateEscrowArgs, "assignedWorker"> & { assignedWorker: Uint8Array | null },
): Buffer {
  return Buffer.concat([
    disc("create_escrow"),
    borshString(args.taskId),
    borshU64(args.amount),
    borshI64(args.deadline),
    borshString(args.specHash),
    borshOption(args.assignedWorker === null ? null : Buffer.from(args.assignedWorker)),
  ]);
}

/** `create_escrow_with_terms`'s ten parameters, in the program's Borsh order. */
export interface CreateEscrowWithTermsArgs {
  taskId: string;
  /** u64 micro-USDC. */
  amount: bigint;
  /** i64 Unix seconds. */
  deadline: bigint;
  specHash: string;
  /** base58 on decode; null: an open job. */
  assignedWorker: string | null;
  settlementMode: SettlementMode;
  /** u32. */
  reviewWindowSeconds: number;
  /** base58 on decode. */
  evaluator: string;
  marketplaceId: string | null;
  /** u16: a ceiling the program compares with the summed rate, never a fee it stores. */
  maxFeeBps: number;
}

// Each check takes the value as `unknown`: a caller outside TypeScript, or a cast, can pass any
// value, and one outside the field's width would otherwise wrap into a different term.
function key32(field: string, key: unknown): Buffer {
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw new Error(`${field} must be 32 bytes`);
  }
  return Buffer.from(key);
}

function uint(field: string, value: unknown, bits: 16 | 32): number {
  const max = 2 ** bits - 1;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) {
    throw new Error(`${field} must be an integer from 0 to ${String(max)}, got ${String(value)}`);
  }
  return value;
}

function bigRange(field: string, value: unknown, min: bigint, max: bigint): bigint {
  if (typeof value !== "bigint" || value < min || value > max) {
    throw new Error(
      `${field} must be a bigint from ${min.toString()} to ${max.toString()}, got ${String(value)}`,
    );
  }
  return value;
}

function modeByte(value: unknown): number {
  if (value === "release") return 0;
  if (value === "refund") return 1;
  throw new Error(`settlementMode must be "release" or "refund", got ${String(value)}`);
}

export function encodeCreateEscrowWithTermsArgs(
  args: Omit<CreateEscrowWithTermsArgs, "assignedWorker" | "evaluator"> & {
    assignedWorker: Uint8Array | null;
    evaluator: Uint8Array;
  },
): Buffer {
  const mode = modeByte(args.settlementMode);
  const amount = bigRange("amount", args.amount, 0n, 2n ** 64n - 1n);
  const deadline = bigRange("deadline", args.deadline, -(2n ** 63n), 2n ** 63n - 1n);
  const window = Buffer.allocUnsafe(4);
  window.writeUInt32LE(uint("reviewWindowSeconds", args.reviewWindowSeconds, 32), 0);
  const ceiling = Buffer.allocUnsafe(2);
  ceiling.writeUInt16LE(uint("maxFeeBps", args.maxFeeBps, 16), 0);
  return Buffer.concat([
    disc("create_escrow_with_terms"),
    borshString(args.taskId),
    borshU64(amount),
    borshI64(deadline),
    borshString(args.specHash),
    borshOption(args.assignedWorker === null ? null : key32("assignedWorker", args.assignedWorker)),
    Buffer.from([mode]),
    window,
    key32("evaluator", args.evaluator),
    borshOption(args.marketplaceId === null ? null : borshString(args.marketplaceId)),
    ceiling,
  ]);
}

export function encodeSubmitDeliverableArgs(args: {
  deliverableHash: string;
  proofUri: string | null;
}): Buffer {
  return Buffer.concat([
    disc("submit_deliverable"),
    borshString(args.deliverableHash),
    borshOption(args.proofUri === null ? null : borshString(args.proofUri)),
  ]);
}

export function encodeRaiseDisputeArgs(reason: string): Buffer {
  return Buffer.concat([disc("raise_dispute"), borshString(reason)]);
}

/** Sequential Borsh reader over instruction data, past the 8-byte discriminator. */
class Reader {
  private offset = 8;
  constructor(private readonly buf: Buffer) {}

  private take(n: number): Buffer {
    if (this.offset + n > this.buf.length) {
      throw new Error(
        `instruction data truncated: need ${String(n)} bytes at offset ${String(this.offset)}, have ${String(this.buf.length)}`,
      );
    }
    const out = this.buf.subarray(this.offset, this.offset + n);
    this.offset += n;
    return out;
  }

  u8(): number {
    return this.take(1).readUInt8(0);
  }
  u64(): bigint {
    return this.take(8).readBigUInt64LE(0);
  }
  i64(): bigint {
    return this.take(8).readBigInt64LE(0);
  }
  string(): string {
    const len = this.take(4).readUInt32LE(0);
    return this.take(len).toString("utf8");
  }
  option<T>(read: () => T): T | null {
    return this.u8() === 0 ? null : read();
  }
  bytes(n: number): Buffer {
    return this.take(n);
  }

  // The strict reads below accept only bytes their encoder emits, so a decode shows a verifying
  // client every byte the program reads (TERMS-UNSEEN).
  discriminator(expected: Buffer): void {
    if (this.buf.length < 8 || !this.buf.subarray(0, 8).equals(expected)) {
      throw new Error("instruction data does not start with the expected discriminator");
    }
  }
  u16(): number {
    return this.take(2).readUInt16LE(0);
  }
  u32(): number {
    return this.take(4).readUInt32LE(0);
  }
  strictString(field: string): string {
    const bytes = this.take(this.u32());
    try {
      return STRICT_UTF8.decode(bytes);
    } catch {
      throw new Error(`${field} is not valid UTF-8`);
    }
  }
  strictOption<T>(field: string, read: () => T): T | null {
    const tag = this.u8();
    if (tag === 0) return null;
    if (tag === 1) return read();
    throw new Error(`${field} has option tag ${String(tag)}, not 0 or 1`);
  }
  end(): void {
    if (this.offset !== this.buf.length) {
      throw new Error(
        `instruction data has ${String(this.buf.length - this.offset)} bytes after its last field`,
      );
    }
  }
}

// Fatal, so invalid bytes throw instead of decoding to U+FFFD; ignoreBOM, so a leading U+FEFF is
// kept and the string re-encodes to the bytes it came from.
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function decodeCreateEscrowArgs(data: Uint8Array): CreateEscrowArgs {
  const r = new Reader(Buffer.from(data));
  return {
    taskId: r.string(),
    amount: r.u64(),
    deadline: r.i64(),
    specHash: r.string(),
    assignedWorker: r.option(() => bs58.encode(r.bytes(32))),
  };
}

export function decodeCreateEscrowWithTermsArgs(data: Uint8Array): CreateEscrowWithTermsArgs {
  const r = new Reader(Buffer.from(data));
  r.discriminator(disc("create_escrow_with_terms"));
  const taskId = r.strictString("taskId");
  const amount = r.u64();
  const deadline = r.i64();
  const specHash = r.strictString("specHash");
  const assignedWorker = r.strictOption("assignedWorker", () => bs58.encode(r.bytes(32)));
  const modeByte = r.u8();
  let settlementMode: SettlementMode;
  if (modeByte === 0) settlementMode = "release";
  else if (modeByte === 1) settlementMode = "refund";
  else throw new Error(`settlementMode byte ${String(modeByte)} is not 0 or 1`);
  const reviewWindowSeconds = r.u32();
  const evaluator = bs58.encode(r.bytes(32));
  const marketplaceId = r.strictOption("marketplaceId", () => r.strictString("marketplaceId"));
  const maxFeeBps = r.u16();
  r.end();
  return {
    taskId,
    amount,
    deadline,
    specHash,
    assignedWorker,
    settlementMode,
    reviewWindowSeconds,
    evaluator,
    marketplaceId,
    maxFeeBps,
  };
}

export function decodeSubmitDeliverableArgs(data: Uint8Array): {
  deliverableHash: string;
  proofUri: string | null;
} {
  const r = new Reader(Buffer.from(data));
  return { deliverableHash: r.string(), proofUri: r.option(() => r.string()) };
}

export function decodeRaiseDisputeArgs(data: Uint8Array): { reason: string } {
  return { reason: new Reader(Buffer.from(data)).string() };
}

/** `amount_usdc` is numeric whole-USDC; the chain carries u64 micro-USDC. */
export function microToUsdcString(micro: bigint): string {
  const whole = micro / 1_000_000n;
  const frac = (micro % 1_000_000n).toString().padStart(6, "0");
  return `${whole.toString()}.${frac}`;
}
