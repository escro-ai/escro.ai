import type { VersionedTransactionResponse } from "@solana/web3.js";

import type { SettlementCause } from "./types/escrow.js";

/**
 * The single escrow-instruction table: every instruction that acts on one
 * escrow account, with its Anchor discriminator, the account indices of the
 * escrow PDA and the signing actor, and the settlement cause for the settling
 * instructions (null for the lifecycle ones). A test locks it to the program's
 * committed IDL. Remaining per-package copies migrate here.
 */
export const ESCROW_INSTRUCTION_NAMES = [
  "create_escrow",
  "claim_task",
  "submit_deliverable",
  "raise_dispute",
  "cancel_escrow",
  "release_payment",
  "timeout_release",
  "refund_buyer",
  "arbitration_release",
  "arbitration_refund",
  "create_escrow_with_terms",
  "evaluator_release",
  "reject_deliverable",
  "timeout_refund",
] as const;

export type EscrowInstructionName = (typeof ESCROW_INSTRUCTION_NAMES)[number];

export interface EscrowInstructionSpec {
  readonly discriminator: Uint8Array;
  readonly escrowAccountIndex: number;
  readonly signerAccountIndex: number;
  readonly cause: SettlementCause | null;
}

function spec(
  discriminator: number[],
  escrowAccountIndex: number,
  cause: SettlementCause | null,
): EscrowInstructionSpec {
  return {
    discriminator: Uint8Array.from(discriminator),
    escrowAccountIndex,
    signerAccountIndex: 0,
    cause,
  };
}

export const ESCROW_INSTRUCTIONS: Readonly<Record<EscrowInstructionName, EscrowInstructionSpec>> = {
  create_escrow: spec([253, 215, 165, 116, 36, 108, 68, 80], 4, null),
  claim_task: spec([49, 222, 219, 238, 155, 68, 221, 136], 1, null),
  submit_deliverable: spec([38, 137, 64, 44, 237, 11, 125, 101], 1, null),
  raise_dispute: spec([41, 243, 1, 51, 150, 95, 246, 73], 1, null),
  cancel_escrow: spec([156, 203, 54, 179, 38, 72, 33, 21], 3, "CANCELLED"),
  release_payment: spec([24, 34, 191, 86, 145, 160, 183, 233], 3, "EXPLICIT_RELEASE"),
  timeout_release: spec([98, 176, 26, 12, 83, 105, 154, 68], 3, "TIMEOUT_RELEASE"),
  refund_buyer: spec([199, 139, 203, 146, 192, 150, 53, 218], 3, "DEADLINE_REFUND"),
  arbitration_release: spec([118, 157, 141, 26, 104, 117, 94, 229], 4, "ARBITRATION_RELEASE"),
  arbitration_refund: spec([255, 194, 84, 248, 185, 249, 120, 122], 4, "ARBITRATION_REFUND"),
  create_escrow_with_terms: spec([106, 208, 123, 25, 146, 121, 144, 189], 5, null),
  evaluator_release: spec([196, 54, 84, 10, 251, 168, 202, 77], 3, "EXPLICIT_RELEASE"),
  reject_deliverable: spec([79, 39, 42, 174, 74, 211, 205, 193], 3, "REJECTED"),
  timeout_refund: spec([194, 205, 141, 37, 231, 118, 147, 9], 3, "TIMEOUT_REFUND"),
};

/**
 * The committed IDL's instructions outside the escrow lifecycle table: platform, admin and market
 * configuration, and the reserved escrow-migration template, which always fails. A test locks the
 * escrow and non-escrow tables together to the IDL.
 */
export const NON_ESCROW_INSTRUCTION_NAMES = [
  "initialize_platform",
  "initialize_admin_config",
  "close_platform",
  "update_platform",
  "set_admin_authority",
  "migrate_escrow_v1_to_v2",
  "create_market",
  "propose_market_terms",
  "update_market",
  "deactivate_market",
  "replace_market_operator",
] as const;

export type NonEscrowInstructionName = (typeof NON_ESCROW_INSTRUCTION_NAMES)[number];

export const NON_ESCROW_INSTRUCTIONS: Readonly<Record<NonEscrowInstructionName, Uint8Array>> = {
  initialize_platform: Uint8Array.from([119, 201, 101, 45, 75, 122, 89, 3]),
  initialize_admin_config: Uint8Array.from([133, 214, 35, 2, 50, 232, 95, 164]),
  close_platform: Uint8Array.from([27, 145, 216, 122, 13, 15, 46, 201]),
  update_platform: Uint8Array.from([46, 78, 138, 189, 47, 163, 120, 85]),
  set_admin_authority: Uint8Array.from([72, 49, 37, 167, 149, 98, 49, 174]),
  migrate_escrow_v1_to_v2: Uint8Array.from([70, 76, 99, 21, 154, 50, 111, 221]),
  create_market: Uint8Array.from([103, 226, 97, 235, 200, 188, 251, 254]),
  propose_market_terms: Uint8Array.from([126, 230, 97, 4, 158, 82, 158, 249]),
  update_market: Uint8Array.from([153, 39, 2, 197, 179, 50, 199, 217]),
  deactivate_market: Uint8Array.from([247, 135, 253, 112, 164, 213, 136, 193]),
  replace_market_operator: Uint8Array.from([8, 195, 209, 132, 236, 145, 182, 57]),
};

