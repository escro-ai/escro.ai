import type {
  AcceptedEscrowTerms,
  Acceptance,
  BazaarDeclaration,
  ClaimCheckField,
  Escro,
  EscroOptions,
  EscroReceipt,
  Facilitator,
  PaymentRequirements,
  ReplayStore,
  SettlementMode,
  TaskSpec,
  VerifyEscrowContext,
} from "@escro/sdk";

export type MenuCluster = EscroOptions["cluster"];

/** Which clusters take escrow terms, as the worker's menu reads it. */
export type MenuTermsOpen = Readonly<Record<MenuCluster, boolean>>;

export interface MenuRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  /** The parsed JSON value for application/json, undefined for no body, else the UTF-8 string. */
  body: unknown;
}

/** What a route's 402 carries in `extensions.escro`; `false` carries no extension. */
export type RouteExtension =
  | false
  | { acceptance?: Acceptance; receipt?: EscroReceipt; mcpServer?: string };

export interface X402Route {
  method: "GET" | "POST";
  /** Starts with "/", no query; unique per method. */
  path: string;
  /** Refused below the minimum escrow at createX402Menu. */
  priceMicroUsdc: bigint;
  /** The time the work takes; a positive safe integer. */
  workSeconds: number;
  /** Default 120. */
  maxTimeoutSeconds?: number;
  /** Default 2 592 000 (the API's 30-day bound). */
  maxDeadlineSeconds?: number;
  /**
   * Which way the buyer's silence past the review window settles the escrow; default `release`. A route other than
   * `release` at the 24-hour window is funded with `create_escrow_with_terms`, so `createX402Menu` refuses it on a
   * cluster whose `termsOpen` entry is not true.
   */
  settlementMode?: SettlementMode;
  /**
   * The escrow's review window in whole seconds; default the SDK's `ONCHAIN_TIMEOUT_SECONDS`. From the SDK's
   * `MIN_REVIEW_WINDOW_SECONDS` to `MAX_REVIEW_WINDOW_SECONDS`, and under `release` from `ONCHAIN_TIMEOUT_SECONDS`
   * (every buyer refuses a shorter release window).
   */
  reviewWindowSeconds?: number;
  /**
   * The evaluators the worker accepts, each `"client"` (the buyer) or a base58 key: 1 to 3 distinct members, never
   * `payTo`, and under `release` only `["client"]`, which the 402 carries as absent. Absent, the buyer alone.
   */
  evaluators?: string[];
  /** At most 500 UTF-8 bytes, well-formed, no control character; carried as `resource.description`. */
  description?: string;
  mimeType?: string;
  /** Deterministic per request: a paid request re-derives the job from it. */
  taskSpec(request: MenuRequest): TaskSpec | Promise<TaskSpec>;
  /**
   * Entries of other schemes, offered after the `job-escrow` entry and its `on-delivery` alias byte-identical.
   * Configuring one is the operator's assertion that a verifier for that scheme is mounted after this middleware. A
   * function is also called to decide whether a presented scheme passes on; for that call `body` is undefined, so the
   * body stays unread for the next handler. A payment under `job-escrow` or `on-delivery` is the menu's own and never
   * passes on, whatever these entries hold.
   */
  exact?: PaymentRequirements[] | ((request: MenuRequest) => PaymentRequirements[]);
  /**
   * A direct `exact` payment beside the `job-escrow` entry, settled through `X402MenuOptions.facilitator`: the
   * cluster's USDC paid to `payTo`, the work answered inside the paid request. Not beside `exact`.
   */
  settleExact?: SettleExactRoute;
  extension?: RouteExtension;
  /**
   * Carried as `extensions.bazaar` in every 402 of this route, whatever `extension` says, and forwarded to the
   * facilitator with a paid `exact` request. Build it with the SDK's `buildBazaarDeclaration`.
   */
  bazaar?: BazaarDeclaration;
  /** Runs once, after the claim landed; not awaited by the 202. A rejection records the job "failed". */
  onClaimed(job: ClaimedJob): void | Promise<void>;
}

export interface SettleExactRoute {
  /** Positive, at most 2^64 - 1; no escrow minimum applies. */
  priceMicroUsdc: bigint;
  /** Default 120, from 10 to 3600. The whole paid answer is due within it, one second before it ends. */
  maxTimeoutSeconds?: number;
  /**
   * Runs at most once per settled payment, after the settle; `signal` aborts at the answer deadline, when the buyer
   * is answered 504 with the settlement's PAYMENT-RESPONSE. A rejection answers 500, with it too.
   */
  serve(
    job: { request: MenuRequest; taskSpec: TaskSpec },
    signal: AbortSignal,
  ): Promise<ExactAnswer>;
}

/** The paid `exact` request's 200: its content type and body. */
export interface ExactAnswer {
  contentType: string;
  body: string | Uint8Array;
}

export interface ClaimedJob {
  escrow: string;
  buyer: string;
  taskSpec: TaskSpec;
  /** The escrow's on-chain deadline, Unix seconds. */
  deadline: number;
  claimSignature: string;
  route: string;
}

export interface JobRecord {
  escrow: string;
  /** Absent on a record no presentation has named a buyer for; such a record is served to nobody. */
  buyer?: string;
  route: string;
  status: "claimed" | "submitted" | "failed";
  claimSignature?: string;
  submitSignature?: string;
  contentHash?: string;
  proofUri?: string;
  error?: string;
  /**
   * The field the menu's post-claim check refused the claimed escrow on: set only on a definitive refusal, whose
   * record is `failed` and every presentation of which is answered 409 `invalid_job_escrow_svm_escrow_changed`.
   */
  refused?: ClaimCheckField;
}

