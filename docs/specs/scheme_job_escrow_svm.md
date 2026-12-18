# Scheme: `job-escrow` `svm`

Version 0.7, 2026-11-29, draft. The Solana binding of [`job-escrow`](./scheme_job_escrow.md), with the Escro program
as its reference implementation. This version states what the deployed program does (profile `job-escrow-svm-1`); the
terms its next account layout adds are marked as planned (Planned: profile `job-escrow-svm-2`).

Layout: x402's `specs/scheme_impl_template.md` as of x402-foundation/x402 commit
`513dd66d2b3eb2388065f9923d81aa496e626082` (the file last changed at `2f65c798410228410ea81a06d2f6ad636a56145e`). Core
types (`PaymentRequired`, `PaymentRequirements`, `PaymentPayload`, `SettlementResponse`, `/supported`) and the HTTP
headers (`PAYMENT-REQUIRED`, `PAYMENT-SIGNATURE`, `PAYMENT-RESPONSE`) are those of `specs/x402-specification-v2.md` and
`specs/transports-v2/http.md` at the same commit.

## Summary

The client creates and funds an escrow on the Escro program in one `create_escrow` transaction, naming the server's
wallet as the assigned worker, and presents the escrow's address as its payment. The server reads the escrow back,
claims it with its own `claim_task`, does the work, and commits the deliverable's SHA-256 with `submit_deliverable`.
The client releases with `release_payment` or disputes with `raise_dispute`; when it stays silent for 24 hours after
the submission, the program lets the oracle authority release to the worker with `timeout_release`. A job not
submitted by its deadline is refunded to the client by `refund_buyer`, which anyone may send once the deadline plus 900
seconds (15 minutes) has passed. Only the buyer collects: every presentation of the escrow carries the buyer's
signature, and the server returns no job, poll result or resource without it.

The scheme's name (`scheme: "job-escrow"`) and the x402 payment flow (`extra.paymentFlow`, where V2 reserves the value
`escrow`) are different fields: a `job-escrow` entry may use the `escrow` flow, and the word `escrow` alone names no
scheme. From the transition release of Escro's SDK and middleware (the grammar's alias section) a server on this binding
writes the scheme as `job-escrow` and still reads `on-delivery` as its alias; a release before it wrote `on-delivery`.
Every example below shows the `job-escrow` form: they are the fixtures the packages are tested against.

### Roles on chain

| Scheme role | On chain | Set by | Signs |
| --- | --- | --- | --- |
| buyer | `escrow.buyer` | the `create_escrow` signer | `create_escrow`, `release_payment`, `cancel_escrow` (FUNDED only), `raise_dispute` |
| worker | `escrow.assigned_worker`, equal to `payTo` | the buyer, at creation; never changed | `claim_task`, `submit_deliverable`, `raise_dispute` |
| judge | the buyer | fixed in profile `job-escrow-svm-1` | as buyer |
| timekeeper | `PlatformConfig.oracle_authority` | set at platform initialisation; changed by the admin authority's `update_platform`, or reset when the program's upgrade authority closes PlatformConfig with `close_platform` and initialises it again with `initialize_platform` | `timeout_release` (only after `submitted_at` + 86400 s, checked on chain); it also sends `refund_buyer` as a crank, with no rights beyond any other caller's. It never signs `release_payment`, `claim_task`, `submit_deliverable`, `cancel_escrow`, `update_platform` or an arbitration instruction. |
| anyone | any signer | none | `refund_buyer`, once the deadline plus 900 s has passed before submission; it pays the escrow's buyer only |
| arbitrator | `AdminConfig.admin_authority` (PDA seeds `["admin"]`), a key the program requires to differ from `oracle_authority` | the program's upgrade authority | `arbitration_release`, `arbitration_refund`, from DISPUTED only, paying only the escrow's assigned worker or its buyer; a human decides off chain, the program evaluates no merits |

### Escrow profile: `job-escrow-svm-1`

`job-escrow-svm-1` is the program surface this binding reads and calls. The deployed Escro program satisfies it; a
program that differs in any point below is a different profile. (The profile was named `on-delivery-svm-1` in version
0.1; the surface is unchanged.)

