// The devnet deploy tooling rewrites the devnet values after each devnet deploy; only the
// mainnet deploy tooling or a human mainnet bootstrap changes the mainnet values. The two
// clusters have distinct program ids and upgrade authorities, so a leaked devnet upgrade authority
// cannot upgrade mainnet.

export type SolanaCluster = "devnet" | "mainnet";

export const PROGRAM_ID_DEVNET = "EjLpJ3obUYk1f2KDensU7UdGBZTxSdxufm7CSnMA3H5C" as const;
export const PLATFORM_CONFIG_PDA_DEVNET = "5BYnq9YsCTaMxBLJhBn4TPnCQuxiHcG5eZ2ygLJBu9dc" as const;
export const DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" as const;
export const DEPLOYED_AT_DEVNET = "2026-08-15T17:24:37.149Z" as const;

export const PROGRAM_ID_MAINNET = "4CwLNRF4mFXutiBGjtMHQBxh8whW8T8EyvJXdRhY1rvr" as const;
export const PLATFORM_CONFIG_PDA_MAINNET = "7zPti535SmzvkdtmKaGR8w4niHLiEidWCqCaQXLbQvhn" as const;
export const MAINNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" as const;
// Pinned mainnet PlatformConfig values: the treasury and oracle authority the program is
// configured with.
export const MAINNET_TREASURY = "GSNa5eHUkKUp3RQr8vYbQx471FzWztfMsvhNhW2MUBVq" as const;
export const MAINNET_ORACLE_AUTHORITY = "G2Cr4PAJ58ZSYX2ceCMt2DtP1KBFXA9oYDtJJKZaKKJT" as const;
/** Mainnet PlatformConfig's `fee_bps`. Moved only by a reviewed commit, never by a deploy script. */
export const MAINNET_FEE_BPS = 50 as const;

/** The mainnet PlatformConfig fields `update_platform` can set. */
export interface MainnetPlatformConfigValues {
  readonly feeBps: number;
  readonly oracleAuthority: string;
  readonly treasury: string;
}

/**
 * The values a planned mainnet `update_platform` will set, declared before it executes so the
 * PlatformConfig watcher accepts them; undefined when none is planned. Cleared in the commit that
 * moves the current values to them.
 */
export const MAINNET_PLATFORM_CONFIG_NEXT:
  | Readonly<Partial<MainnetPlatformConfigValues>>
  | undefined = undefined;
// The 2-of-2 Squads vault: the treasury's address, named apart because the roles differ.
export const MAINNET_UPGRADE_AUTHORITY = "GSNa5eHUkKUp3RQr8vYbQx471FzWztfMsvhNhW2MUBVq" as const;
// The AdminConfig PDA, seeds [b"admin"] under PROGRAM_ID_MAINNET (a test derives it).
export const ADMIN_CONFIG_PDA_MAINNET = "9SoVXPDjKFKA6sEo5oVp1RHij2FKVR52SCvoD2ELDHgD" as const;
// MAINNET_TREASURY's associated token account for MAINNET_USDC_MINT (a test derives it).
export const MAINNET_TREASURY_USDC_ATA = "DAQfw4T3MzzfrWjkVy3mbWtWuUYVoaZThvsEF1RdM2kg" as const;

// An RPC proves its cluster by its genesis hash; the ops CLIs refuse a mismatch.
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" as const;
export const MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" as const;

/** Whether a cluster's API and SDK build an escrow create that carries terms. Moved only by a reviewed commit. */
export const ESCROW_TERMS_OPEN: Readonly<Record<SolanaCluster, boolean>> = {
  devnet: false,
  mainnet: false,
};

/**
 * True for a genesis hash that is neither cluster's (a local validator); else that cluster's entry
 * in `table`. The cluster is the RPC's genesis, never a request or deployment setting.
 */
export function escrowTermsOpen(
  genesisHash: string,
  table: Readonly<Record<SolanaCluster, boolean>> = ESCROW_TERMS_OPEN,
): boolean {
  if (genesisHash === DEVNET_GENESIS_HASH) return table.devnet;
  if (genesisHash === MAINNET_GENESIS_HASH) return table.mainnet;
  return true;
}