export interface JobStore {
  get(escrow: string): JobRecord | undefined | Promise<JobRecord | undefined>;
  put(record: JobRecord): void | Promise<void>;
}

export interface ClaimHookJob {
  escrow: string;
  buyer: string;
  /** The escrow's deadline as the verdict read it, before the claim. */
  deadline: number;
  route: string;
  /**
   * The menu's decision: the presentation's buyer, the route's price, the entry's spec hash and the deadline window
   * `[now + workSeconds, now + maxDeadlineSeconds]`; on a route other than `release` at the 24-hour window, also the
   * route's settlement mode and review window and the evaluator the verifier accepted. The default claim passes it to
   * `claimTask`; the menu checks the claimed account against it whatever the hook does.
   */
  accepted: AcceptedEscrowTerms;
}

/** The status read the menu makes for a claim whose outcome is unknown; a web3.js `Connection` satisfies it. */
export interface SignatureStatusRpc {
  getSignatureStatuses(
    signatures: string[],
    config: { searchTransactionHistory: boolean },
  ): Promise<{
    value: ({
      err: unknown;
      confirmationStatus?: "processed" | "confirmed" | "finalized";
    } | null)[];
  }>;
}

export interface X402MenuOptions {
  cluster: MenuCluster;
  /**
   * Default: @escro/sdk's ESCROW_TERMS_OPEN, read at each createX402Menu. A route whose terms are not the default
   * job's is refused at build where this table's entry for `cluster` is not true. Only narrows what the menu
   * advertises: the buyer's create gate keeps its own table, so an open entry here opens nothing.
   */
  termsOpen?: MenuTermsOpen;
  /** The wallet `escro` signs with. */
  payTo: string;
  /**
   * An `Escro` satisfies it; a hand-built client must implement `confirm` too. The menu calls `confirm` only to have
   * the API record a claim of its own that threw and that the status read then showed landed.
   */
  escro: Pick<Escro, "claimTask" | "submitDeliverable" | "confirm">;
  /**
   * Reads accounts and, for a claim that threw carrying its signature, that signature's status; a web3.js
   * `Connection` satisfies it.
   */
  rpc: VerifyEscrowContext["rpc"] & SignatureStatusRpc;
  /** An https: origin: scheme, host and optional port, no path. */
  publicUrl: string;
  routes: X402Route[];
  /** Default "/specs". */
  specPath?: string;
  /** Default "/v1/jobs". */
  pollPath?: string;
  /** Default memoryReplayStore(), per menu; a multi-process server passes a shared one. */
  replay?: ReplayStore;
  /** Default memoryJobStore(), per menu; a multi-process server passes a shared one. */
  jobs?: JobStore;
  /** Default 1024. */
  maxSpecs?: number;
  /** Default 60 000. */
  feeCacheMs?: number;
  /** Default 65 536. */
  maxBodyBytes?: number;
  /**
   * Default: `escro.claimTask(escrow, { accepted })`. A custom hook resolves only after the claim is confirmed;
   * throwing {@link ClaimRefusedError} refuses the job before any claim. A rejection's own `signature` property, when
   * it has one, must be this claim's own transaction: the menu reads its status and hands off the job if it landed.
   * Whatever the hook, the menu reads the claimed account (`verifyClaimedEscrow`) before it records or hands off the
   * job: a definitive refusal answers 409 `invalid_job_escrow_svm_escrow_changed` and records the job `failed`, an
   * indeterminate one answers 503 and keeps the claim's signature to check again on the buyer's next presentation.
   * A `ClaimBindingError` the hook throws is answered the same way.
   */
  claim?: (job: ClaimHookJob) => Promise<string>;
  /**
   * Called once for each refusal by the menu's own post-claim check, never for a `ClaimBindingError` the claim hook
   * threw; `definitive` false means the account could not be read and the claim is checked again on a later
   * presentation. A throw or rejection is logged and changes no answer.
   */
  onClaimRefused?: (refusal: {
    escrow: string;
    definitive: boolean;
    field: ClaimCheckField;
  }) => void | Promise<void>;
  /** Unix milliseconds. */
  now?: () => number;
  /** What a route's `settleExact` settles through; required by any route that sets it. */
  facilitator?: Facilitator;
  /** How long a successful `/supported` read is reused, a positive integer of milliseconds. Default 300 000. */
  facilitatorCacheMs?: number;
  /** The 402 `resource`'s service metadata, on every route. */
  service?: { serviceName?: string; tags?: string[]; iconUrl?: string };
}

export interface X402Menu {
  /** Answers a request this menu owns; undefined for any other path and for a pass-through. */
  fetch(request: Request): Promise<Response | undefined>;
  /** submit_deliverable through the injected client; records the job "submitted". */
  submit(escrow: string, result: { contentHash: string; proofUri?: string }): Promise<string>;
  /** Where the menu serves its spec and poll routes, for an adapter that registers them with its framework. */
  readonly paths: { readonly spec: string; readonly poll: string };
}

export { CLAIM_HOLD_MS, createX402Menu } from "./menu.js";
export { memoryJobStore } from "./job-store.js";
export { claimSettlement, escrowAccept } from "./accept.js";
export type { BuiltEscrowAccept, ClaimSettlementInput, EscrowAcceptOptions } from "./accept.js";
export { ClaimRefusedError } from "./errors.js";
