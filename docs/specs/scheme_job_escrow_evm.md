# Scheme: `job-escrow` `evm`

Version 0.4, 2026-11-22, draft. The EVM binding of [`job-escrow`](./scheme_job_escrow.md), with Escro's contract on
Base as its reference implementation. The contract is specified, not deployed: this document publishes no contract
address, and every value a deployment fixes is marked so. It describes the full set of terms from the contract's first
deployment; it shows no example payloads until a published client and server implement them.

Core types (`PaymentRequired`, `PaymentRequirements`, `PaymentPayload`, `SettlementResponse`, `/supported`) and the
HTTP headers are those of x402 V2, as in the [Solana binding](./scheme_job_escrow_svm.md).

## Status of the sources

ERC-8183 (Draft, https://eips.ethereum.org/EIPS/eip-8183) is the job standard the contract conforms to. This document
relies only on what the grammar's appendix ([`scheme_job_escrow.md`](./scheme_job_escrow.md)) and the `escro` extension already record of ERC-8183: the parties
`client`, `provider` and `evaluator`; the job fields `budget`, `expiredAt`, `description`, `deliverable` and `reason`;
the functions `fund`, `submit`, `complete`, `reject` and `claimRefund`; and the `JobStatus` values `Open`, `Funded`,
`Submitted`, `Completed`, `Rejected` and `Expired`. Anything else about ERC-8183 below is marked **unverified**: the
contract's requirements fix it against the EIP text before any code is written.

## Summary

The client creates a job on Escro's contract and funds it, from its own wallet or its Safe, naming the server's address
as the provider, and presents the funded job as its payment. The server reads the job back, claims it, does the work
once its claim has landed, and submits the deliverable's SHA-256 as the job's `deliverable`. The job's evaluator (the
client's own address when the client judges, and always under `release`) completes it, which pays the provider, or,
under `refund`, rejects it, which refunds the client. A job not submitted by its expiry is refundable to the client by
anyone. When the review window ends with no decision, the job settles in the direction its `settlementMode` names. A disputed job waits for the arbitrator.

The terms are those of the grammar except the reserved `payoutNetwork`, all available from the first deployment:
either settlement mode, a per-job review window, an evaluator, open jobs, a market and a fee split into three parts.
The provider receives `amount` on release, as on Solana.

## Roles on chain

| Scheme role | On chain | Set by | Signs |
| --- | --- | --- | --- |
| buyer | the job's `client` | the creating transaction's sender | the create and the fund, a dispute; a cancel before the claim |
| worker | the job's `provider`, equal to `payTo` | the client, at creation; on an open job, the first claim | the claim, `submit`, a dispute |
| judge | the job's `evaluator` | the client, at creation: its own address, or, under `refund` only, one the worker accepts in `extra.evaluators`; never the zero address | `complete` (release), `reject` (refund; under `refund` only) |
| timekeeper | settle-on-silence, after the review window | not a role ERC-8183 defines (unverified) | the settle-on-silence function; who may send it is fixed with the contract requirements |
| anyone | any sender | none | `claimRefund` after expiry and its grace, before submission, and on a submitted `refund` job after the review window and its grace: it pays the client only |
| arbitrator | an address the contract's owner sets (the mechanism is fixed with the contract requirements); it rules every job whose reserved `arbitrator` term is zero, which at launch is every job | the contract's owner | the resolution of a disputed job, to the provider or the client only (`arbitrationRelease`, `arbitrationRefund`, proposed); a human decides off chain |
| operator | the `operator` of the job's market entry in the Market registry | the contract's owner, when it creates the market or replaces its operator | its own market's proposed terms (`proposeMarketTerms`, proposed), a new proposal replacing its pending one; nothing on a job, where it is paid its fee part |

The contract's owner is a two-signer Safe acting through a 48-hour timelock on upgrades and configuration. The
contract's code is frozen once, and beyond the per-job `arbitrator` it reserves no term for later: a feature it does
not carry (a payout on another network, a third-party evaluator's fee) ships in a successor contract with its own
audit, and this contract is served for as long as it holds funds.

## Job terms

A job carries these terms, each written once at creation and never changed; `maxFeeBps` is checked at creation and not
stored. A client sets none of the fee parts: the contract reads them, and the client sets only its ceiling on their
total.

| Term | ABI type | Wire field | Meaning |
| --- | --- | --- | --- |
| `budget` | `uint256` | `amount` | What the provider receives on release, in the token's smallest unit. |
| `provider` | `address` | `payTo` | The worker. Zero on an open job until claimed (unverified against the EIP: the drafts fix the provider at creation). |
| `evaluator` | `address` | one of `extra.evaluators` | The judge; the client's address when the client judges, and always under `release`. Never zero, never the provider. |
| `expiredAt` | `uint256`, Unix seconds | `extra.deadline` | The submission deadline. |
| `settlementMode` | `enum SettlementMode` (`uint8`): `Release` = 0, `Refund` = 1 | `extra.settlementMode` | What silence after the review window does; on a job with a market, a mode the market allows. |
| `reviewWindowSeconds` | `uint32`, within the contract's bounds (one hour to seven days) and, on a job with a market, within the market's range | `extra.reviewWindowSeconds` | The review window, from submission. |
| `marketplaceId` | `bytes32` | the `escro` extension's `marketplaceId` | The market: its ASCII bytes right-padded with zeros; zero means no market. |
| `protocolFeeBps` | `uint16` | `extra.protocolFeeBps` | The protocol's part of the fee, read from the contract at creation. |
| `operatorFeeBps` | `uint16` | `extra.operatorFeeBps` | The market operator's part, read from the Market registry at creation. |
| `verificationBps` | `uint16` | `extra.verificationBps` | The verification part, read from the contract at creation. |
| `maxFeeBps` | `uint16` | none: the client's own bound, at least `extra.feeBps` | The client's ceiling on the total fee, checked at creation only: the contract refuses the job when the fee it reads is above it. A bound, not a fee. |
| `arbitrator` | `address` | none | Reserved: written zero at creation, not an argument; zero means the contract's arbitrator rules the job. |
| `description` | `string` | `extra.specHash` | The `escro` extension's convention: the JCS text of `{"acceptance": ...}` with `specHash` beside it. |
| `deliverable` | `bytes32` | none | At submission: the SHA-256 of the delivered bytes. |

## Fee

The fee is additive and the client's, as on Solana: the client deposits `amount` plus the fee, and the provider
receives `amount`.

- `feeBps` is the sum `protocolFeeBps + operatorFeeBps + verificationBps`, and the fee is floor(`amount` x `feeBps` /
  10000).
- The three parts divide that fee: the protocol part and the verification part go to the protocol's recipient, the
  operator part to the market's operator. The split never changes what the client deposits or what the provider
  receives. The parts are rounded down and the rounding remainder goes to the protocol part.
- The parts are read on chain at creation from the contract's parameters and the Market registry, stored on the job,
  and never supplied by a caller. A later change to a parameter changes no existing job.
- The client bounds the total with `maxFeeBps` at creation, and the contract refuses a job whose fee is above it, so
  a client whose own policy caps the fee holds that cap on chain.
- The contract's code fixes each parameter's bounds: protocol 0 to 250, operator 0 to 400, verification 0 to 100. The
  schedule at launch: protocol 100 (1.0%), verification 50 (0.5%), operator 0 to 400 per market (default 100), so a
  default job pays 250 (2.5%). The owner changes a parameter only through the timelock and only inside its bounds.

The contract has no evaluator fee for a third-party evaluator.

## Market registry

The contract keeps a registry of markets keyed by `marketplaceId` (`bytes32`). A market's entry holds its one
operator's fee part (`operatorFeeBps`), the address that receives it, the market's bounds (the settlement modes it
allows and its review-window range), the hash of the terms record its terms came from, and whether the market is open
for new jobs. The registry holds fee and bounds terms only: the contract checks no admission of providers into a
market. A job created with a market that is not open, with a mode the market does not allow, or with a window outside
its range is refused. A job with no market (zero) pays an operator part set by the owner for such jobs (100 at launch)
to the protocol's recipient, so at launch a job with no market costs the same total as a job in a market at the
default. (On Solana an escrow with no market carries no operator fee.)

A market's terms change only when both parties act: its operator proposes them on chain (`proposeMarketTerms`,
proposed), and the owner executes exactly the pending proposal through the timelock (`updateMarket`, proposed) while
now <= its expiry (`pendingExpiresAt`, later than the proposal's own time and at most 30 days after it). There is no
withdrawal: an operator replaces its pending proposal with a new one. The owner alone creates a market
(`createMarket`), closes it to new jobs (`deactivateMarket`) or replaces its operator (`replaceMarketOperator`). A
change reaches only jobs created after it. The five functions and the five events they emit (`MarketCreated`,
`MarketTermsProposed`, `MarketUpdated`, `MarketDeactivated`, `MarketOperatorReplaced`) carry the names of the Solana
program's market instructions and events; the members and the signatures are those of the contract requirements
([`evm-contract-requirements.md`](./evm-contract-requirements.md), sections 7 and 9).

A market id is 1 to 31 lowercase ASCII bytes (`market` or `market/segment`, letters, digits and hyphens), one written
form, so the off-chain string and the `bytes32` round-trip.

## PaymentRequirements

| Field | Value |
| --- | --- |
| `scheme` | `"job-escrow"` |
| `network` | the chain's CAIP-2 id (Appendix) |
| `amount` | the job's `budget`, a decimal string, in the smallest unit of `asset` |
| `asset` | the chain's USDC contract, which the client compares with the token it trusts for `network` |
| `payTo` | the provider's address |
| `maxTimeoutSeconds` | the time the client has to create and fund the job and present the payload after the 402 |
| `extra` | the fields below |

### `extra` fields

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `program` | yes | `0x` and 40 lowercase hex characters | The contract address, named as the `escro` extension's `job.program` names it. The client compares it with the contract it trusts for `network`. |
| `specHash` | yes | 64 lowercase hex characters | The SHA-256 of the job specification, as on Solana. |
| `specUri` | yes | `https:` or `ipfs:` URI | Where the client fetches the job specification. |
| `deadline` | yes | integer, Unix seconds | The `expiredAt` the job must carry at least. |
| `reviewWindowSeconds` | yes | integer, within the contract's bounds | The review window the job must carry. |
| `feeBps` | yes | integer, 0 to 10000 | The total fee, read from the contract and the registry when the 402 was built. |
| `protocolFeeBps`, `operatorFeeBps`, `verificationBps` | yes | integers | The three parts; they sum to `feeBps`. |
| `feePayer` | yes | `"client"` | The fee is added to the deposit; the provider receives `amount`. |
| `settlementMode` | yes | `"release"` \| `"refund"` | What silence after the review window does. |
| `paymentFlow` | yes | `"upfront"` \| `"escrow"` | As on Solana. |
| `evaluators` | no | array of an address or `"client"` | The evaluators the provider accepts; absent means the client judges. Under `release` the client judges: an offer lists no other. |

This binding carries no `payoutNetwork`: the contract has no term for it, so a server never emits it and a client
refuses an entry carrying it, as the grammar requires. The market travels in the `escro` extension, not in `extra`.

## Job creation

The client creates the job, then funds it. The create sets `provider` = `payTo`, `budget` = `amount`, `expiredAt` at
least `deadline`, the settlement mode, the review window, the evaluator and the market as advertised, the client's
`maxFeeBps`, and the description carrying `specHash`; the fund moves `amount` plus the fee from the client to the
contract. The contract accepts no permit or authorisation signature, so an externally owned account sends the two
calls as two transactions; a client that is a Safe may batch them in one Safe transaction.

A job is a payment only once funded. The client presents a funded job; a server reads a job that is still `Open` as
no payment. A created job its client never funds holds no funds and starts no work.

## Payment payload

Planned: the payload names the job (its `jobId`, the client's address and the creating transaction) and proves the
presenter is the client: a signature by the client over the same buyer message the Solana binding defines, with the job's id in
the escrow's place. An externally owned account signs it under EIP-191; a contract account (a Safe) is checked under
ERC-1271. Only the client collects, as on Solana. The payload's field names are fixed with the first published client
and server for this binding.

## Verification

### Client, before funding

1. `network` is a chain the client serves, `extra.program` the contract it trusts there, `asset` the USDC it trusts.
2. `extra.feeBps` equals the sum of the three parts, and each part equals what the contract and the registry return
   for the job's market; the client re-reads them before signing, and sets `maxFeeBps` at least `extra.feeBps` and at
   most its own ceiling.
3. `extra.settlementMode`, `extra.reviewWindowSeconds` and `extra.feePayer` are terms it accepts; it can name an
   evaluator from `extra.evaluators` on a `refund` job, or judges itself.
4. No `extra.payoutNetwork`; a `marketplaceId` in the extension is a market open in the registry whose bounds admit
   `extra.settlementMode` and `extra.reviewWindowSeconds`.
5. The document at `extra.specUri` hashes to `extra.specHash`; its own spending policy admits `amount` plus the fee.

### Server, per paid request

The server checks the payload against requirements it derives itself, never against `accepted`, reading the job from
the contract at a confirmed block:

1. The client's signature verifies over the buyer message for the URL it serves, within the same time window and
   replay record as on Solana.
2. The job exists on `extra.program`, its client is the payload's and its status is `Funded`, unclaimed: the server
   sends the claim and starts the work only when that claim lands, as on Solana. A claim lands once, so two
   presentations of one job start the work once. A job this server has already claimed, or submitted, is a retry: the
   server answers with the existing job and starts nothing. Any other state, or an absent job, is not a payment.
3. `provider` equals `payTo`; `budget` equals `amount`; `expiredAt` is at least `deadline`; the description carries
   `specHash`.
4. The settlement mode, the review window and the market equal what it advertised; the evaluator is one it accepts (the
   client under `release`).

The server does not compare the fee parts: they are the client's cost, and the provider receives `amount` whatever
they are.

## Settlement

Function names marked proposed are Escro extensions, which the contract requirements propose; ERC-8183 defines none
of them.

| Step | Function | Who | Effect |
| --- | --- | --- | --- |
| claim | `claim` (proposed) | provider; on an open job, any address other than the client and the evaluator | the job is claimed, while now <= `expiredAt`; the client's cancel window closes |
| cancel | `cancel` (proposed) | client | before the claim: `amount` plus the fee to the client |
| submit | `submit` | provider | `Submitted`, from claimed, at or before `expiredAt`; stores `deliverable`; starts the review window |
| release | `complete` | evaluator | `Completed`: `amount` to the provider, the three fee parts to their recipients; `reason` the decision record's hash |
| reject | `reject` | evaluator | under `refund` only: `Rejected`, `amount` plus the fee to the client; `reason` the decision record's hash |
| expiry refund | `claimRefund` | anyone | `Expired`, before submission, after `expiredAt` plus 900 s of grace: `amount` plus the fee to the client |
| silence, `release` | `timeoutRelease` (proposed) | anyone (who may send it is fixed with the contract requirements) | at or after `submittedAt` plus the review window: as `complete` |
| silence, `refund` | `claimRefund` on a submitted job | anyone | after `submittedAt` plus the review window plus 900 s of grace: `Expired`, `amount` plus the fee to the client |
| dispute | `raiseDispute` (proposed) | client or provider | from claimed or submitted: the job waits for the arbitrator; no clock settles it |
| arbitration | `arbitrationRelease`, `arbitrationRefund` (proposed) | arbitrator | to the provider or to the client, only |

The evaluator rejects only under `refund`, on both bindings. Under `release` the evaluator is the client, which
disputes a delivery it does not accept.

The contract emits ERC-8183's events for the transitions ERC-8183 defines (their names are unverified here) and its
own for the rest. Readers do not compare event names across chains: Escro's job record maps every terminal step of
both bindings to one set of outcome codes:

| Outcome | Solana | This binding |
| --- | --- | --- |
| `EXPLICIT_RELEASE` | `release_payment`, or `evaluator_release` (planned) | `complete` |
| `TIMEOUT_RELEASE` | `timeout_release` | settle-on-silence under `release` |
| `ARBITRATION_RELEASE` | `arbitration_release` | arbitration to the provider |
| `DEADLINE_REFUND` | `refund_buyer` | `claimRefund` before submission |
| `ARBITRATION_REFUND` | `arbitration_refund` | arbitration to the client |
| `CANCELLED` | `cancel_escrow` | `cancel` before the claim |
| `TIMEOUT_REFUND` | `timeout_refund` (planned) | settlement after the review window under `refund` |
| `REJECTED` | `reject_deliverable` (planned) | `reject` |

## Differences from the `job-escrow` EVM draft

The draft is `scheme_job_escrow_evm.md` v0.1 on taco-paco/x402 branch `feat/erc-8183` (commit
`fb4ec00eecca6889726af4f398fc1e3c8f89fee1`, x402-foundation/x402 issue 3694).

| Point | The draft | This binding |
| --- | --- | --- |
| Fee | deducted from the provider's payout; the client is oblivious to it | additive: the client deposits `amount` plus the fee (`feePayer: "client"`), in three parts read on chain |
| Creation | `Open`, then a budget, then `fund` | the create, then `fund`, each from the client; a job is a payment only once funded |
| Claim | none | the provider claims a funded job and starts work only once its claim lands |
| Deliverable | keccak256 | SHA-256 of the delivered bytes, as on Solana, so one decision record serves both chains |
| Provider | fixed at creation | fixed at creation on any job a 402 pays for; an open job, outside x402, is claimed later (unverified against the EIP) |
| Settle-on-silence | none | either direction, per `settlementMode` |
| Dispute | none | a dispute path to an arbitrator, who pays only the provider or the client |
| Deadline | `extra.jobExpiresAt` | `extra.deadline`, the same value as `expiredAt` |
| Market and fee parts | none | `marketplaceId` on the job and the Market registry, whose entry bounds the job's mode and window |
| Payout network | none | none on this contract; a successor contract's |

## Appendix

### CAIP-2 network identifiers

| Chain | `network` |
| --- | --- |
| Base | `eip155:8453` |
| Base Sepolia | `eip155:84532` |

### Open questions

1. The extension function names and the event names, against the ERC-8183 text.
2. Whether ERC-8183 allows a provider set after creation (open jobs), or open jobs need an extension of it.
3. Closed: the rounding remainder goes to the protocol part.
4. The payload's field names and the replay record on EVM.
5. Closed: the evaluator rejects only under `refund`, and under `release` the evaluator is the client, on both
   bindings.

## Version history

| Version | Date | Changes |
| --- | --- | --- |
| 0.1 | 2026-11-16 | Initial draft. |
| 0.2 | 2026-11-16 | Agreement with the contract requirements: the claim step; create then fund; the `maxFeeBps` ceiling; the evaluator under `release`; the settle-on-silence clocks; the remainder and the protocol's recipient; questions 3 and 5 closed. |
| 0.3 | 2026-11-17 | The contract's rulings: no `payoutNetwork` term and no evaluator fee (a later feature ships in a successor contract); one operator per market and no admission check; the fee bounds fixed in the code; the operator part of a job with no market. |
| 0.4 | 2026-11-22 | The contract requirements' 0.5: a market's entry bounds its jobs' mode and window, its operator proposes its terms and the owner executes exactly the proposal, with no withdrawal; the registry's functions and events named as the Solana program's; the operator's row; the reserved per-job `arbitrator`; the review window's bounds one hour to seven days; a job with no market costs the same total as a job in a market at the default; `evaluator_release` named in the outcome table. |
