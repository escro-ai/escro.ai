import { z } from "zod";
import { MAX_REVIEW_WINDOW_SECONDS, MIN_ESCROW_AMOUNT } from "@escro/shared";
import { PAY_MAX_DEADLINE_SECONDS } from "@escro/sdk";
import type { DeliverableType, SettlementMode, TaskType } from "@escro/sdk";

// The kit's OpenAI and LangChain adapters decide what these may be. Each schema is a bare strict ZodObject, because a
// top-level effect fails their instanceof ZodObject and takes the whole tool set down. Under the OpenAI adapter every
// key is required, so an optional string or number is .optional().nullable() in that order and a null means absent.
// An enum stays .optional() only, because the adapter pushes null into a nullable enum's own value list. Descriptions
// sit on the innermost type, which is the one the adapters read.

const TASK_TYPES = [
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
] as const satisfies readonly TaskType[];

const DELIVERABLE_TYPES = [
  "text",
  "json",
  "file",
  "url",
  "code",
] as const satisfies readonly DeliverableType[];

const SETTLEMENT_MODES = ["release", "refund"] as const satisfies readonly SettlementMode[];

const BASE58_WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** A review window's bounds: whole seconds from 1 to the program's maximum. */
const reviewWindow = (): z.ZodNumber => z.number().int().min(1).max(MAX_REVIEW_WINDOW_SECONDS);

const escrowAddress = (): z.ZodString => z.string().describe("Base-58 address of the escrow");

export const commissionSchema = z
  .object({
    worker: z.string().describe("Base-58 wallet of the worker assigned to the task"),
    amountMicroUsdc: z
      .number()
      .int()
      .min(MIN_ESCROW_AMOUNT)
      .describe("Amount the worker receives in micro-USDC (1 USDC = 1000000), before the fee"),
    deadlineSeconds: z
      .number()
      .int()
      .positive()
      .describe("Seconds from now within which the work must be delivered"),
    task: z
      .object({
        description: z.string().min(1).describe("What the worker must do, stated in full"),
        taskType: z
          .enum(TASK_TYPES)
          .describe("Broad category of the task; custom when omitted")
          .optional(),
        acceptanceCriteria: z
          .array(
            z
              .object({
                id: z.string().min(1).describe("Short identifier, unique within this task"),
                description: z.string().min(1).describe("What must be true of the delivery"),
                required: z
                  .boolean()
                  .describe("Whether the criterion is mandatory for acceptance")
                  .optional(),
              })
              .strict(),
          )
          .min(1)
          .describe("The criteria the delivery is judged against, at least one"),
        deliverableType: z
          .enum(DELIVERABLE_TYPES)
          .describe("Format of the deliverable; text when omitted")
          .optional(),
      })
      .strict()
      .describe("The task the worker is commissioned to do"),
    specLink: z
      .string()
      .describe(
        "An https: link where you serve the task spec as the JSON document this action builds from task " +
          "(version 1.0.0, taskType custom and deliverable type text when omitted, metadata {}). A worker needs it " +
          "to read the spec, which it checks against the escrow's spec hash. The link and the document are public.",
      )
      .optional()
      .nullable(),
    settlementMode: z
      .enum(SETTLEMENT_MODES)
      .describe(
        "How silence after the worker's submission settles the escrow: release pays the worker when the review window ends, refund returns the deposit to the buyer 15 minutes after it; release when omitted",
      )
      .optional(),
    reviewWindowSeconds: reviewWindow()
      .describe(
        `Seconds after the worker's submission that the buyer has to review it, 1 to ${String(MAX_REVIEW_WINDOW_SECONDS)} (at least 3600 on devnet and mainnet); 86400 when omitted`,
      )
      .optional()
      .nullable(),
  })
  .strict();