// CAIP-2 ids: `solana:` plus the first 32 characters of the genesis hash (a test locks them to
// the hashes above and to the binding's appendix, docs/specs/scheme_job_escrow_svm.md).
export const SOLANA_CAIP2_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" as const;
export const SOLANA_CAIP2_DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" as const;

/**
 * The x402 scheme strings of the escrow rail. The first is the one written on the wire; any later
 * one is an alias read with the same meaning (docs/specs/scheme_job_escrow.md, "The scheme name and
 * its alias").
 */
export const ESCROW_RAIL_SCHEMES = ["job-escrow", "on-delivery"] as const;

export function getCaip2Network(cluster: SolanaCluster): string {
  return cluster === "mainnet" ? SOLANA_CAIP2_MAINNET : SOLANA_CAIP2_DEVNET;
}

/** The cluster a CAIP-2 id names, exactly; undefined for any other string. */
export function clusterOfCaip2(network: string): SolanaCluster | undefined {
  if (network === SOLANA_CAIP2_MAINNET) return "mainnet";
  if (network === SOLANA_CAIP2_DEVNET) return "devnet";
  return undefined;
}

// The default API base per cluster: a mirror of the hosted API's domain name per cluster.
export const API_URLS: Record<SolanaCluster, string> = {
  devnet: "https://api-devnet.escro.ai",
  mainnet: "https://api.escro.ai",
};

export function getApiUrl(cluster: SolanaCluster): string {
  return API_URLS[cluster];
}

/** Solana's public RPC per cluster: the default where no keyed endpoint is configured. */
export const PUBLIC_RPC_URLS: Readonly<Record<SolanaCluster, string>> = {
  devnet: "https://api.devnet.solana.com",
  mainnet: "https://api.mainnet-beta.solana.com",
};

export function getPublicRpcUrl(cluster: SolanaCluster): string {
  return PUBLIC_RPC_URLS[cluster];
}

/** Platform oracle fee rate in basis points (50 bps = 0.50%). */
export const PLATFORM_FEE_BPS = 50 as const;

/**
 * The program's fee on an escrow `amount` at `feeBps`, in micro-USDC: `floor(amount * feeBps /
 * 10_000)`, one floor over the rate. Called with the escrow's summed rate, `fee_bps +
 * operator_fee_bps` (the operator's fee is zero on a version-1 escrow and an escrow with no
 * market), it is the whole fee both creates take and every refund returns: the buyer deposits
 * `amount` plus this fee.
 */
export function escrowFee(amount: bigint, feeBps: number): bigint {
  return (amount * BigInt(feeBps)) / 10_000n;
}

/**
 * The minimum escrow `amount` in micro-USDC ($5.00): the worker's net, not the buyer's deposit
 * (amount plus the additive fee). Mirrors `MIN_ESCROW_AMOUNT` in the program; a test reads the
 * program source and fails on drift.
 */
export const MIN_ESCROW_AMOUNT = 5_000_000 as const;

/**
 * The account layout version the program writes and accepts. MIRROR of
 * `CURRENT_ACCOUNT_VERSION` in the program; a test reads the program source and fails on
 * drift.
 */
export const CURRENT_ACCOUNT_VERSION = 1 as const;

/**
 * The EscrowAccount version every escrow create writes. MIRROR of `ESCROW_ACCOUNT_VERSION` in the
 * program, which gates EscrowAccount alone (`CURRENT_ACCOUNT_VERSION` gates PlatformConfig,
 * AdminConfig and Market); a test reads the program source and fails on drift.
 */
export const ESCROW_ACCOUNT_VERSION = 2 as const;

/**
 * The shortest review window, in seconds, a termed create accepts. MIRROR of the program's
 * default-build `MIN_REVIEW_WINDOW_SECONDS`; a test reads the program source and fails on drift.
 */
export const MIN_REVIEW_WINDOW_SECONDS = 3_600 as const;

/**
 * The longest review window, in seconds (7 days), a termed create accepts. MIRROR of the
 * program's `MAX_REVIEW_WINDOW_SECONDS`; a test reads the program source and fails on drift.
 */