/**
 * Instructions the program once had and no longer declares, so that history a backfill reads
 * still classifies: `sha256("global:claim_open_task")[..8]`.
 */
export const RETIRED_INSTRUCTIONS: Readonly<Record<"claim_open_task", Uint8Array>> = {
  claim_open_task: Uint8Array.from([31, 61, 16, 69, 194, 74, 72, 148]),
};

/**
 * The tag every Anchor IDL instruction opens with (`sha256("anchor:idl")[..8]` reversed). The
 * program builds with its IDL instructions, which any wallet can send (an `IdlCreateBuffer` needs
 * only a zeroed, program-owned account), so they are known and never hold a reader.
 */
export const ANCHOR_IDL_INSTRUCTION_TAG: Uint8Array = Uint8Array.from([
  64, 244, 188, 120, 167, 233, 105, 10,
]);

function opensWith(data: Uint8Array, prefix: Uint8Array): boolean {
  return data.length >= prefix.length && prefix.every((b, i) => data[i] === b);
}

/**
 * How the readers know an instruction of the program by its data: `escrow` for the escrow table,
 * `non_escrow` for the other IDL instructions, a retired one and the Anchor IDL family, `unknown`
 * for anything else (data under 8 bytes included): an instruction a later program build added.
 */
export function programInstructionKind(data: Uint8Array): "escrow" | "non_escrow" | "unknown" {
  if (data.length < 8) return "unknown";
  if (escrowInstructionName(data) !== null) return "escrow";
  const nonEscrow = [
    ...Object.values(NON_ESCROW_INSTRUCTIONS),
    ...Object.values(RETIRED_INSTRUCTIONS),
    ANCHOR_IDL_INSTRUCTION_TAG,
  ];
  return nonEscrow.some((d) => opensWith(data, d)) ? "non_escrow" : "unknown";
}

/** A landed transaction reduced to what instruction matching needs. */
export interface TransactionView {
  /** Static keys, then loaded writable, then loaded readonly addresses (base58). */
  readonly accountKeys: readonly string[];
  readonly instructions: readonly {
    readonly programIdIndex: number;
    readonly accountKeyIndexes: readonly number[];
    readonly data: Uint8Array;
  }[];
}

export interface EscrowInstructionMatch {
  name: EscrowInstructionName;
  /** The account at the instruction's signer index (base58). */
  signer: string;
  data: Uint8Array;
}

/** The table's entry whose discriminator opens `data`, of any program or escrow; null for none. */
export function escrowInstructionName(data: Uint8Array): EscrowInstructionName | null {
  for (const name of ESCROW_INSTRUCTION_NAMES) {
    const disc = ESCROW_INSTRUCTIONS[name].discriminator;
    if (disc.every((b, i) => data[i] === b)) return name;
  }
  return null;
}

/**
 * Every TOP-LEVEL instruction of `programId` in the transaction whose
 * discriminator is in the table and whose escrow account is `escrowPda`.
 * Instructions reached by CPI are not matched: settlement is classified from
 * top-level instructions only.
 */
export function findEscrowInstructions(
  view: TransactionView,
  opts: { programId: string; escrowPda: string },
): EscrowInstructionMatch[] {
  const matches: EscrowInstructionMatch[] = [];
  for (const ix of view.instructions) {
    if (view.accountKeys[ix.programIdIndex] !== opts.programId) continue;
    const name = escrowInstructionName(ix.data);
    if (name === null) continue;
    const entry = ESCROW_INSTRUCTIONS[name];
    const escrowKeyIndex = ix.accountKeyIndexes[entry.escrowAccountIndex];
    const signerKeyIndex = ix.accountKeyIndexes[entry.signerAccountIndex];
    if (escrowKeyIndex === undefined || signerKeyIndex === undefined) continue;
    if (view.accountKeys[escrowKeyIndex] !== opts.escrowPda) continue;
    const signer = view.accountKeys[signerKeyIndex];
    if (signer === undefined) continue;
    matches.push({ name, signer, data: ix.data });
  }
  return matches;
}

interface Base58Key {
  toBase58(): string;
}

/** The fields of a `getTransaction` response that {@link toTransactionView} reads. */
export interface TransactionResponseLike {
  transaction: {
    message: {
      staticAccountKeys: readonly Base58Key[];
      compiledInstructions: readonly {
        programIdIndex: number;
        accountKeyIndexes: readonly number[];
        data: Uint8Array;
      }[];
    };
  };
  meta: {
    loadedAddresses?: { writable: readonly Base58Key[]; readonly: readonly Base58Key[] };
  } | null;
}

// A web3 VersionedTransactionResponse is accepted as-is.
type _AcceptsWeb3Response = VersionedTransactionResponse extends TransactionResponseLike
  ? true
  : never;
const _acceptsWeb3Response: _AcceptsWeb3Response = true;
void _acceptsWeb3Response;

/** Adapt a landed (legacy or v0, lookup-table-aware) transaction to a {@link TransactionView}. */
export function toTransactionView(response: TransactionResponseLike): TransactionView {
  const { message } = response.transaction;
  const loaded = response.meta?.loadedAddresses;
  const accountKeys = [
    ...message.staticAccountKeys,
    ...(loaded?.writable ?? []),
    ...(loaded?.readonly ?? []),
  ].map((k) => k.toBase58());
  return { accountKeys, instructions: message.compiledInstructions };
}