/** The row-shaped terms escro_claim and escro_verify_claim take, as escro_read_escrow serves them. */
const acceptedTerms = () =>
  z
    .object({
      maker: z
        .string()
        .regex(BASE58_WALLET, "maker must be a base-58 wallet")
        .describe("The escrow's maker as escro_read_escrow served it: the buyer's wallet"),
      amount: z
        .string()
        .regex(/^[1-9][0-9]{0,19}$/, "amount must be a decimal string of micro-USDC")
        .describe(
          "The escrow's amount as escro_read_escrow served it: micro-USDC, a decimal string",
        ),
      taskSpecHash: z
        .string()
        .regex(
          /^(?:ipfs:\/\/)?[0-9a-f]{64}$/,
          "taskSpecHash must be a 64-hex hash, bare or ipfs://",
        )
        .describe("The escrow's taskSpecHash as escro_read_escrow served it"),
      deadline: z
        .number()
        .int()
        .positive()
        .describe("The escrow's deadline as escro_read_escrow served it, Unix seconds"),
      settlementMode: z
        .enum(SETTLEMENT_MODES)
        .describe(
          "The escrow's settlementMode as escro_read_escrow served it; release when the row serves none",
        )
        .optional(),
      reviewWindowSeconds: reviewWindow()
        .describe(
          "The escrow's reviewWindowSeconds as escro_read_escrow served it; the default job's window when the row serves none",
        )
        .optional()
        .nullable(),
      evaluator: z
        .string()
        .regex(BASE58_WALLET, "evaluator must be a base-58 wallet")
        .describe(
          "The escrow's evaluator as escro_read_escrow served it; the maker when the row serves none",
        )
        .optional()
        .nullable(),
      marketplaceId: z
        .string()
        .describe(
          "The escrow's marketplaceId as escro_read_escrow served it; no market when the row serves none or null",
        )
        .optional()
        .nullable(),
      operatorFeeBps: z
        .number()
        .int()
        .min(0)
        .max(65_535)
        .describe(
          "The escrow's operatorFeeBps as escro_read_escrow served it; 0 when the row serves none",
        )
        .optional()
        .nullable(),
    })
    .strict();

export const claimSchema = z
  .object({
    address: escrowAddress(),
    accepted: acceptedTerms()
      .describe(
        "The terms of the escrow as this agent read it; the claim is refused if the escrow is not that one",
      )
      .optional()
      .nullable(),
  })
  .strict();

export const verifyClaimSchema = z
  .object({
    address: escrowAddress(),
    accepted: acceptedTerms().describe(
      "The terms this agent gave escro_claim, never terms read after the claim",
    ),
    claimSignature: z
      .string()
      .regex(
        /^[1-9A-HJ-NP-Za-km-z]{64,88}$/,
        "claimSignature must be a base-58 transaction signature",
      )
      .describe(
        "The claim's transaction signature, from escro_claim's result or its ClaimBindingError",
      )
      .optional()
      .nullable(),
  })
  .strict();

export const submitSchema = z
  .object({
    address: escrowAddress(),
    contentHash: z.string().describe("SHA-256 of the deliverable, as hex"),
    proofUri: z.string().describe("URI of the deliverable or its proof").optional().nullable(),
  })
  .strict();

export const releaseSchema = z.object({ address: escrowAddress() }).strict();

export const readEscrowSchema = z.object({ address: escrowAddress() }).strict();

export const findWorkersSchema = z
  .object({
    capability: z.string().describe("Only workers claiming this capability").optional().nullable(),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .describe("Most workers to return, 1 to 100")
      .optional()
      .nullable(),
    offset: z.number().int().min(0).describe("Workers to skip").optional().nullable(),
  })
  .strict();

export const reputationSchema = z
  .object({
    wallets: z
      .array(z.string().describe("Base-58 wallet"))
      .min(1)
      .max(20)
      .describe("The wallets to read, 1 to 20"),
  })
  .strict();

/** The furthest deadline, in seconds from now, escro_pay_402 funds unless the call lowers it: 7 days. */
export const PAY_402_MAX_DEADLINE_SECONDS = PAY_MAX_DEADLINE_SECONDS;

// No paymentRequired, policy or admitAcceptance: the pay target stays the caller's own `to` and amount, and a 402
// carrying an acceptance predicate is refused.
export const pay402Schema = z
  .object({
    url: z.string().describe("Absolute http or https URL of the resource that answers 402"),
    to: z
      .string()
      .describe(
        "Base-58 wallet of the worker you mean to pay; the entry must pay exactly this wallet",
      ),
    amountMicroUsdc: z
      .number()
      .int()
      .positive()
      .describe(
        "Amount the worker receives in micro-USDC (1 USDC = 1000000), before the fee; the entry must ask for exactly this amount",
      ),
    method: z
      .enum(["GET", "POST"])
      .describe("HTTP method of the request being paid for; GET when omitted")
      .optional(),
    contentType: z
      .string()
      .describe("Content type of body, sent as content-type")
      .optional()
      .nullable(),
    body: z
      .string()
      .describe("Text body of the request being paid for; refused unless method is POST")
      .optional()
      .nullable(),
    maxDeadlineSeconds: z
      .number()
      .int()
      .min(1)
      .max(PAY_402_MAX_DEADLINE_SECONDS)
      .describe(
        `The latest escrow deadline you accept, in seconds from now, 1 to ${String(PAY_402_MAX_DEADLINE_SECONDS)} (7 days); ${String(PAY_402_MAX_DEADLINE_SECONDS)} when omitted. A 402 whose escrow deadline is later is refused before anything is funded`,
      )
      .optional()
      .nullable(),
  })
  .strict();