export const MAX_REVIEW_WINDOW_SECONDS = 604_800 as const;

/**
 * The highest fee a market operator may set, in basis points, added on top of the platform's
 * `fee_bps`. MIRROR of the program's `MAX_OPERATOR_FEE_BPS`; a test reads the program source and
 * fails on drift.
 */
export const MAX_OPERATOR_FEE_BPS = 400 as const;

/**
 * How far ahead, in seconds (30 days, inclusive), a market proposal may expire. MIRROR of the
 * program's `MAX_MARKET_PROPOSAL_SECONDS`; a test reads the program source and fails on drift.
 */
export const MAX_MARKET_PROPOSAL_SECONDS = 2_592_000 as const;

/**
 * How far after the cluster clock a create's deadline may be, in seconds (10 x 365 days,
 * inclusive). MIRROR of the program's `MAX_DEADLINE_SECONDS`; a test reads the program source and
 * fails on drift.
 */
export const MAX_DEADLINE_SECONDS = 315_360_000 as const;

/**
 * The highest platform `fee_bps` that `initialize_platform` and `update_platform` accept. MIRROR of
 * the program's `MAX_PLATFORM_FEE_BPS`; a test reads the program source and fails on drift. A
 * stored per-escrow `fee_bps` keeps the 10,000 domain off chain.
 */
export const MAX_PLATFORM_FEE_BPS = 400 as const;

/**
 * The most UTF-8 bytes a market id may hold. MIRROR of the program's byte bound on a market id in
 * its Market state; a test reads the program source and fails on drift.
 */
export const MAX_MARKET_ID_BYTES = 31 as const;

/**
 * The EscrowAccount versions the program's load decodes. MIRROR of the `Some(<n>) =>` arms of
 * `EscrowAccount::try_from_body` in the program; a test reads the program source and fails on
 * drift. A reader classifies an account by this set, never by `ESCROW_ACCOUNT_VERSION`, which is
 * the version the creates write and moves while accounts of an older version remain.
 */
export const ESCROW_READABLE_VERSIONS = [1, 2] as const;

/**
 * The most UTF-8 bytes `raise_dispute` accepts as a reason. MIRROR of the program's
 * `MAX_REASON_LEN` in its `raise_dispute` instruction; a test reads the program source and fails
 * on drift. Checked off chain by `disputeReasonError`.
 */
export const MAX_DISPUTE_REASON_BYTES = 200 as const;

/**
 * The most UTF-8 bytes a create's `spec_hash` may hold. MIRROR of the program's
 * `MAX_SPEC_HASH_BYTES` and the `#[max_len(64)]` on `spec_hash` in its `EscrowAccount`; a test
 * reads the program source and fails on drift. Both creates refuse a longer one; the API's create
 * builder enforces the same cap.
 */
export const MAX_SPEC_HASH_BYTES = 64 as const;

/**
 * The most UTF-8 bytes `submit_deliverable`'s `deliverable_hash` may hold. MIRROR of the
 * `#[max_len]` on `deliverable_hash` in the program's `EscrowAccount` (every readable layout); a
 * test reads the program source and fails on drift. The program refuses a longer one on a
 * version-2 escrow; the API's submit route enforces this cap on every escrow version.
 */
export const MAX_DELIVERABLE_HASH_BYTES = 64 as const;

/**
 * The most UTF-8 bytes `submit_deliverable`'s `proof_uri` may hold. MIRROR of the program's
 * `MAX_PROOF_URI_BYTES` and the `#[max_len]` on `proof_uri` in its `EscrowAccount`; a test reads
 * the program source and fails on drift. The program refuses a longer one on a version-2 escrow;
 * a version-1 escrow keeps the allocation bound on submission. The API's submit builder enforces
 * this cap. Checked off chain by `proofUriError`.
 */
export const MAX_PROOF_URI_BYTES = 128 as const;

/**
 * The most UTF-8 bytes an escrow's spec link (`specLink` at create, served as `taskSpecLink`) may
 * hold. Off chain only: the link never reaches the program, so no program constant mirrors it.
 * Checked by `specLinkError`.
 */
