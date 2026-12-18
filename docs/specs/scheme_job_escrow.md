# Scheme: `job-escrow`

Version 0.6, 2026-11-29, draft. Chain-agnostic grammar. Network bindings: [Solana](./scheme_job_escrow_svm.md) (the
Escro program) and [EVM](./scheme_job_escrow_evm.md) (Escro's ERC-8183 contract on Base). Both are reference
implementations of this one grammar.

## Summary

`job-escrow` is an asynchronous x402 payment scheme for work that takes time. At the request the client locks the price
in an escrow that names the resource server as the worker; the server does the work and commits a hash of what it
delivered; the client, or under `settlementMode: "refund"` an evaluator it names, judges the delivery and releases the
funds or, under `refund`, rejects it, and either party may dispute it. Two clocks bound every job: a job with no
submission by its deadline refunds the client, and a submitted job settles by itself when its review window ends with no
decision, in the direction its `settlementMode` names.

Where `exact` pays at the request, `job-escrow` locks at the request and pays on delivery. The scheme never judges
the quality of a delivery: the client, or a judge it names, decides; the network enforces the transitions and the
clocks.

The scheme is the one drafted as `job-escrow` on x402-foundation/x402 issue 3694. This document is its grammar as
Escro implements it on two networks; the appendix maps it onto those drafts and onto ERC-8183.

## The scheme name and its alias

The scheme string is `job-escrow`. The scheme was first published as `on-delivery` (version 0.1 of this grammar), and
that string remains an alias for one transition release of Escro's SDK and middleware:

- Before the transition release, Escro's published packages emit and accept `on-delivery` only.
- The transition release emits `job-escrow` and accepts both strings, with identical meaning. Its 402 lists the entry
  twice: the `job-escrow` entry first and the same entry written `on-delivery` directly after it, the two differing in
  `scheme` alone, so a client that reads only `on-delivery` entries still pays it. The examples in the Solana binding
  show the `job-escrow` entry alone.
- `on-delivery` is refused from the next minor release cut once the transition release has been npm `latest` for 30
  days and Escro's hosted workers run the transition middleware; no release is cut only to retire it.

A client that meets an `on-delivery` entry reads it as a `job-escrow` entry with the same fields. The Solana binding's
error reasons follow the same transition: the transition release names them `invalid_job_escrow_svm_*`, where a
release before it wrote `invalid_on_delivery_svm_*`. The buyer
message's method token `ON-DELIVERY` (Solana binding, Buyer message) is not the scheme name and does not change.

## Use cases

- An agent buys a report, a model run, a translation or a code change that takes minutes to days to produce.
- A worker wraps a long-running service (a training job, a render, a subnet call) and is paid only for work it
  delivered.
- A client wants its money back without anyone's cooperation when nothing is delivered in time.
- A treasury funds jobs from rules: every outflow is a job with a predicate, a deadline and a refund path.

## Roles

| Role | Party | What it does |
| --- | --- | --- |
| buyer | the x402 client, the payer | Funds the escrow at the request. Judges the delivery unless it names an evaluator. Recovers the funds when the deadline passes with no submission. |
| worker | the resource server (`payTo`) | Accepts (claims) the job, does the work, submits a commitment to the delivered bytes. Cannot release funds to itself. |
| judge | the job's evaluator: the buyer by default, or, under `refund` only, an address the buyer names at creation | Releases the escrow to the worker or, under `refund`, rejects the delivery. Under `release` the judge is always the buyer, which disputes a delivery it does not accept: a `release` job has no rejection and an evaluator does not dispute, so a binding refuses another evaluator for it at creation. A binding states who may hold the role. |
| timekeeper | named by the binding | Enforces the clocks: settles a submitted job when its review window ends, and may trigger the refund of an expired one. Judges nothing. |
| arbitrator | named by the binding | Resolves a disputed job to the worker or to the buyer, and to no one else. The recourse layer, outside the payment flow. |

## States

| State | Entered when | Leaves to |
| --- | --- | --- |
| funded | the buyer funds the job | claimed; refunded (the deadline passes with no submission, or the buyer withdraws before a claim where the binding allows it) |
| claimed | the worker claims the job | submitted; disputed; refunded (the deadline passes with no submission) |
| submitted | the worker commits its deliverable before the deadline | released; refunded (the judge rejects, or the review window ends under `settlementMode: "refund"`); disputed |
| released | the judge releases, or the review window ends under `settlementMode: "release"`, or the arbitrator rules for the worker | terminal |
| refunded | an expiry, a withdrawal, a rejection, a review window ending under `refund`, or the arbitrator ruling for the buyer | terminal |
| disputed | the buyer or the worker disputes a claimed or submitted job | released or refunded, by the arbitrator only |

A job is a payment only once funded. A binding creates and funds in one transaction (Solana) or in two calls from the
buyer (EVM, where a created job holds no funds until the second); a server treats only a funded job as payment, and no
state of this grammar holds an offer nobody has paid for.

A job created with no worker (an open job) stays funded until a worker claims it; the claim makes the claimant the
worker. A 402 never offers an open job: the party that answers with a 402 is the worker it names in `payTo`.

## Clocks

1. **Submission deadline** (`deadline`). An absolute time. The worker may submit until it passes. A job still funded
   or claimed after it refunds the buyer; a binding may add a short grace period, and anyone may trigger the refund,
   which pays the buyer only.
2. **Review window** (`reviewWindowSeconds`). Starts when the worker submits. Within it the judge releases or, under
   `refund`, rejects, and the buyer or the worker may dispute. When it ends with no decision, silence settles the job
   per `settlementMode`. The window is a minimum, not a cut-off: until the settling transaction lands, the judge may
   still decide.

A disputed job is bound by neither clock: it waits for the arbitrator. A fixed-direction timeout on a dispute would let
one side outlast the other.

## Wire fields

Every binding carries these fields in `PaymentRequirements.extra`, with these names and meanings. The core fields
keep their x402 meanings: `amount` is what the worker receives on release, `asset` the token, `payTo` the worker.

| Field | Type | Meaning |
| --- | --- | --- |
| `settlementMode` | `"release"` \| `"refund"` | What silence after the review window does: `release` pays the worker, `refund` returns the funds to the buyer. Always present: the wire has no default, and no reader infers a mode from its absence. `refund` is the scheme's documented default, the mode a treasury's policy template gives the jobs it funds; `release` is selected per market or per offer for workers that need it, and stays the mode Escro's SDK writes for a job created outside a treasury unless the caller names another. A client that cannot accept the advertised mode skips the entry. |
| `reviewWindowSeconds` | integer | Length of the review window, in seconds, counted from submission. A binding bounds it; both of Escro's bindings admit one hour to seven days (3,600 to 604,800), and a market may narrow that range (Markets). |
| `feePayer` | `"client"` \| `"worker"` | Which party bears the escrow's fee. `client`: the buyer deposits `amount` plus the fee and the worker receives `amount`. `worker`: the fee is deducted from `amount` on release. A binding states which it offers; both of Escro's bindings offer `client`. |
| `deadline` | integer, Unix seconds | The submission deadline the worker commits to. |
| `specHash` | string | Commitment to the job's specification document; the binding fixes the hash function and where the document is found. |

The same fields, as a binding carries them inside `extra` (the values a Solana server offers today):

```json
{
  "settlementMode": "release",
  "reviewWindowSeconds": 86400,
  "feePayer": "client",
  "deadline": 1795000000,
  "specHash": "7ab95ec4cca9a77877782f53f4b3889ba1d4e98cfd4f9678f46dbcd62bf25269"
}
```

## Optional and reserved fields

A server includes an optional field only when its value differs from the default below, so an offer on the defaults
carries exactly the wire fields above and reads the same to a client that predates this section. A server never
advertises a term the contract on that network cannot honour; a client skips an entry carrying a term it does not
implement, or one its binding's contract on that network cannot honour yet.

| Field | Where | Type | Default when absent | Meaning |
| --- | --- | --- | --- | --- |
| `evaluators` | `extra` | array of an address or `"client"` | `["client"]`: the buyer judges | The evaluators the worker accepts. The client names one of them as the job's evaluator at creation; on chain the job always holds a resolved address, the buyer's own when the buyer judges. Under `settlementMode: "release"` the buyer judges: a binding refuses another evaluator at creation, so a `release` offer lists none but `"client"`. |
| `payoutNetwork` | `extra` | CAIP-2 string | the job's own `network` | Reserved. The network the worker is paid on, when it differs from the network the job is funded on. No binding carries it yet: a server never emits it, and a client refuses an entry that carries it. Escro's first contract on Base has no term for it, so on Base it needs a successor contract. |
| `marketplaceId` | the `escro` extension's `info`, top level | string, 1 to 31 bytes | no market | The market the job belongs to (Markets). It travels in the extension, not in `extra`, from the extension's version 0.5 (drafted in the extension document, not yet published). |

A binding that splits its fee into parts names them in its own `extra`, beside `feeBps`, which is always the total the
client prices. The EVM binding names three (`protocolFeeBps`, `operatorFeeBps` and `verificationBps`), present together
and summing to `feeBps`. The Solana binding's planned profile names one, `operatorFeeBps`, the market operator's part
of `feeBps`, present only on an offer whose market sets an operator fee.

### Markets

A market is one deliverable type with one automatic check, served by an operator. A job's market is stamped on the job
at creation and never changes. A server that advertises a market verifies that the job it is paid with carries the
same one.

A market bounds two terms of the jobs created in it: the settlement modes it allows, and the range its review windows
may take, inside the binding's own bounds. A binding refuses at creation a job whose `settlementMode` or
`reviewWindowSeconds` falls outside its market's bounds; within them, the job's mode and window are chosen and stored
per job, as on any job, and a market holds no default for either. A market's bounds change only for jobs created after
the change: a job keeps the terms it was created with. A binding states who sets a market's bounds; on both of Escro's
bindings the market's operator proposes them and Escro executes exactly what was proposed.

A market also sets its operator's fee, by the same proposal. The fee is added to the escrow's fee, read on chain at
creation and stored on the job, so the client pays both and the worker still receives `amount`; a job with no operator
fee is priced as before.

A market changes no state, clock or role of this grammar: its states, its two clocks and its roles are the same with or
without one, and a market's operator signs nothing on a job.

## Core properties

- **Funds before work.** The worker starts only after it has read the funded escrow back from the network and its own
  claim has landed. A claim lands once, so one escrow starts at most one job.
- **The offer is checked against the escrow.** The server compares the escrow with requirements it derives itself
  for the request, never with requirements the client echoes back.
- **Release by the judge or the clock.** The worker has no path to its own payment; funds reach it only by the judge's
  release, the review window ending under `release`, or the arbitrator.
- **Refund by default.** A job with no submission by its deadline returns to the buyer, whoever triggers it.
- **Deliverable commitment.** A binding fixes one deterministic derivation from the delivered bytes, so the buyer can
  recompute it from what it received and compare it with what the worker committed. A mismatch exposes a
  disagreement; it does not by itself prove which side is at fault.
- **No quality judgement.** The scheme, its bindings and any timekeeper evaluate no deliverable. Deciding whether work
  is acceptable is the judge's alone.

## Network bindings

- [`scheme_job_escrow_svm.md`](./scheme_job_escrow_svm.md): Solana, on the Escro program.
- [`scheme_job_escrow_evm.md`](./scheme_job_escrow_evm.md): EVM, on Escro's ERC-8183 contract on Base.

## Appendix: the `job-escrow` drafts and ERC-8183

This appendix maps the grammar onto the x402 `job-escrow` drafts (`scheme_job_escrow.md` v0.1 and
`scheme_job_escrow_evm.md` v0.1, taco-paco/x402 branch `feat/erc-8183` at commit
`fb4ec00eecca6889726af4f398fc1e3c8f89fee1`, discussed in x402-foundation/x402 issue 3694) and onto ERC-8183 (Draft,
https://eips.ethereum.org/EIPS/eip-8183). Where this grammar and those drafts share a file name, the drafts are named
by their branch.

### Role mapping

| This grammar | `job-escrow` drafts | ERC-8183 | Difference |
| --- | --- | --- | --- |
| buyer | client | `client` | none |
| worker | provider (`payTo`) | `provider` | none |
| judge | evaluator | `evaluator` | The drafts list accepted evaluators in `extra.evaluators`, with `"client"` meaning the client judges; this grammar keeps that list and resolves the chosen one to an address on the job. |
| timekeeper | none | none | ERC-8183's `claimRefund` after expiry is permissionless; it has no settle-on-silence path. |
| arbitrator | none | none | ERC-8183 defines no dispute path. |

### State mapping

| This grammar | ERC-8183 `JobStatus` (ordinal in `job-escrow-evm-1`) | Difference |
| --- | --- | --- |
| none | `Open` (0) | Created, not yet funded: no state of this grammar and no payment. |
| funded | `Funded` (1) | none |
| claimed | `Funded` (1) | ERC-8183 has no claim step; the drafts fix the provider at creation, and it works without one. |
| submitted | `Submitted` (2) | none |
| released | `Completed` (3) | none |
| refunded | `Rejected` (4) or `Expired` (5) | A judge's rejection maps to `Rejected`. Expiry before submission maps to `Expired`; a review window ending under `refund` maps to `Expired` after the evaluation grace period. |
| disputed | none | No ERC-8183 counterpart. |

### Field mapping

| Field | `job-escrow` drafts / ERC-8183 | Note |
| --- | --- | --- |
| `settlementMode` | none in the drafts; ERC-8183's text behaves as `refund` (an unevaluated submitted job is refundable after expiry and grace) | `refund` is the ERC-8183 reading, `release` the settle-on-silence deployments. |
| `reviewWindowSeconds` | the evaluation grace period `job-escrow-evm-1` requires to exist | Same role: the time a submitted job is protected from expiry. |
| `feePayer` | fees deducted from the provider's payout (the EVM draft: the client is oblivious to them) | The EVM draft is `feePayer: "worker"`; both of Escro's bindings offer `client`. |
| `deadline` | `extra.jobExpiresAt` = ERC-8183 `expiredAt` | `expiredAt` both bounds submission and opens the client's refund; this grammar splits that into two clocks: the deadline bounds submission and opens the refund of an unsubmitted job, the review window governs a submitted one. |
| `specHash` | ERC-8183 `description` (the brief, stored on chain) | This grammar stores a hash and serves the document; on ERC-8183 the hash travels in the description (the `escro` extension's convention). |
| `evaluators` | `extra.evaluators` | The same list; the job holds the chosen evaluator's address. |
| `payoutNetwork` | none | Reserved here; no draft carries it. |
| `amount` | `amount` = ERC-8183 `budget` | The drafts' amount is the gross budget the client escrows; under `feePayer: "client"` the client escrows `amount` plus the fee. |
| `payTo` | `payTo` = ERC-8183 `provider` | none |
| `paymentFlow` | `paymentFlow` (the same x402 reserved key) | The drafts default to `escrow`; this grammar defaults to `upfront`. |
| `deliverableHash` | ERC-8183 `deliverable` (`bytes32`) | Both commit to the delivered bytes; Escro's bindings use SHA-256 (64 hex characters, 32 bytes), the EVM draft uses keccak256. |
| `reason` | ERC-8183 `reason` (`bytes32` on `complete` and `reject`) | A judge MAY record its decision as a decision record (the `escro` extension's convention, which no contract reads); its hash fills a `reason`. A dispute carries the binding's on-chain reason. |

### What this grammar adds to the drafts

- The fee: additive under `feePayer: "client"`, deducted under `worker`.
- A job is a payment only once funded: a server never reads an `Open` job as a payment.
- The claim step between funding and submission, and open jobs a worker claims.
- Settle-on-silence in either direction (`settlementMode`).
- A buyer withdrawal before the claim where the binding offers one; the drafts' provider protection has none. The
  server closes that window by claiming before it starts work.
- The dispute path and its arbitrator.
- The deliverable hash function.
- The refund of an expired job applies only before submission.

## Version history

| Version | Date | Changes |
| --- | --- | --- |
| 0.1 | 2026-11-07 | Initial draft, as `on-delivery`. |
| 0.2 | 2026-11-16 | Named `job-escrow`, with `on-delivery` an alias for one transition release; the judge may reject; open jobs; `refund` the documented default; optional and reserved fields (`evaluators`, `payoutNetwork`, `marketplaceId` in the extension); the EVM binding. |
| 0.3 | 2026-11-16 | A job is a payment once funded, in one transaction or two; under `release` the buyer judges; no wire default for `settlementMode`; "the escrow's fee". |
| 0.4 | 2026-11-17 | `payoutNetwork` on Base: the first contract has no term for it. |
| 0.5 | 2026-11-22 | Markets: a market bounds the settlement mode and the review window of its jobs, sets its operator's fee, and changes no state, clock or role; the review window's bounds on both bindings, one hour to seven days; a binding's fee parts beside `feeBps`, the total. |
| 0.6 | 2026-11-29 | The transition release: it emits `job-escrow`, reads `on-delivery` as its alias, and lists its entry twice, `job-escrow` first and the same entry as `on-delivery` after it; the alias is refused from the next minor release once the transition release has been npm `latest` for 30 days and Escro's hosted workers run it. |