| Point | Value |
| --- | --- |
| Program id | mainnet `4CwLNRF4mFXutiBGjtMHQBxh8whW8T8EyvJXdRhY1rvr`; devnet `EjLpJ3obUYk1f2KDensU7UdGBZTxSdxufm7CSnMA3H5C` |
| Escrow PDA | seeds `["escrow", buyer (32 bytes), taskId (UTF-8, at most 32 bytes)]` under the program id |
| Vault | the associated token account of the escrow PDA (off curve) for the cluster's USDC mint; it holds `amount` plus the fee |
| PlatformConfig PDA | seeds `["config"]`; mainnet `7zPti535SmzvkdtmKaGR8w4niHLiEidWCqCaQXLbQvhn`, devnet `5BYnq9YsCTaMxBLJhBn4TPnCQuxiHcG5eZ2ygLJBu9dc`; Anchor discriminator `a04e8000f853e6a0`; fields in order `version` (u8), `fee_bps` (u16), `oracle_authority`, `usdc_mint`, `treasury` (32 bytes each), `bump` (u8) |
| USDC mint | mainnet `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, devnet `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`; one per cluster, fixed at platform initialisation, checked by every escrow instruction (6 decimals) |
| Account version | every escrow instruction refuses an EscrowAccount or PlatformConfig whose `version` byte is not 1 |
| Minimum amount | `amount` of at least 5,000,000 (5 USDC), checked by `create_escrow` |
| Fee | `fee_bps` read from PlatformConfig at `create_escrow`, stored on the escrow, never supplied by a caller; fee = floor(`amount` x `fee_bps` / 10000), paid by the buyer on top of `amount` |
| Submission | `submit_deliverable` succeeds while the cluster clock is at or before `deadline` |
| Expiry refund | `refund_buyer` succeeds when the clock is after `deadline` + 900 and the escrow is FUNDED or IN_PROGRESS |
| Review window | `timeout_release` succeeds when the clock is at or after `submitted_at` + 86400 and the escrow is SUBMITTED |

#### EscrowAccount layout

Anchor discriminator `2445301280e17d87`, then the fields below in Borsh order. A string is a u32 length and its UTF-8
bytes; an `Option` is a one-byte tag then the value. Offsets after `task_id` therefore vary: decode in order.

| Field | Type | Read by this binding |
| --- | --- | --- |
| version | u8 | yes: 1, or 2 with the default job's terms (server step 4) |
| buyer | 32 bytes | yes |
| assigned_worker | Option of 32 bytes | yes: always set; must equal `payTo` |
| task_id | string, at most 64 bytes allocated (32 usable as a seed) | yes |
| amount_usdc | u64 | yes: must equal `amount` |
| fee_bps | u16 | the client, after funding |
| deadline | i64 | yes |
| spec_hash | string, at most 64 bytes | yes: must equal `specHash` |
| deliverable_hash | Option of string, at most 64 bytes | the client, after submission |
| proof_uri | Option of string, at most 128 bytes | the client, after submission |
| state | u8, `EscrowState` | yes |
| created_at, updated_at | i64 each | no |
| submitted_at | Option of i64 | the client: the review window starts here |
| min_amount | u64 | no |
| bump | u8 | no |
| marketplace_id | Option of string | on version 2: must be absent (server step 4) |
| referrer_wallet | Option of 32 bytes | no: always absent |
| referrer_bps | u16 | no: always 0 |

#### `EscrowState` ordinals

| Ordinal | Variant | Scheme state | Note |
| --- | --- | --- | --- |
| 0 | Created | none | never persisted: `create_escrow` funds and sets Funded in one instruction |
| 1 | Funded | funded | |
| 2 | InProgress | claimed | |
| 3 | Submitted | submitted | |
| 4 | Completed | released | never seen on a live account |
| 5 | Disputed | disputed | |
| 6 | Refunded | refunded | never seen on a live account; `cancel_escrow` also ends here |

Every instruction that ends in Completed or Refunded closes the escrow account and its vault in the same instruction,
returning their rent to the buyer. A live escrow is therefore in state 1, 2, 3 or 5; a settled one is an absent
account, and its outcome is read from the settling transaction's event.

#### Events

Anchor `emit!`, logged as `Program data:` followed by the base64 of the discriminator (the first 8 bytes of
SHA-256 of `event:<Name>`) and the Borsh fields.

| Event | Discriminator | Emitted by | Scheme meaning |
| --- | --- | --- | --- |
| EscrowCreated | `467f69665c6107ad` | `create_escrow` | funded |
| TaskClaimed | `d05af374500fe4ca` | `claim_task` | claimed |
| DeliverableSubmitted | `80c66e2c4349ff63` | `submit_deliverable` | submitted; carries `deliverable_hash` and `proof_uri` |
| PaymentReleased | `a0849be82efe45db` | `release_payment`, `timeout_release`, `arbitration_release` | released |
| BuyerRefunded | `92ee74733ffe6bb0` | `refund_buyer`, `arbitration_refund` | refunded |
| EscrowCancelled | `62f1c37ad500a2a1` | `cancel_escrow` | refunded, presented as cancelled |
| DisputeRaised | `f6a76d258e2d26b0` | `raise_dispute` | disputed; carries the reason |

#### Instructions

Discriminator: the first 8 bytes of SHA-256 of `global:<name>`.

| Instruction | Discriminator | Signer | From state | Effect |
| --- | --- | --- | --- | --- |
| `create_escrow` | `fdd7a574246c4450` | buyer | none | Funded; deposits `amount` plus the fee |
| `claim_task` | `31dedbee9b44dd88` | assigned worker | Funded | InProgress |
| `submit_deliverable` | `2689402ced0b7d65` | assigned worker | InProgress, clock at or before `deadline` | Submitted; sets `submitted_at` |
| `release_payment` | `1822bf5691a0b7e9` | buyer | Submitted | Completed; `amount` to the worker, the fee to the treasury, closed |
| `timeout_release` | `62b01a0c53699a44` | oracle authority | Submitted, clock at or after `submitted_at` + 86400 | as `release_payment` |
| `refund_buyer` | `c78bcb92c09635da` | anyone | Funded or InProgress, clock after `deadline` + 900 | Refunded; `amount` plus the fee to the buyer, closed |
| `cancel_escrow` | `9ccb36b326482115` | buyer | Funded | Refunded; `amount` plus the fee to the buyer, closed |
| `raise_dispute` | `29f30133965ff649` | buyer or assigned worker | InProgress or Submitted | Disputed; reason of at most 200 bytes |
| `arbitration_release` | `769d8d1a68755ee5` | admin authority | Disputed | Completed, as `release_payment` |
| `arbitration_refund` | `ffc254f8b9f9787a` | admin authority | Disputed | Refunded, as `refund_buyer` |

### PaymentRequirements

A 402 offering the job beside an `exact` price for the same route (the `exact` entry is shown only for contrast; its
`extra.feePayer` is a public key, as the `exact` SVM scheme defines it):

```json
{
  "x402Version": 2,
  "error": "PAYMENT-SIGNATURE header is required",
  "resource": {
    "url": "https://worker.example.com/v1/summarise",
    "description": "Summarise a PDF in at most 300 words",
    "mimeType": "text/markdown"
  },
  "accepts": [
    {
      "scheme": "job-escrow",
      "network": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      "amount": "25000000",
      "asset": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      "payTo": "3y3f4Hia3hhwEt3ZwW2wu2xYzG69bAHwUYSjz7K89gcs",
      "maxTimeoutSeconds": 120,
      "extra": {
        "program": "4CwLNRF4mFXutiBGjtMHQBxh8whW8T8EyvJXdRhY1rvr",
        "specHash": "96ace2d4658ad6505ab4e90248bb8342ddd6c616fa19a8673c2fbb75b7467b30",
        "specUri": "https://worker.example.com/specs/96ace2d4658ad6505ab4e90248bb8342ddd6c616fa19a8673c2fbb75b7467b30.json",
        "deadline": 1795000000,
        "reviewWindowSeconds": 86400,
        "feeBps": 50,
        "feePayer": "client",
        "settlementMode": "release",
        "paymentFlow": "upfront"
      }
    },
    {
      "scheme": "exact",
      "network": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      "amount": "25000000",
      "asset": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      "payTo": "3y3f4Hia3hhwEt3ZwW2wu2xYzG69bAHwUYSjz7K89gcs",
      "maxTimeoutSeconds": 60,
      "extra": {
        "feePayer": "oATmqnVYH1aG2tSMUm5PM73SGFYUmtbuTRRXZS6hsMG"
      }
    }
  ]
}
```

#### `PaymentRequirements` fields

| Field | Value for `job-escrow` |
| --- | --- |
| `scheme` | `"job-escrow"`; `"on-delivery"` is read as its alias through the transition release (a release before it wrote `"on-delivery"`) |
| `network` | the cluster's CAIP-2 id (Appendix) |
| `amount` | the job amount in micro-USDC, a decimal string: the escrow's `amount_usdc`, what the worker receives on release. The client deposits `amount` plus floor(`amount` x `feeBps` / 10000). At least `5000000`. |
| `asset` | the cluster's USDC mint |
| `payTo` | the worker's wallet, which becomes `assigned_worker`. Its USDC associated token account must exist before any release: the program does not create it, and a release to a missing account fails. |
| `maxTimeoutSeconds` | the time the client has to fund the escrow and present the payload after the 402 |
| `extra` | the fields below |

#### `extra` fields

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `program` | yes | base58 public key | The program id. The client compares it with the id it trusts for `network` and skips the entry on a mismatch. |
| `specHash` | yes | 64 lowercase hex characters | The `spec_hash` the escrow must carry (Job specification). |
| `specUri` | yes | `https:` or `ipfs:` URI | Where the client fetches the job specification whose hash is `specHash`. |
| `deadline` | yes | integer, Unix seconds | The submission deadline the escrow must carry at least. |
| `reviewWindowSeconds` | yes | integer | `86400`: the program's fixed window. A client refuses any other value on profile `job-escrow-svm-1`. |
| `feeBps` | yes | integer, 0 to 10000 | PlatformConfig `fee_bps` read on chain when the 402 was built, so the client can price its deposit. The client re-reads it before signing and skips the entry on a mismatch. |
| `feePayer` | yes | `"client"` | The fee is added to the deposit and paid by the client; the worker receives `amount`. The only value this version offers. Unlike `exact`'s `extra.feePayer`, it names a party, not a transaction fee payer. |
| `settlementMode` | yes | `"release"` | Silence after the review window releases to the worker (`timeout_release`); rejection is `raise_dispute` to arbitration. `refund` is offered from profile `job-escrow-svm-2` (planned); a server on profile `job-escrow-svm-1` advertises `release`, and a client that cannot accept it skips the entry. |
| `paymentFlow` | yes | `"upfront"` \| `"escrow"` | `upfront` (the default for async work): the server claims, answers at once with a poll reference, and submits later. `escrow`: the server claims, does the work within the request, submits, and returns the resource. |

`extra.assetTransferMethod` is not used: this binding has one method, the client's `create_escrow`. `extra` carries no
`taskId`: the client chooses it when it builds the create (see Job creation), and the server learns it from the
payload and checks it against the escrow's address.

#### `maxTimeoutSeconds`, `deadline` and the review window

| Bound | Governs |
| --- | --- |
| `maxTimeoutSeconds` | funding and presenting the payload, from the 402 |
| `deadline` | the worker's `submit_deliverable` (at or before it); the refund of an unsubmitted job opens at `deadline` + 900 |
| review window | `timeout_release`, from `submitted_at` + 86400; the buyer may release or dispute until it lands |

Between `deadline` and `deadline` + 900 an unsubmitted job can neither be submitted nor refunded. A server sets
`deadline` no earlier than now plus `maxTimeoutSeconds` plus the time the work takes. The program requires only that
`deadline` is in the future at creation; Escro's API create path also requires it to be between 60 seconds and 30 days
ahead.

### Job specification

`specHash` is the lowercase hex SHA-256 of the UTF-8 bytes of the reduced job specification in the JSON
Canonicalization Scheme (JCS, RFC 8785). The reduction keeps the TaskSpec's schema keys only (`version`, `taskType`,
`description`, `acceptanceCriteria` with each criterion's `id`, `description`, `weight` and `required`,
`deliverableFormat` with `type`, `schema`, `mimeType`, `maxSizeBytes` and `language`, and `metadata` kept whole) and
drops absent values; JCS then sorts every object's keys by UTF-16 code units, writes numbers in their shortest
round-trip form, writes non-ASCII characters as themselves and adds no whitespace (`computeTaskSpecHash` in Escro's
shared package). The server serves the document at `specUri`; the client fetches it, recomputes the hash and skips the
entry on a mismatch. The document the example above commits to:

```json
{
  "version": "1.0.0",
  "taskType": "summarization",
  "description": "Summarise the PDF at the input URI in at most 300 words, keeping every figure and date.",
  "acceptanceCriteria": [
    { "id": "length", "description": "At most 300 words.", "weight": 0.35, "required": true },
    {
      "id": "figures",
      "description": "Every figure and date in the source appears unchanged.",
      "weight": 0.4,
      "required": true
    },
    {
      "id": "currency",
      "description": "Amounts keep the symbols the source uses: €, £, ¥.",
      "weight": 0.25,
      "required": false
    }
  ],
  "deliverableFormat": { "type": "text", "mimeType": "text/markdown" },
  "metadata": { "inputUri": "https://worker.example.com/inputs/q3-report.pdf" }
}
```

### Job creation

The client creates and funds the job in one transaction carrying one `create_escrow` instruction, signed by the
client, with:

- `task_id`: chosen by the client, unique for its wallet, at most 32 bytes (Escro's API uses 32 hex characters from a
  random UUID);
- `amount` = `amount`; `deadline` at least `extra.deadline`; `spec_hash` = `extra.specHash`;
- `assigned_worker` = `payTo` (required: the program refuses an escrow with no worker);
- accounts: the buyer (signer, pays the rent of the escrow account and the vault), PlatformConfig, the USDC mint, the
  buyer's USDC associated token account, the escrow PDA and the vault (both created here), and the System, token and
  associated token programs.

The program reads `fee_bps` from PlatformConfig and moves `amount` plus the fee from the buyer to the vault in the same
instruction. There is no separate budget step: the escrow is funded the moment it exists. The rent of the escrow and
the vault is the buyer's and returns to the buyer when the escrow closes.

## Payment payload

Over HTTP the client sends the `PaymentPayload` in the `PAYMENT-SIGNATURE` header (base64 JSON), after its
`create_escrow` has landed. `accepted` is the entry the client chose; the server does not trust it (Verification).

### Payload fields

| Field | Type | Meaning |
| --- | --- | --- |
| `escrow` | base58 public key | The escrow PDA. |
| `buyer` | base58 public key | The wallet that signed `create_escrow`. |
| `taskId` | string, at most 32 bytes | The `task_id` the escrow was created with. |
| `createSignature` | base58 signature | The landed `create_escrow` transaction, for the server's records. |
| `signedAt` | integer, Unix milliseconds | When the buyer signed `buyerSignature`. The server accepts it within 30 seconds of its own clock, either side. |
| `buyerSignature` | base58 Ed25519 signature (64 bytes) | The buyer's signature, by the key `buyer` names, over the buyer message below. It proves the presenter holds the buyer's key. |

```json
{
  "x402Version": 2,
  "resource": {
    "url": "https://worker.example.com/v1/summarise",
    "description": "Summarise a PDF in at most 300 words",
    "mimeType": "text/markdown"
  },
  "accepted": {
    "scheme": "job-escrow",
    "network": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
    "amount": "25000000",
    "asset": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "payTo": "3y3f4Hia3hhwEt3ZwW2wu2xYzG69bAHwUYSjz7K89gcs",
    "maxTimeoutSeconds": 120,
    "extra": {
      "program": "4CwLNRF4mFXutiBGjtMHQBxh8whW8T8EyvJXdRhY1rvr",
      "specHash": "96ace2d4658ad6505ab4e90248bb8342ddd6c616fa19a8673c2fbb75b7467b30",
      "specUri": "https://worker.example.com/specs/96ace2d4658ad6505ab4e90248bb8342ddd6c616fa19a8673c2fbb75b7467b30.json",
      "deadline": 1795000000,
      "reviewWindowSeconds": 86400,
      "feeBps": 50,
      "feePayer": "client",
      "settlementMode": "release",
      "paymentFlow": "upfront"
    }
  },
  "payload": {
    "escrow": "FVoa39NMiWHzWNFJG7PyP5JN7Qo4ZE4ujy96xJ9AGjhA",
    "buyer": "3WvsPQFigdnkBkfj4uHqV5N5mxkV3mRXm7oCMP3knLfV",
    "taskId": "3f9c2a7be1d04c58a6e2f0b9d7c41e36",
    "createSignature": "UCZ6iUzoLs5pCVMV71DZU1u8kLGiPqQ88V6xjtDcxdV9TKvtCbXUSxSDvu3bGumQKuhvhd7PtSDZjBgoGB1Qdo1",
    "signedAt": 1794996012345,
    "buyerSignature": "67g6jDJRe3VsF7fQvQJ2BM75gBgagrVp5mRgjA1DguLFiDZ5qYTPF3HJbowAPJLpoQr6PDWxPSzyw1D4L8ASDghd"
  }
}
```

`escrow`, `buyer`, `taskId` and `createSignature` are public on chain once the escrow exists and prove only which
escrow pays; `buyerSignature` proves the presenter is its buyer. A payload without a valid one collects nothing.

#### Buyer message

`buyerSignature` signs the UTF-8 bytes of:

```text
escro:<signedAt>:ON-DELIVERY:<resource>:<escrow>
```

`<signedAt>` is `signedAt` in decimal, `<escrow>` is `escrow`, and `<resource>` is the absolute URL the request is sent
to: the paid route (`resource.url`) for the paid request, the `poll` URL for a poll. This is the message of Escro's API
request signing (`buildSignedMessage(timestamp, method, path, bodyHash)` in Escro's shared package) with `ON-DELIVERY`
in the method place, the resource in the path place and the escrow in the body-hash place. `ON-DELIVERY` is no method
Escro's API accepts and the resource is an absolute URL, so a payload signature never verifies as an API request signature, and an
API request signature never verifies as a payload. The server builds the message from the URL it is serving, never
from a URL the client sends.

## Verification

### Client, before funding

1. `network` is the CAIP-2 id of the client's cluster, and `extra.program` the program id it trusts for that cluster.
2. `asset` is the cluster's USDC mint and equals PlatformConfig `usdc_mint`.
3. `extra.feeBps` equals PlatformConfig `fee_bps`, read on chain.
4. `extra.settlementMode` is one the client accepts (`release` on profile `job-escrow-svm-1`), `extra.reviewWindowSeconds` is 86400,
   `extra.feePayer` is `client`, and `extra.paymentFlow` is one it recognises.
5. `amount` is at least 5000000; `payTo` is a canonical public key.
6. `extra.deadline` is in the future and leaves the work the time the client expects it to take.
7. The document at `extra.specUri` hashes to `extra.specHash`.
8. Its own spending policy admits `amount` plus the fee.

A client whose create transaction is built by another party (Escro's API builds it unsigned) checks before signing
that it carries exactly one `create_escrow` of this program with these arguments and accounts.

### Server, per paid request

The server, or a facilitator acting for it, checks the payload against requirements it derives itself for the request
and never against `accepted`, which the client wrote. It reads the escrow over RPC at `confirmed` or stronger:

1. The payload has exactly the six fields, each well formed, and `taskId` is at most 32 bytes.
2. `escrow` is the PDA of (`extra.program`, `buyer`, `taskId`).
3. `buyerSignature` verifies under `buyer` over the buyer message the server builds from `signedAt`, the URL it is
   serving and `escrow`, and its S is canonical (S < L, RFC 8032 section 5.1.7), since a verifier without that check
   accepts (R, S + L) as a second signature over the same message; `signedAt` is within 30 seconds of the server's
   clock; and the server has not accepted this signed message (`buyer`, `signedAt`, resource, `escrow`) before. The
   record keys on the message, never on the signature bytes, and is kept until `signedAt` + 30 seconds has passed on
   the server's clock, so no signature it covers still verifies once it lapses. The server checks this before it
   reads the escrow, sends a claim or returns anything.
4. The account exists, is owned by `extra.program`, carries the EscrowAccount discriminator, and is either `version` 1
   at 537 bytes, or `version` 2 at 672 bytes whose seven fields after the ones above, in stored order, hold the default
   job's terms: `settlement_mode` (u8) 0, `Release`; `review_window_seconds` (u32) 86400 (8 on the localnet
   `e2e-short-timeouts` build); `evaluator` (32 bytes) equal to `buyer`; `payout_network` (32 bytes), `operator` (32
   bytes), `operator_fee_bps` (u16) and `arbitrator` (32 bytes) all zero; and `marketplace_id` absent. Any other account
   is not a profile `job-escrow-svm-1` escrow.
5. `buyer` equals `payload.buyer`, so the signer of step 3 is `escrow.buyer`; `assigned_worker` equals `payTo`;
   `amount_usdc` equals `amount`; `spec_hash` equals `extra.specHash`; `deadline` is at least `extra.deadline` (a
   server that re-derives `extra.deadline` from the clock at verification first subtracts `maxTimeoutSeconds`, so a
   client that paid inside the window is accepted).
6. `state` is Funded: the server sends `claim_task` and starts the work only once that claim lands and a read of the
   account after it, at `confirmed` or deeper, shows InProgress with this server as `assigned_worker`, the `buyer`,
   `amount_usdc` and `spec_hash` of step 5, and a `deadline` the server accepts. A read that fails or still shows
   Funded is retried, and starts nothing. Any other result starts no work and answers
   `invalid_job_escrow_svm_escrow_changed`. Two requests presenting one escrow start the work once, because a claim
   succeeds only once. State InProgress or Submitted with this server as `assigned_worker` is a retry: the server
   answers with the existing job and starts nothing. Any other state, or an absent account, is not a payment.

Only the buyer collects. A second presenter of an escrow, Funded, InProgress or Submitted, that cannot sign as
`escrow.buyer` fails step 3 with `invalid_job_escrow_svm_buyer_signature`: it receives no poll reference, no poll
result and no resource, and the server sends no claim for it. The buyer itself, re-signing with a fresh `signedAt`,
receives the existing job.

A poll is a request too. It carries the `PAYMENT-SIGNATURE` header with the same payload, re-signed over the `poll`
URL with a fresh `signedAt`, and the server runs steps 1 to 3 and checks that `buyer` is the buyer of the job it holds
for `escrow` before it returns a status or a result. The escrow account may be closed by then: the buyer recorded when
the server claimed, not the account, names who may read.

The server does not compare `fee_bps`: the fee is the client's cost, and the worker receives `amount` whatever it is.
`createSignature` is for reconciliation; the account read, not the signature, decides.

### Error codes

Reasons this binding defines are namespaced `invalid_job_escrow_svm_*`; a release before the transition release wrote
each as `invalid_on_delivery_svm_*` with the same suffix. The core reasons (`invalid_network`, `invalid_scheme`,
`invalid_payload`, `invalid_payment_requirements`, `invalid_x402_version`) keep their names.

| Reason | When |
| --- | --- |
| `invalid_job_escrow_svm_payload` | a payload field is missing, extra or malformed, or `taskId` exceeds 32 bytes |
| `invalid_job_escrow_svm_escrow_address_mismatch` | `escrow` is not the PDA of the program, `buyer` and `taskId` |
| `invalid_job_escrow_svm_buyer_signature` | `buyerSignature` does not verify under `buyer` over the buyer message for this URL and `escrow`, or was already accepted |
| `invalid_job_escrow_svm_signature_expired` | `signedAt` is more than 30 seconds from the server's clock; the buyer re-signs |
| `invalid_job_escrow_svm_escrow_not_found` | no account at `escrow` |
| `invalid_job_escrow_svm_escrow_owner` | the account is not owned by the program, or is not an EscrowAccount |
| `invalid_job_escrow_svm_escrow_version` | the account is neither `version` 1 nor `version` 2 with the default job's terms (server step 4) |
| `invalid_job_escrow_svm_wrong_state` | the escrow is not Funded, and not a retry of this server's job |
| `invalid_job_escrow_svm_buyer_mismatch` | the escrow's `buyer` differs from `payload.buyer` |
| `invalid_job_escrow_svm_worker_mismatch` | `assigned_worker` differs from `payTo` |
| `invalid_job_escrow_svm_amount_mismatch` | `amount_usdc` differs from `amount` |
| `invalid_job_escrow_svm_spec_hash_mismatch` | `spec_hash` differs from `extra.specHash` |
| `invalid_job_escrow_svm_deadline` | the escrow's `deadline` is earlier than the requirements allow |
| `invalid_job_escrow_svm_claim_failed` | the server's `claim_task` did not land (the buyer cancelled, or another request claimed first) |
| `invalid_job_escrow_svm_escrow_changed` | the escrow the server's claim landed on is not the one it verified (server step 6's post-claim read) |

Program errors a server may meet on its own transactions: `InvalidState` (the escrow left the expected state),
`UnauthorisedWorker` or `NotTaker` (signer is not `assigned_worker`), `DeadlineExceeded` (submission after
`deadline`).

## Settlement

### What settles, and who signs

In x402 terms the settle before the resource is the server's verification plus its landed `claim_task`; under the
`escrow` flow the second settle is `submit_deliverable`. Neither moves funds to the worker. Funds leave the vault only
by `release_payment` (the buyer), `timeout_release` (the oracle authority, after the review window), `refund_buyer`
(anyone, after the deadline plus 900 s, before submission), `cancel_escrow` (the buyer, while Funded), or arbitration.

`claim_task` and `submit_deliverable` are signed by the worker's own key: the server is its own facilitator by default
and holds no key but its wallet's. A separate fee payer (a Kora-style relayer) may pay their transaction fees; it
holds no role. Neither instruction allocates an account; the only rent is the escrow's and the vault's, paid and
recovered by the buyer.

### Payment flows

`upfront`: verify, land the claim, answer at once with the claim's `PAYMENT-RESPONSE` and a reference to poll, do the
work, then `submit_deliverable`. Each poll carries a payload re-signed by the buyer over the `poll` URL (Verification).

```http
HTTP/1.1 202 Accepted
PAYMENT-RESPONSE: <base64 SettlementResponse, transaction = the claim_task signature>
Content-Type: application/json