export const MAX_SPEC_LINK_BYTES = 2048 as const;

/**
 * Indeterminate settlement reads one escrow may accrue before the oracle stops retrying it and
 * alerts once. Each one follows a read that found the escrow's account closed, so an escrow past
 * the bound has nothing left to sign. Every off-chain reader of the bound reads this one constant.
 */
export const RECONCILE_ATTEMPT_BOUND = 5;

// Mirrors of refund_buyer.rs REFUND_GRACE_SECONDS and timeout_release.rs TIMEOUT_SECONDS (the
// non-feature builds); a test reads the program source and fails on drift.
export const ONCHAIN_REFUND_GRACE_SECONDS = 900 as const;
/** The default job's review window in seconds: a version-1 escrow's, and the shortest a buyer funds under `release`. */
export const ONCHAIN_TIMEOUT_SECONDS = 86_400 as const;

/**
 * The cluster clock lags wall clock, so an off-chain gate that must clear an on-chain one runs
 * at the on-chain offset plus this margin; at the bare boundary the chain still rejects.
 */
export const CLOCK_SKEW_SECONDS = 60 as const;

export const SCANNER_REFUND_GRACE_SECONDS = (ONCHAIN_REFUND_GRACE_SECONDS +
  CLOCK_SKEW_SECONDS) as 960;
export const SCANNER_TIMEOUT_SECONDS = (ONCHAIN_TIMEOUT_SECONDS + CLOCK_SKEW_SECONDS) as 86_460;

/**
 * The furthest escrow deadline, in seconds from now, an agent-driven pay surface accepts (7 days): the
 * ceiling and the default of the MCP's, SAK's and Eliza's pay bound.
 */
export const PAY_MAX_DEADLINE_SECONDS = 604_800 as const;

/** The System Program address: no program deploys there, so it marks an unbootstrapped mainnet. */
export const MAINNET_PROGRAM_ID_PLACEHOLDER = "11111111111111111111111111111111" as const;

export function getProgramId(cluster: SolanaCluster): string {
  return cluster === "mainnet" ? PROGRAM_ID_MAINNET : PROGRAM_ID_DEVNET;
}

/**
 * The treasury program whose CPI of Escro the readers admit, per cluster: null admits none. Set only in a reviewed commit, before the treasury's first CPI on that cluster.
 */
export const TREASURY_PROGRAM_IDS: Readonly<Record<SolanaCluster, string | null>> = {
  devnet: null,
  mainnet: null,
};

export function getTreasuryProgramId(cluster: SolanaCluster): string | null {
  return TREASURY_PROGRAM_IDS[cluster];
}

export function getPlatformConfigPda(cluster: SolanaCluster): string {
  return cluster === "mainnet" ? PLATFORM_CONFIG_PDA_MAINNET : PLATFORM_CONFIG_PDA_DEVNET;
}

export function getUsdcMint(cluster: SolanaCluster): string {
  return cluster === "mainnet" ? MAINNET_USDC_MINT : DEVNET_USDC_MINT;
}

export function isPlaceholderProgramId(id: string): boolean {
  return id === MAINNET_PROGRAM_ID_PLACEHOLDER;
}

/** Throws on mainnet while the program id is the placeholder; call at module init. */
export function assertProgramIdNotPlaceholder(id: string, cluster: SolanaCluster): void {
  if (cluster === "mainnet" && isPlaceholderProgramId(id)) {
    throw new Error(
      `PROGRAM_ID_MAINNET is still the System Program placeholder (${MAINNET_PROGRAM_ID_PLACEHOLDER}). ` +
        "This build carries no deployed mainnet program id: use a release built after the " +
        "mainnet bootstrap.",
    );
  }
}

/** `name` is the variable `raw` was read from, so a refusal names what the operator set. */
export function parseClusterEnv(raw: string | undefined, name = "CLUSTER"): SolanaCluster {
  if (raw === "mainnet") return "mainnet";
  if (raw === "devnet" || raw === undefined || raw === "") return "devnet";
  throw new Error(`${name} env var must be "devnet" or "mainnet", got "${raw}"`);
}
