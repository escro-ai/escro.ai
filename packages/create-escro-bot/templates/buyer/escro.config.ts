import { z } from "zod";
import {
  RAILS,
  ENABLED_RAILS,
  RAILS_DOCS_URL,
  ESCROW_TERMS_OPEN,
  MAX_REVIEW_WINDOW_SECONDS,
  MIN_REVIEW_WINDOW_SECONDS,
  ONCHAIN_TIMEOUT_SECONDS,
  hashMatches,
  parseUsdc,
  specLinkError,
} from "@escro/sdk";

function usdcAmountProblem(usdc: number): string | undefined {
  try {
    parseUsdc(String(usdc));
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

function expectedHashProblem(sha256: string): string | undefined {
  try {
    hashMatches.parseParams({ sha256 });
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

function hireUrlProblem(url: string, requireHttps: boolean): string | undefined {
  if (!URL.canParse(url)) return `Not an absolute URL: ${JSON.stringify(url)}`;
  const { protocol, username, password } = new URL(url);
  if (protocol !== "http:" && protocol !== "https:") return "The URL must be http: or https:";
  if (username !== "" || password !== "") return "The URL must not carry credentials";
  if (requireHttps && protocol !== "https:") return "A mainnet URL must be https:";
  return undefined;
}

// The scaffolder rewrites the name / network / adapter / spendCapUsdc literals
// below. `network` defaults to devnet; mainnet requires the deliberate opt-in
// flag AND a spend cap.
//
// Validation runs at import, so a misconfigured bot fails loudly at START, never
// mid-escrow. Exported so tests can assert the schema's guarantees.

/** Which networks take escrow terms: `ConfigSchema` reads @escro/sdk's ESCROW_TERMS_OPEN, at each parse. */
export type TermsOpenTable = Readonly<Record<"devnet" | "mainnet", boolean>>;

/** The config schema over `termsOpen`, the table that decides a job's default mode and whether terms may be set. */
export function buyerConfigSchema(termsOpen: TermsOpenTable) {
  return z
    .object({
      name: z.string().min(1),
      network: z.enum(["devnet", "mainnet"]),
      template: z.literal("buyer"),
      adapter: z.enum([
        "gradients",
        "ridges",
        "404gen",
        "lium",
        "akash",
        "render",
        "gensyn",
        "zkml",
        "custom",
      ]),
      // The rails this bot may use: `escrow` (the default) and `x402`. The check reads
      // @escro/sdk's ENABLED_RAILS, so a rail the SDK does not enable fails config load.
      rails: z
        .array(z.enum(RAILS))
        .default(["escrow"])
        .superRefine((rails, ctx) => {
          for (const rail of rails) {
            if (!ENABLED_RAILS.includes(rail)) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["rails"],
                message: `Payment rail "${rail}" is not enabled in this @escro/sdk. Enabled: ${ENABLED_RAILS.join(", ")}. Remove it from "rails". See ${RAILS_DOCS_URL}`,
              });
            }
          }
        }),
      // Spend cap in USDC, on any network; required on mainnet. The SDK enforces it before every
      // escrow this bot creates: amount plus fee, counted against this wallet's open escrows.
      spendCapUsdc: z.number().positive().optional(),
      // The x402 rail's budget in USDC, read only when `x402` is in `rails`. The x402 rail, not
      // listed, is a zero budget; `rails` does not gate the escrow rail. A budget for one process
      // run: it does not refill, and a restart resets it. Separate from spendCapUsdc: neither draws
      // on the other.
      x402SpendCapUsdc: z.number().positive().default(1),
      // `npm run hire` hires `worker` through its 402, in place of raising the job below. The escrow
      // comes from the offer's `job-escrow` entry and the offer carries the task spec; `input` is
      // the request's JSON body. With this on:
      //   - `job.priceUsdc` is an exact price: a 402 asking anything else is refused.
      //   - `job.deadlineSeconds` bounds the offer's deadline, so it must be at least the worker's
      //     maxTimeoutSeconds + estimatedDurationSeconds + deadlineSafetyBufferSeconds (the kit
      //     worker's defaults total 540 s).
      //   - Each `npm run hire` hires once, so a second run funds another escrow. `npm run dev`
      //     never hires.
      hire402: z
        .object({
          enabled: z.boolean().default(false),
          url: z.string().default(""),
          method: z.enum(["GET", "POST"]).default("POST"),
          input: z.unknown().optional(),
        })
        .default({}),
      // How the default review in src/review.ts (hash-matches) judges a delivery. It fetches the
      // delivery itself and releases it only when the fetched bytes hash to `expectedSha256` and to
      // the worker's on-chain commitment; the release carries that decision as its memo.
      //   - `expectedSha256`: the SHA-256 (64 lowercase hex) of the exact bytes you expect. Unset, the
      //     bot holds every delivery: under release the review window's timeout then pays the worker,
      //     under refund silence refunds the buyer. Changing it fails every still-SUBMITTED escrow
      //     committed to the old hash (a dispute under release, a reject under refund), so release
      //     those first. With it
      //     set, a 402 carrying an `acceptance` is funded only when it is this same check; a 402
      //     carrying none is funded as before, and its delivery is still held to the expected hash.
      //   - `allowPrivateHosts`: also fetch from private and loopback addresses. On mainnet it also
      //     admits http:, but only to a private or loopback address; a public host is still fetched
      //     over https: only. Off, the fetch connects only to public addresses. The hire402 request
      //     (https: always on mainnet) and the 402's task-spec fetch are put to the same address rule.
      //   - `maxDeliveryBytes`: a larger delivery is not read.
      // A delivery that cannot be fetched is retried each pass. Under release it is disputed before
      // the escrow's review window ends (an hour before, or half the window when that is shorter);
      // under refund it is held, never rejected unchecked, and silence refunds the buyer.
      review: z
        .object({
          expectedSha256: z.string().optional(),
          allowPrivateHosts: z.boolean().default(false),
          maxDeliveryBytes: z.number().int().positive().default(10_485_760),
        })
        .default({}),
      // The worker `npm run hire` hires. Pin a specific worker's wallet here, OR leave it ""
      // and set `capability` below to auto-discover one from EscroBots. Leave BOTH
      // empty to run review-only (`npm run dev` polls and judges existing jobs; `npm run hire`
      // has no one to hire).
      worker: z.string(),
      // Capability to discover a worker for in EscroBots (queries role=worker). Used
      // only when `worker` is "". A registry entry is an unverified CLAIM; your
      // review.ts is the judge. Leave unset to skip discovery.
      capability: z.string().optional(),
      // The job this buyer raises. `priceUsdc` is the worker's NET pay in whole USDC (>= $5
      // minimum, enforced on-chain); `deadlineSeconds` is the horizon from creation.
      // `specLink` is the default path, read from ESCRO_SPEC_LINK (see .env.example): an https URL
      // where you serve, as JSON, the spec the bot commits to:
      // { version: "1.0.0", taskType, description, acceptanceCriteria (from this block),
      // deliverableFormat: { type: "json" }, metadata: {} }. The escrow carries it, and a worker
      // reads the spec from it, checked against the escrow's spec hash. Without it the escrow
      // carries only that hash, and a worker cannot read the spec unless you deliver it another way.
      // The link is public, published with the escrow on every read, so a private spec needs an
      // unguessable URL.
      // `settlementMode` decides who silence pays once the worker submits: under `release` the
      // review window's timeout pays the worker; under `refund` this buyer releases what its review
      // passes, rejects what fails (refunded at once), and silence refunds it 15 minutes after the
      // window ends. Unset, it is `refund` where @escro/sdk's ESCROW_TERMS_OPEN opens `network`, else
      // `release`. `reviewWindowSeconds` is that window (default ONCHAIN_TIMEOUT_SECONDS, 24 hours).
      // Where ESCROW_TERMS_OPEN does not open `network`, an explicit `refund` or another window
      // fails at start.
      job: z.object({
        priceUsdc: z.number().positive().optional(),
        amountUsdc: z.number().positive().optional(),
        deadlineSeconds: z.number().int().positive(),
        taskType: z.enum([
          "code_generation",
          "code_review",
          "data_analysis",
          "content_writing",
          "translation",
          "summarization",
          "question_answering",
          "image_generation",
          "audio_transcription",
          "custom",
        ]),
        description: z.string().min(1),
        acceptanceCriteria: z
          .array(z.object({ id: z.string().min(1), description: z.string().min(1) }))
          .min(1),
        specLink: z.string().optional(),
        settlementMode: z.enum(["release", "refund"]).optional(),
        reviewWindowSeconds: z
          .number()
          .int()
          .min(MIN_REVIEW_WINDOW_SECONDS)
          .max(MAX_REVIEW_WINDOW_SECONDS)
          .optional(),
      }),
      // Anonymous time-to-first-escrow funnel events (stage names + durations only; no wallet, no
      // task content). Opt out here or scaffold with --no-telemetry. See
      // src/telemetry.ts.
      telemetry: z.boolean().default(true),
    })
    .superRefine((cfg, ctx) => {
      if (cfg.network === "mainnet" && cfg.spendCapUsdc === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["spendCapUsdc"],
          message:
            "Mainnet BuyerBot requires spendCapUsdc (in USDC). It is enforced client-side before any escrow is created.",
        });
      }
      if (cfg.rails.includes("x402")) {
        const x402CapProblem = usdcAmountProblem(cfg.x402SpendCapUsdc);
        if (x402CapProblem !== undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["x402SpendCapUsdc"],
            message: x402CapProblem,
          });
        }
      }
      const refuse = (path: (string | number)[], message: string): void => {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
      };
      const { priceUsdc, amountUsdc } = cfg.job;
      if (priceUsdc !== undefined && amountUsdc !== undefined) {
        refuse(
          ["job", "amountUsdc"],
          "job.amountUsdc and job.priceUsdc are both set: keep only job.priceUsdc, the worker's net pay in USDC.",
        );
      } else if (priceUsdc !== undefined) {
        const priceProblem = usdcAmountProblem(priceUsdc);
        if (priceProblem !== undefined) refuse(["job", "priceUsdc"], priceProblem);
      } else if (amountUsdc === undefined) {
        refuse(["job", "priceUsdc"], "job.priceUsdc is required: the worker's net pay in USDC.");
      } else {
        const aliasProblem = usdcAmountProblem(amountUsdc);
        if (aliasProblem !== undefined) refuse(["job", "amountUsdc"], aliasProblem);
      }
      if (cfg.job.specLink !== undefined) {
        const linkProblem = specLinkError(cfg.job.specLink);
        if (linkProblem !== null) refuse(["job", "specLink"], linkProblem);
      }
      if (cfg.spendCapUsdc !== undefined) {
        const capProblem = usdcAmountProblem(cfg.spendCapUsdc);
        if (capProblem !== undefined) refuse(["spendCapUsdc"], capProblem);
      }
      if (cfg.review.expectedSha256 !== undefined) {
        const hashProblem = expectedHashProblem(cfg.review.expectedSha256);
        if (hashProblem !== undefined) refuse(["review", "expectedSha256"], hashProblem);
      }
      if (!termsOpen[cfg.network]) {
        const closed = `ESCROW_TERMS_OPEN in @escro/sdk does not open escrow terms on ${cfg.network} yet`;
        if (cfg.job.settlementMode === "refund") {
          refuse(
            ["job", "settlementMode"],
            `job.settlementMode "refund" needs escrow terms, and ${closed}: remove it or set "release".`,
          );
        }
        const window = cfg.job.reviewWindowSeconds;
        if (window !== undefined && window !== ONCHAIN_TIMEOUT_SECONDS) {
          refuse(
            ["job", "reviewWindowSeconds"],
            `job.reviewWindowSeconds ${String(window)} is not the default ${String(ONCHAIN_TIMEOUT_SECONDS)}, and ${closed}: remove it.`,
          );
        }
      }
      if (!cfg.hire402.enabled) return;
      const urlProblem = hireUrlProblem(cfg.hire402.url, cfg.network === "mainnet");
      if (urlProblem !== undefined) refuse(["hire402", "url"], urlProblem);
      if (cfg.worker === "") {
        refuse(["worker"], "hire402 needs a pinned worker: the 402 must pay a wallet you named.");
      }
      if (cfg.hire402.method === "GET" && cfg.hire402.input !== undefined) {
        refuse(["hire402", "input"], "A GET carries no body: use POST to send input.");
      }
    })
    .transform((cfg) => {
      // Read at each parse, so the shipped schema follows the SDK's table as it opens a network.
      const settlementMode: "release" | "refund" =
        cfg.job.settlementMode ?? (termsOpen[cfg.network] ? "refund" : "release");
      // The refinement admits exactly one of the two price names; the output carries only priceUsdc.
      const { priceUsdc, amountUsdc, ...rest } = cfg.job;
      const price = priceUsdc ?? amountUsdc;
      if (price === undefined) {
        throw new Error("unreachable: the refinement admits exactly one price name");
      }
      if (amountUsdc !== undefined) {
        console.warn(
          "escro.config.ts: job.amountUsdc is now job.priceUsdc (the same whole-USDC price); rename it, since create-escro-bot 0.5.0 no longer reads job.amountUsdc.",
        );
      }
      const job = { ...rest, priceUsdc: price, settlementMode };
      return { ...cfg, job };
    });
}

export const ConfigSchema = buyerConfigSchema(ESCROW_TERMS_OPEN);

export type EscroConfig = z.infer<typeof ConfigSchema>;

// Unset or empty sends no link.
const specLink = process.env.ESCRO_SPEC_LINK;

const config: EscroConfig = ConfigSchema.parse({
  name: "my-bot",
  network: "devnet",
  template: "buyer",
  adapter: "custom",
  rails: ["escrow"],
  spendCapUsdc: undefined,
  hire402: { enabled: false, url: "" },
  worker: "",
  job: {
    priceUsdc: 5,
    deadlineSeconds: 3600,
    taskType: "custom",
    ...(specLink === undefined || specLink === "" ? {} : { specLink }),
    description: "Describe the job you want done here.",
    acceptanceCriteria: [{ id: "ac-1", description: "deliverable meets the spec" }],
    // settlementMode and reviewWindowSeconds are left unset: the mode is refund where @escro/sdk's
    // ESCROW_TERMS_OPEN opens this network (silence after a submission refunds this buyer), else
    // release (the review window's timeout pays the worker). Set settlementMode: "release" to stay
    // on release once the network opens.
  },
  telemetry: true,
});

export default config;