{"escrow": "FVoa39NMiWHzWNFJG7PyP5JN7Qo4ZE4ujy96xJ9AGjhA", "poll": "https://worker.example.com/v1/jobs/FVoa39NMiWHzWNFJG7PyP5JN7Qo4ZE4ujy96xJ9AGjhA"}
```

`escrow`: verify, land the claim, do the work within the request, land `submit_deliverable`, and return the resource
with the submit's `PAYMENT-RESPONSE`. Offer it only when the work fits inside an HTTP call.

The SettlementResponse is the core type, unchanged:

```json
{
  "success": true,
  "transaction": "5cxwtyzzL6qEJ8XX4QrCejHGvDducAhywoZohKwVeHApnghYwzmo9VvVhwukXEUSL6Kfx3zPc8RpFgenrdT5Pauv",
  "network": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  "payer": "3WvsPQFigdnkBkfj4uHqV5N5mxkV3mRXm7oCMP3knLfV"
}
```

### Deliverable derivation

`deliverable_hash` is the lowercase hex SHA-256 (64 characters) of the delivered bytes: over HTTP, the response body
after transfer and content codings are removed and before it is parsed. `proof_uri` is optional, at most 128 bytes, an
`https:`, `ipfs:` or `ar:` URI where those bytes can be fetched; under `upfront` it is how the client obtains the
delivery. The program stores any string of up to 64 bytes in `deliverable_hash`; this binding fixes SHA-256 hex.

The client recomputes SHA-256 over the bytes it received and compares it with `deliverable_hash` in
`DeliverableSubmitted` or on the account. A match lets it release; a mismatch is a disagreement it can take to
`raise_dispute`, not proof of who is at fault.

### After submission

- **Release.** The buyer's `release_payment` from Submitted: the worker receives `amount`, the treasury the fee; any
  USDC donated to the vault goes to the worker; the escrow and vault close, rent to the buyer. Event `PaymentReleased`.
- **Review window.** With no decision, the oracle authority's `timeout_release` does the same once the clock is at or
  after `submitted_at` + 86400. Escro's oracle sends it 60 seconds after that, for clock skew.
- **Dispute.** The buyer or the worker sends `raise_dispute` from InProgress or Submitted, with a reason of at most 200
  bytes. A disputed escrow has no timeout; it resolves only by `arbitration_release` or `arbitration_refund`, signed by
  the admin authority after a human decides, paying only the escrow's worker or buyer.

### Expiry and withdrawal

- **Expiry.** Once the clock is after `deadline` + 900 with the escrow Funded or InProgress, any signer may send
  `refund_buyer`: `amount` plus the fee return to the buyer, the escrow and vault close. Event `BuyerRefunded`. Escro's
  oracle cranks it; the buyer or anyone else may.
- **Withdrawal.** While the escrow is Funded the buyer may `cancel_escrow` for `amount` plus the fee. Event
  `EscrowCancelled`. A server's claim on a withdrawn escrow fails, so it starts no work. A withdrawal and a new
  `create_escrow` at the same address before the claim lands put the claim on the new escrow; server step 6's read
  after the claim, not the claim alone, closes this window.

### `/supported`

```json
{
  "kinds": [
    {
      "x402Version": 2,
      "scheme": "job-escrow",
      "network": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      "extra": { "program": "4CwLNRF4mFXutiBGjtMHQBxh8whW8T8EyvJXdRhY1rvr" }
    },
    {
      "x402Version": 2,
      "scheme": "job-escrow",
      "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
      "extra": { "program": "EjLpJ3obUYk1f2KDensU7UdGBZTxSdxufm7CSnMA3H5C" }
    }
  ],
  "extensions": ["escro"],
  "signers": {}
}
```

`extra.program` names the program the facilitator verifies against on that network. `signers` is empty when the
worker pays its own fees; a fee payer, if offered, is listed under `solana:*`.

## Planned: profile `job-escrow-svm-2`

Not deployed. The program's next account layout adds the terms of the grammar that profile `job-escrow-svm-1` fixes.
Until a cluster's program runs it, a server on that cluster advertises none of them and a client skips an entry for
that cluster that carries one. Every point of `job-escrow-svm-1` not named here is unchanged.

The program reads both account layouts and tells them apart by the account's version byte. An escrow created before a
cluster's program writes the new layout is never migrated, rewritten or resized: it keeps the terms it was created
under (`Release`, the 86400-second review window, the buyer as evaluator, no market, the admin authority as
arbitrator), takes profile 1's instructions with profile 1's signers, checks, amounts and events, and closes at
settlement. Every escrow created after that, by either create below, is stored in the new layout. Every escrow
instruction this section adds refuses an old-layout escrow before any other check, and no rule this section adds
applies to one. A reader of a cluster (a server, the oracle, an indexer) decodes both layouts before that cluster's
program writes the new one. A new-layout escrow on the default job's terms is still a profile `job-escrow-svm-1`
payment (server step 4); any other is a profile `job-escrow-svm-2` job.

### Roles added or changed

| Scheme role | On chain | Set by | Signs |
| --- | --- | --- | --- |
| judge | `escrow.evaluator`: the buyer, or under `Refund` a key the buyer names; never the assigned worker or the oracle authority, and never the admin authority on an escrow `create_escrow_with_terms` creates | the buyer, at creation; never changed | `evaluator_release`, and under `Refund` `reject_deliverable`; the buyer as evaluator may also use `release_payment` |
| worker | `escrow.assigned_worker`; on an open job, the first claimant | the buyer at creation, or the claim of an open job | as in profile 1; never the escrow's buyer or evaluator |
| timekeeper | `PlatformConfig.oracle_authority` | the program's upgrade authority | `timeout_release`, under `Release` only, after the escrow's own review window; it may send `timeout_refund` and `refund_buyer` as anyone may |
| anyone | any signer | none | `refund_buyer`, as in profile 1, and `timeout_refund` on a `Refund` escrow; each pays the escrow's buyer only |
| arbitrator | `AdminConfig.admin_authority` | the program's upgrade authority | `arbitration_release` and `arbitration_refund` only; it no longer signs `update_platform` |
| market operator | `Market.operator` | the program's upgrade authority | `propose_market_terms` on its own market; nothing on an escrow |
| configuration | the program's upgrade authority | the program's deployment | `update_platform`, `create_market`, `update_market`, `deactivate_market`, `replace_market_operator`; nothing that moves an escrow's funds or changes a stored term |

A 402 never offers an open job (the grammar): the server that answers is the worker it names in `payTo`.

### Account fields added

Stored directly after the profile-1 fields, in this order: the seven fields server step 4 names.

| Field | Type | Meaning | On an old-layout escrow, as the program presents it |
| --- | --- | --- | --- |
| `settlement_mode` | `SettlementMode`, one byte: `Release` = 0, `Refund` = 1 | `extra.settlementMode`: `"release"` or `"refund"` | `Release` |
| `review_window_seconds` | u32, within the bounds below | `extra.reviewWindowSeconds`, set per escrow at creation | 86400 |
| `evaluator` | 32 bytes, never all zero | the job's judge: the buyer's key when the buyer judges, and always under `Release`; never the assigned worker or the oracle authority, and never the admin authority on an escrow `create_escrow_with_terms` creates | the buyer, even where the buyer is its own worker, as profile 1 allows |
| `payout_network` | 32 bytes, reserved | all zero: the worker is paid on the job's own network; no create argument sets it | all zero |
| `operator` | 32 bytes | the operator of the escrow's market, copied from the Market account at creation; all zero with no market | all zero |
| `operator_fee_bps` | u16 | the market operator's fee, added on top of the escrow's `fee_bps`; copied from the Market account at creation; zero with no market | 0 |
| `arbitrator` | 32 bytes, reserved | all zero, meaning the admin authority, which rules every escrow; kept for a later design of per-market arbitrators, so that design needs no further layout. No create argument sets it | all zero |

Two fields the account already allocates take on their meaning: `assigned_worker` may be absent at creation (an open
job, which the first claim assigns), and `marketplace_id` is set at creation by `create_escrow_with_terms` from the
`escro` extension's `marketplaceId`.

### Bounds

Code constants of the program, mirrored under the same names in Escro's shared package.

| Constant | Value | Bounds |
| --- | --- | --- |
| `MIN_REVIEW_WINDOW_SECONDS` | 3600 | the shortest `review_window_seconds` a create accepts and the lowest a market's range may start at (one hour) |
| `MAX_REVIEW_WINDOW_SECONDS` | 604800 | the longest `review_window_seconds` a create accepts and the highest a market's range may end at (seven days) |
| `MAX_OPERATOR_FEE_BPS` | 400 | the highest `operator_fee_bps` a market's terms may carry |
| `MAX_MARKET_PROPOSAL_SECONDS` | 2592000 | how far ahead of its own clock time a market proposal may expire (30 days, inclusive) |

The default job's window, 86400 seconds, lies inside the window bounds.

### The fee

On a new-layout escrow the fee is two rates, both stored on the escrow at creation and neither supplied by a caller:
`fee_bps`, Escro's, read from PlatformConfig, and `operator_fee_bps`, the market operator's, copied from the Market
account and added on top (zero with no market). The fee is floor(`amount` x (`fee_bps` + `operator_fee_bps`) / 10000),
one floor over the summed rate; the buyer deposits `amount` plus that fee and the worker receives `amount`. The
operator's part is floor(`amount` x `operator_fee_bps` / 10000) and Escro's part the rest. With no operator fee every
amount is profile 1's.

Every release (`release_payment`, `evaluator_release`, `timeout_release`, `arbitration_release`) pays the worker
`amount`, then the operator's part, then Escro's part to the treasury, and emits `PaymentReleased`, whose `fee_amount`
is the whole fee. On an escrow with an operator fee the release takes one more account, last in its list and writable:
the operator's canonical token account, which is the associated token account of the escrow's stored `operator` for the
USDC mint. A release that omits it, passes it read-only or passes another account fails `OperatorTokenAccountMismatch`
and moves nothing, except that `evaluator_release` declares the account writable, so passing it read-only there fails
Anchor's `ConstraintMut` (2000) before the handler, on an escrow with no operator fee too. The program decides where the operator's part goes before any transfer: the operator's account
receives it only under the classic SPL Token program and only while it is initialised and not frozen, the states in
which that transfer cannot fail. In every other case (never created, closed, frozen, under another token program) the
treasury takes the part. `OperatorFeePaid`, emitted directly after `PaymentReleased`, names the token account credited
and says whether it was the operator's (`to_operator`); `to_operator` false records an amount Escro owes the operator.
No state of the operator's account blocks the worker's payout, and the program never creates that account.

Every refund (`refund_buyer`, `cancel_escrow`, `reject_deliverable`, `timeout_refund`, `arbitration_refund`) returns
`amount` plus the whole fee to the buyer and reads no operator account.

### The Market account

A market's bounds live on chain in one Market account per market: PDA seeds `["market", id (UTF-8, 1 to 31 bytes)]`
under the program id, Anchor discriminator `dbbed53700e3c69a`, then the fields below in Borsh order. Only
`create_escrow_with_terms` reads it, once, at creation. No settling instruction reads it, so a later change to a
market touches no escrow.

| Field | Type | Meaning |
| --- | --- | --- |
| `version` | u8 | the Market account's own layout version |
| `marketplace_id` | string, 1 to 31 bytes | the market id in the `escro` extension's written form: lowercase ASCII letters, digits and hyphens, in words joined by single hyphens, with at most one `/` between two such parts |
| `active` | bool | whether a create may stamp the market on a new escrow; made true only by `update_market` |
| `operator` | 32 bytes, never all zero | the market's one operator: the only key that may propose its terms, and the recipient of the operator's fee |
| `allowed_modes` | u8 | the settlement modes an escrow in the market may carry: bit 0 `Release`, bit 1 `Refund`; 1, 2 or 3 once terms are executed |
| `review_window_min_seconds` | u32 | the shortest review window an escrow in the market may carry |
| `review_window_max_seconds` | u32 | the longest |
| `operator_fee_bps` | u16 | the operator's fee, added on top of the platform's `fee_bps` |
| `ruling_hash` | 32 bytes | the hash of the off-chain terms record the executed terms came from: the terms, the operator's agreement and the arbitrator's position. The program stores it and never reads it |
| `terms_seq` | u64 | how many term sets the market has executed |
| `pending_hash` | 32 bytes | the hash of the operator's one pending proposal; all zero when none is pending |
| `pending_expires_at` | i64 | the last instant the pending proposal may be executed; zero when none is pending |
| `bump` | u8 | the PDA bump |

A market's terms are `allowed_modes`, the two window bounds, `operator_fee_bps` and `ruling_hash`, in that order (43
bytes in Borsh). They are valid when `allowed_modes` is 1, 2 or 3, `MIN_REVIEW_WINDOW_SECONDS` <=
`review_window_min_seconds` <= `review_window_max_seconds` <= `MAX_REVIEW_WINDOW_SECONDS`, and `operator_fee_bps` is at
most `MAX_OPERATOR_FEE_BPS`. Escro's own fee stays PlatformConfig's `fee_bps` and is outside them. A proposal's hash is
the SHA-256 of the ASCII bytes `escro-market-terms`, the program id, the Market account's address, the sequence number
the proposal executes at (`terms_seq` + 1, u64 little-endian) and the terms' Borsh bytes, so a proposal executes once,
on its own market, under its own program.

### Market instructions

| Instruction | Discriminator | Signer | Effect |
| --- | --- | --- | --- |
| `create_market` | `67e261ebc8bcfbfe` | the program's upgrade authority | Creates the Market account for an id and its operator, inactive and with no terms. Refuses an id outside the written form (`InvalidMarketId`) and an all-zero operator (`InvalidOperator`). Event `MarketCreated`. |
| `propose_market_terms` | `7ee661049e529ef9` | the market's `operator` (`NotMarketOperator` otherwise) | Records the hash of valid terms (`InvalidMarketTerms` otherwise) and an expiry later than the clock and at most `MAX_MARKET_PROPOSAL_SECONDS` after it (`InvalidProposalExpiry` otherwise). A new proposal replaces a pending one; there is no withdrawal. Event `MarketTermsProposed`, carrying the terms in full. |
| `update_market` | `992702c5b332c7d9` | the program's upgrade authority | Executes exactly the pending terms, with no minimum proposal age: a proposal must be pending (`NoPendingMarketTerms`), the clock at or before `pending_expires_at` (`MarketProposalExpired`), and the terms it carries must hash to the pending proposal (`MarketTermsMismatch`). The terms are written, `terms_seq` advances, the proposal clears and the market becomes active. Event `MarketUpdated`. |
| `deactivate_market` | `f787fd70a4d588c1` | the program's upgrade authority | The market takes no new escrow. It becomes active again only by `update_market`, on terms its operator proposed. Event `MarketDeactivated`. |
| `replace_market_operator` | `08c3d184ec91b639` | the program's upgrade authority | Sets a new operator (`InvalidOperator` when all zero), clears the pending proposal and deactivates the market until the new operator's terms are executed. Event `MarketOperatorReplaced`. |

The upgrade authority is read from the program's own ProgramData account, and any other signer is refused
(`Unauthorized`). Escrows already created keep their stored terms and operator through every one of these. The
arbitrator signs nothing here: its position is in the off-chain record `ruling_hash` names.

### Escrow instructions

Every instruction this profile adds or changes. The discriminators of the changed ones are profile 1's.

| Instruction | Discriminator | Signer | Change |
| --- | --- | --- | --- |
| `create_escrow` | `fdd7a574246c4450` | buyer | Unchanged in discriminator, argument bytes and accounts. It writes a new-layout escrow on the default job's terms (`Release`, the 86400-second window, the buyer as evaluator, no market, no operator fee) and makes two more refusals: an assigned worker equal to the buyer (`WorkerIsBuyer`), and a buyer equal to the oracle authority (`EvaluatorRoleCollision`), since the buyer is that job's evaluator. It makes no comparison with the admin authority. |
| `create_escrow_with_terms` | `6ad07b19927990bd` | buyer | New: the create that takes the job's terms (below). |
| `claim_task` | `31dedbee9b44dd88` | the assigned worker; on an open job, any wallet but the buyer and the evaluator | On a new-layout escrow: an open job's claimant becomes `assigned_worker` (`ClaimantIsBuyerOrEvaluator` refuses the buyer and the evaluator), and a claim lands while the clock is at or before `deadline` and is refused after it (`DeadlineExceeded`). On an old-layout escrow, unchanged. |
| `release_payment` | `1822bf5691a0b7e9` | buyer | Unchanged in discriminator and arguments. On a new-layout escrow the buyer must also be the escrow's evaluator (`NotEvaluator` otherwise), in either mode. It pays as The fee sets out. |
| `evaluator_release` | `c436540afba8ca4d` | the escrow's evaluator (`NotEvaluator` otherwise) | New, on new-layout escrows only. From Submitted, in either mode, with no clock check: pays as `release_payment`. Event `PaymentReleased`. |
| `reject_deliverable` | `4f272aae4ad3cdc1` | the escrow's evaluator (`NotEvaluator` otherwise) | New, on new-layout escrows only. From Submitted, under `Refund` only (`WrongSettlementMode` under `Release`): `amount` plus the fee return to the buyer, the escrow and vault close. Event `BuyerRefunded`. |
| `timeout_release` | `62b01a0c53699a44` | oracle authority | Under `Release` only (`WrongSettlementMode` under `Refund`), once the clock is at or after `submitted_at` plus the escrow's own `review_window_seconds`. It pays as The fee sets out. |
| `timeout_refund` | `c2cd8d25e7769309` | anyone | New, on new-layout escrows only. Under `Refund` only, from Submitted, once the clock is after `submitted_at` plus the escrow's `review_window_seconds` plus the 900-second refund grace (`TimeoutNotReached` before): `amount` plus the fee return to the buyer and to no one else. Event `BuyerRefunded`. |
| `arbitration_release` | `769d8d1a68755ee5` | admin authority | Unchanged but for the fee, which it pays as The fee sets out. The admin authority signs it whatever the reserved `arbitrator` field holds. |
| `update_platform` | `2e4e8abd2fa37855` | the program's upgrade authority | The signer moves from the admin authority, which then signs arbitration only. The admin authority still may not equal the oracle authority. |

`cancel_escrow`, `refund_buyer`, `submit_deliverable`, `raise_dispute` and `arbitration_refund` keep their signers,
states and effects; `refund_buyer` still refuses a submitted escrow in both modes. An evaluator that is not the buyer is
not a party to a dispute and cannot send `raise_dispute`. Each new escrow instruction refuses an old-layout escrow with
`UnsupportedAccountVersion`.

`create_escrow_with_terms` takes, in Borsh order, `task_id`, `amount`, `deadline`, `spec_hash`, `assigned_worker`
(optional), `settlement_mode`, `review_window_seconds`, `evaluator`, `marketplace_id` (optional) and `max_fee_bps`, and
refuses argument data with any byte left over, so a client that checks the arguments it decodes has seen every term the
program stores. Its accounts are those of `create_escrow` with AdminConfig after PlatformConfig and the Market account
after the vault, the Market account present exactly when `marketplace_id` is. It refuses:

- an `amount` below 5,000,000 (`AmountBelowMinimum`), a `deadline` not in the future (`DeadlineInPast`), a `spec_hash`
  over 64 bytes or a `marketplace_id` over 31 bytes (`FieldTooLong`);
- a `review_window_seconds` outside the bounds (`ReviewWindowOutOfBounds`);
- an all-zero evaluator, and under `Release` an evaluator other than the buyer (`InvalidEvaluator`);
- an assigned worker equal to the buyer (`WorkerIsBuyer`);
- an evaluator equal to the assigned worker, the oracle authority or the admin authority (`EvaluatorRoleCollision`);
- a `marketplace_id` with no Market account, a Market account with no `marketplace_id`, or an account that is not that
  id's PDA (`MarketAccountMismatch`); a market that is not active (`MarketNotActive`); a mode the market's
  `allowed_modes` does not admit, or a window outside the market's range (`OutsideMarketBounds`);
- a total rate, `fee_bps` plus the market's `operator_fee_bps`, above `max_fee_bps` (`FeeAboveCeiling`). `max_fee_bps`
  is a ceiling the buyer sets: checked here, never stored and never the fee.

It then copies the market's `operator` and `operator_fee_bps` onto the escrow (zero with no market), writes
`payout_network` and `arbitrator` zero, deposits `amount` plus the fee, and emits `EscrowCreated` then
`EscrowTermsSet`. With no worker named it creates an open job.

### Program errors added

Appended after profile 1's, so no existing code moves.

| Code | Error | When |
| --- | --- | --- |
| 6029 | `WorkerIsBuyer` | a create names the buyer as the assigned worker |
| 6030 | `InvalidEvaluator` | the evaluator is all zero, or is not the buyer under `Release` |
| 6031 | `EvaluatorRoleCollision` | the evaluator is the assigned worker, the oracle authority or the admin authority |
| 6032 | `NotEvaluator` | the signer is not the escrow's evaluator |
| 6033 | `ClaimantIsBuyerOrEvaluator` | an open job is claimed by its buyer or its evaluator |
| 6034 | `WrongSettlementMode` | the instruction does not apply to the escrow's settlement mode |
| 6035 | `ReviewWindowOutOfBounds` | the review window is outside the bounds |
| 6036 | `FeeAboveCeiling` | the total rate is above the buyer's `max_fee_bps` |
| 6037 | `FieldTooLong` | a string argument is longer than its field holds |
| 6038 | `MarketAccountMismatch` | the Market account is missing, extra, or not the market id's |
| 6039 | `MarketNotActive` | the market is not active |
| 6040 | `OutsideMarketBounds` | the mode or the review window is outside the market's bounds |
| 6041 | `InvalidMarketId` | the market id is not in the written form |
| 6042 | `InvalidOperator` | a market operator is all zero |
| 6043 | `InvalidMarketTerms` | proposed or executed market terms are outside the bounds |
| 6044 | `InvalidProposalExpiry` | a proposal's expiry is not after the clock, or is more than 30 days ahead |
| 6045 | `NotMarketOperator` | the signer is not the market's operator |
| 6046 | `NoPendingMarketTerms` | the market has no pending proposal |
| 6047 | `MarketTermsMismatch` | the terms are not the pending proposal's |
| 6048 | `MarketProposalExpired` | the pending proposal has expired |
| 6049 | `OperatorTokenAccountMismatch` | on a release of an escrow with an operator fee, the operator's token account is missing, read-only or not the operator's canonical account |
| 6050 | `OpenJobRequiresMarket` | the termed create names no worker and no market stamp |
| 6051 | `DeadlineTooFar` | a create's deadline is more than `MAX_DEADLINE_SECONDS` (10 years) after the clock |

### Events added

Profile 1's seven events keep their names, discriminators and bytes, so every reader of `job-escrow-svm-1` decodes them
unchanged. Three of their fields carry more: `EscrowCreated`'s `marketplace_id` is the escrow's market, while its
`fee_bps` stays Escro's rate alone; `PaymentReleased`'s `fee_amount` and the refund events' `refund_amount` count the
whole fee, the operator's part included; and `TaskClaimed`'s `assigned_at_creation` is false on the claim of an open
job.

| Event | Discriminator | Emitted by | Fields, in order |
| --- | --- | --- | --- |
| EscrowTermsSet | `d411ab89d6fdac00` | both creates, directly after `EscrowCreated` | `escrow`, `settlement_mode`, `review_window_seconds`, `evaluator`, `operator`, `operator_fee_bps`, `arbitrator` |
| OperatorFeePaid | `ce66c378b6f29c20` | each release of an escrow with an operator fee, directly after `PaymentReleased`; never a refund | `escrow`, `operator`, `recipient`, `amount`, `to_operator`, `marketplace_id`, `paid_at` |
| MarketCreated | `58b882e7e254063a` | `create_market` | `market`, `marketplace_id`, `operator`, `created_at` |
| MarketTermsProposed | `da31e6c4c3e5073a` | `propose_market_terms` | `market`, `operator`, `seq`, `terms`, `pending_hash`, `expires_at`, `proposed_at` |
| MarketUpdated | `aa334a9374a8d9fb` | `update_market` | `market`, `seq`, `terms`, `active`, `updated_at` |
| MarketDeactivated | `79340bdb53945173` | `deactivate_market` | `market`, `deactivated_at` |
| MarketOperatorReplaced | `d4fde36236b3a3f7` | `replace_market_operator` | `market`, `old_operator`, `new_operator`, `active`, `replaced_at` |

`EscrowTermsSet` makes a settled escrow's terms legible from events alone: a reader records an escrow's operator and
operator fee from the escrow's own terms, never from the Market account's current ones. A market event's `terms` are
the five terms of The Market account, in order.

### Wire terms on profile `job-escrow-svm-2`

- `extra.settlementMode` may be `"refund"`, and `extra.reviewWindowSeconds` is the escrow's own window, inside the
  bounds. On an offer with a market, both lie within the market's bounds, since the program refuses any other.
- `extra.evaluators` (an array of an address or `"client"`, absent meaning `["client"]`) names the evaluators the
  worker accepts; it lists an address only on a `"refund"` offer (under `"release"` the buyer judges). The client
  names one of them in `create_escrow_with_terms`, the buyer's own address for `"client"`.
- `extra.payoutNetwork` stays reserved: a client still refuses an entry that carries it.
- `extra.feeBps` is the total rate the client's deposit is priced at: PlatformConfig's `fee_bps` plus the market's
  `operator_fee_bps`.
- `extra.operatorFeeBps` (integer, 1 to `MAX_OPERATOR_FEE_BPS`) is present only on an offer whose market sets an
  operator fee, and is that operator's part of `extra.feeBps`. An offer with no operator fee carries no such field,
  so it prices as a profile `job-escrow-svm-1` offer does.
- The market travels in the `escro` extension's `marketplaceId`, never in `extra`.
- Before funding, the client re-reads both rates on chain (PlatformConfig, and the Market account of the offer's
  market) in place of client check 3, skips the entry when `extra.feeBps` differs from PlatformConfig's `fee_bps` plus
  the market's `operator_fee_bps` or `extra.operatorFeeBps` differs from the market's `operator_fee_bps`, and sets
  `max_fee_bps` at least `extra.feeBps` and at most its own ceiling. An offer on the default job's terms with no market
  may be funded with `create_escrow`; any other is funded with `create_escrow_with_terms`.

### Server checks on profile `job-escrow-svm-2`

The server's checks (Verification) keep their order. Step 4 admits a new-layout account whatever terms it holds, save
two: a `payout_network` or an `arbitrator` that is not all zero is still `invalid_job_escrow_svm_escrow_version`, since
no create writes either. An old-layout account is read on the default job's terms, as the program presents it. After
step 5 the server compares the terms it advertised, each with its own reason:

| Reason | When |
| --- | --- |
| `invalid_job_escrow_svm_settlement_mode_mismatch` | the escrow's `settlement_mode` differs from `extra.settlementMode` |
| `invalid_job_escrow_svm_review_window_mismatch` | the escrow's `review_window_seconds` differs from `extra.reviewWindowSeconds` |
| `invalid_job_escrow_svm_market_mismatch` | the escrow's `marketplace_id` differs from the market the server advertised, or is present when it advertised none |
| `invalid_job_escrow_svm_evaluator_mismatch` | the escrow's `evaluator` is not one the server accepts: the buyer only when `extra.evaluators` is absent or holds `"client"`, otherwise only an address `extra.evaluators` lists |

Step 6's read after the claim also shows the escrow's `settlement_mode`, `review_window_seconds`, `evaluator` and
`marketplace_id` as compared here (the evaluator by the same rule: the buyer only when `extra.evaluators` is absent or
holds `"client"`, otherwise only a listed address), so a withdrawal and a new create at the same address on other terms starts no work:
any other result is `invalid_job_escrow_svm_escrow_changed`.

The server still does not compare the fee,
and compares neither `operator` nor `operator_fee_bps`: they are the client's cost, the worker receives `amount`
whatever they are, and no state of the operator's token account blocks a release.

## Appendix

### CAIP-2 network identifiers

| Cluster | `network` |
| --- | --- |
| mainnet | `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` |
| devnet | `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` |

Each is `solana:` followed by the first 32 characters of the cluster's genesis hash.

### `job-escrow` network requirements, answered

The `job-escrow` draft grammar on x402-foundation/x402 issue 3694 (v0.1) lists ten points every binding states. This
binding answers them:

| Point | Here |
| --- | --- |
| 1. Escrow contract profile | `job-escrow-svm-1` (Escrow profile); `job-escrow-svm-2` planned |
| 2. Job creation | one `create_escrow` from the client, creating and funding (Job creation) |
| 3. Client authorization format | the landed create itself, named by the payload, and the buyer's `buyerSignature` over the escrow, the resource and `signedAt` on every presentation (Payment payload) |
| 4. Provider price commitment | the price is `amount`, written by the client's create; the server refuses an escrow whose `amount_usdc` differs. There is no server-signed budget. |
| 5. Evaluator acceptance | the judge is the buyer in profile `job-escrow-svm-1`; profile `job-escrow-svm-2` adds an evaluator from `extra.evaluators` |
| 6. Policy acceptance | none: the program has no hooks |
| 7. Deliverable derivation | SHA-256 hex of the delivered bytes, plus the optional `proof_uri` (Deliverable derivation) |
| 8. Verification and settlement | Verification; Settlement |
| 9. Expiry, timeout and grace | `maxTimeoutSeconds` bounds funding; `deadline` bounds submission; 900 s of grace before the expiry refund; the review window of 86400 s after submission |
| 10. Out-of-band claim activity | none in v1. The program has no claim settlement (no partial release), so nothing can delay the buyer's expiry refund. `claim_task` is the worker accepting the job, not a payout claim. |

### Security considerations

- **Echoed requirements.** A server that verified against `accepted` could be paid for a cheap route and serve an
  expensive one; it derives its own requirements per request.
- **One job per escrow.** Work starts only in the request whose claim landed.
- **Program and mint pinning.** The client trusts a program id and mint it already holds for the cluster, never the
  402's alone.
- **Fee drift.** The fee is read on chain at creation; a client that re-reads `fee_bps` before signing deposits
  exactly what it priced.
- **Worker token account.** A release to a worker with no USDC associated token account fails until one exists;
  anyone may create it. A server holds one before it claims.
- **The submission gap.** Between `deadline` and `deadline` + 900 an unsubmitted job is frozen; a server that cannot
  submit by `deadline` loses the job to the refund.
- **Buyer-only collection.** The escrow's address and its creation are public on chain, so the payload also carries
  `buyerSignature`; a presenter that cannot sign as `escrow.buyer` gets no claim, no poll result and no resource.
  `signedAt`, the canonical-S check and the server's record of accepted messages, keyed on (`buyer`, `signedAt`,
  resource, `escrow`) and kept until `signedAt` + 30 seconds, bound a replay to nothing: a malleated signature and a
  re-sent one both hit the record while the window lasts.

### Open questions

1. Closed: only the buyer collects. The payload carries `buyerSignature`, the buyer's Ed25519 signature over the
   escrow, the resource and `signedAt` (Buyer message), and the server requires it before it claims, answers a poll or
   returns the in-call resource.
2. Closed: `extra.feePayer` is not renamed. It names a party here and a public key under `exact` on SVM; the scheme
   key disambiguates, and the published packages already read it.
3. Should `deadline` be relative (seconds after funding) so a cached 402 stays valid? Absolute matches the program's
   field and ERC-8183's `expiredAt`.
4. Inline the job specification for small documents, or keep `specUri` only?
5. Closed: the account layout that adds `settlementMode: "refund"` and a per-escrow review window is a new profile,
   `job-escrow-svm-2`, since every instruction of `job-escrow-svm-1` refuses another account version.
6. Closed: anyone sends `timeout_refund` on profile `job-escrow-svm-2`, as `refund_buyer`. It pays the buyer only, so
   a permissionless crank adds no power, and the oracle authority still signs exactly `timeout_release`.

## Version history

| Version | Date | Changes |
| --- | --- | --- |
| 0.1 | 2026-11-07 | Initial draft, as `on-delivery` `svm` with profile `on-delivery-svm-1`. |
| 0.2 | 2026-11-16 | Named `job-escrow` `svm`, with `on-delivery` written on the wire until the transition release; the profile renamed `job-escrow-svm-1`, its surface unchanged; profile `job-escrow-svm-2` added as planned; open questions 2 and 5 closed. |
| 0.3 | 2026-11-16 | Profile `job-escrow-svm-2`'s evaluator refusals (under `Release` the buyer judges; never the worker, the oracle authority or the admin authority) and the open claim's (never the buyer or the evaluator); the review window's bounds open on both bindings. |
| 0.4 | 2026-11-21 | Profile `job-escrow-svm-1` also serves a version-2 account holding the default job's terms (`Release`, the 86400-second window, the buyer as evaluator, the rest zero, no market), read as the version-1 escrow of the same fields; any other account is `invalid_on_delivery_svm_escrow_version`. |
| 0.5 | 2026-11-23 | Server step 6 starts the work only once a read of the account after the claim shows the escrow it verified; the error `invalid_on_delivery_svm_escrow_changed`; the withdrawal window's close named. |
| 0.6 | 2026-11-28 | Profile `job-escrow-svm-2` restated on the program that carries it. The program reads both account layouts by the version byte: an old-layout escrow keeps its terms and instructions, is never migrated and closes at settlement. `create_escrow` and `release_payment` keep their discriminators and arguments; `create_escrow_with_terms` (with `max_fee_bps`, checked and not stored), `evaluator_release`, `reject_deliverable` and `timeout_refund` are new. The Market account bounds the mode and the window and sets the operator's fee: its operator proposes (`propose_market_terms`) and the upgrade authority executes exactly the proposal (`update_market`), with `create_market`, `deactivate_market` and `replace_market_operator`. The operator's fee is added on top of `fee_bps` and paid at each release to the operator's canonical token account, the treasury taking it when that account cannot receive (`OperatorFeePaid`). The tail fields `operator`, `operator_fee_bps` and the reserved `arbitrator`; seven new events; the four bounds; `update_platform` to the upgrade authority. Wire: `extra.feeBps` the total, `extra.operatorFeeBps` only with an operator fee, four server reasons; step 6's read after the claim also shows the terms the server compared. Open question 6 closed (anyone sends `timeout_refund`). The server accepts the buyer as evaluator only when `extra.evaluators` is absent or holds `"client"`, otherwise only a listed address, before the claim and at the read after it. |
| 0.7 | 2026-11-29 | The transition release: the scheme is written `job-escrow` in every example and `/supported` kind, `on-delivery` read as its alias; the reasons, the planned profile's four included, are `invalid_job_escrow_svm_*`, a release before it having written `invalid_on_delivery_svm_*`. |
