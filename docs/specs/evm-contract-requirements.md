# Base contract requirements

Version 0.6, 2026-12-07, draft. What Escro's `job-escrow` contract on Base must do before a line of it is written: its
roles, states, events, terms, fee parameters, market bounds, ownership, upgrade path and freeze, the audit scope and the
shape of the conformance suite it shares with the Solana program. The contract is built red-first against this document
and against the Solana program's security findings (section 12).

The contract is the second reference implementation of the `job-escrow` scheme, beside the Escro program on Solana.
The scheme text and its EVM binding (`scheme_job_escrow.md`, `scheme_job_escrow_evm.md`, in preparation) carry the
wire; this document carries the contract. Where the two disagree, the binding's wire names win and this document is
corrected.

Requirement keywords: MUST, MUST NOT, SHOULD and MAY as in RFC 2119. A line marked **open** is a decision this
document does not make; section 16 lists each with its recommendation. A line marked **unverified** depends on text
(ERC-8183, Safe, OpenZeppelin) this repository holds no copy of; it is confirmed against that text before the contract
is built, and never inferred.

## 1. Summary

A client creates a job on the contract naming the provider (or no provider, for an open job), the evaluator, the
settlement mode, the review window, the deadline and optionally a market, whose bounds the mode and the window must fall
inside; it funds the job with USDC, the job's `amount` plus the fee. The provider claims the job, does the work and
submits a commitment to the delivered bytes. The evaluator completes the job, which pays the provider `amount` and the
fee parts to their recipients, or (under `settlementMode` `Refund`) rejects it, which refunds the client in full. When
the evaluator stays silent past the review window the job settles by itself: to the provider under `Release`, to the
client under `Refund`. A job with no submission by its deadline refunds the client, and anyone may trigger that refund.
The client or the provider may dispute a claimed or submitted job; a disputed job resolves only by the arbitrator's
ruling, to the provider or to the client and to no one else.

The contract conforms to ERC-8183 (Draft, https://eips.ethereum.org/EIPS/eip-8183) where ERC-8183 speaks, and adds
the claim step, the cancel, the dispute path, the settlement mode, the review window, the market and the fee split as
Escro extensions where it does not (section 4).

## 2. Fixed points

These hold on both chains and are not reopened by this document.

- **Escro never judges quality.** The contract evaluates no deliverable. The evaluator's decision is a signature; the
  contract enforces transitions and clocks only.
- **USDC only.** One USDC token address per chain, set at initialisation, immutable: no setter, no second token, no
  price feed. Amounts are in USDC base units (6 decimals).
- **Minimum job.** `amount` of at least 5,000,000 (5 USDC), checked at creation, at every `setBudget` and again at
  `fund`, the same constant as the Solana program's minimum. No path funds a job below it.
- **The fee is additive and paid by the client.** The client deposits `amount` plus the fee; on release the provider
  receives the full `amount`; on any refund the client receives `amount` plus the whole fee back. The worker receives
  the full job amount on both chains (`feePayer: "client"`). ERC-8183 drafts that deduct fees from the provider's payout
  are a mapping note, not what this contract does.
- **The fee is never caller-supplied.** Every fee part is read from on-chain configuration at creation, stored on the
  job, and used by every settlement path; a later configuration change never touches an existing job.
- **Chain-local custody.** The contract holds the funds of jobs on Base only. No bridge, no cross-chain message and no
  custodial treasury sits in the custody path. A job's payout is on Base: this contract has no term for a payout on
  another network (section 10).
- **No dispute timeout.** A disputed job is bound by no clock; a fixed-direction timeout on a dispute would let one
  side outlast the other. Its absence is deliberate and is not a stuck-funds finding.
- **No relayer.** The client's wallet, or its Safe, pays its own gas. The contract accepts no meta-transaction, permit
  or authorisation signature at launch; every function acts for `msg.sender`.

## 3. Roles

| Contract role | Holder | Solana counterpart |
| --- | --- | --- |
| client | the job's creator and funder (`client`) | `escrow.buyer` |
| provider | the job's worker (`provider`); fixed at creation, or zero until an open job is claimed | `escrow.assigned_worker` |
| evaluator | the job's judge (`evaluator`): the client's own address when the client judges, or, on a `Refund` job only, a third party the client names, such as Escro's evaluator on the client's opt-in | `escrow.evaluator` on Solana profile `job-escrow-svm-2`; the buyer on profile `job-escrow-svm-1` |
| operator | the market's one operator, from the Market registry (section 9); proposes its own market's terms on chain, is paid its fee part, signs nothing on a job | `Market.operator` on Solana profile `job-escrow-svm-2`, proposing with `propose_market_terms` |
| arbitrator | one address set by the owner (`arbitrator`); a human decides off chain and this key executes each ruling. It rules every job whose reserved `arbitrator` term is zero, which at launch is every job (section 6) | `AdminConfig.admin_authority`, for every escrow whose reserved `arbitrator` field is zero |
| Escro's evaluator | one address set by the owner (`escroEvaluator`): the key Escro judges with when a client names Escro as its job's evaluator; it holds no power beyond being named on a job **(open, Q15)** | no configured key: on Solana profile `job-escrow-svm-2` it is whichever key a buyer names as its `Refund` job's evaluator |
| owner | a TimelockController with a 48-hour minimum delay whose proposer and executor is a 2-of-2 Safe (section 10) | the program upgrade authority (the cold 2-of-2 Squads vault) |
| anyone | any address | any signer of `refund_buyer` and, on profile `job-escrow-svm-2`, of `timeout_refund` |

The Solana `oracle_authority` (the timekeeper) has no counterpart key on Base: the settle-on-silence paths are
permissionless (section 5) **(open, Q1)**.

### What each role may do, and never

| Role | May call exactly | Never |
| --- | --- | --- |
| client | `createJob`, `fund`, `createAndFundJob` (section 6), `cancel` (funded and unclaimed only), `raiseDispute` (claimed or submitted), `complete` and `reject` only when it is the job's evaluator | any payout to an address other than the job's provider or itself; claim; submit; arbitration; configuration |
| provider | `claim` (its own assigned job, or an open job), `submit` (claimed, at or before the deadline), `raiseDispute` (claimed or submitted) | `complete`, `reject` or any path that pays itself; being the job's evaluator or client |
| evaluator | `complete` (submitted), `reject` (submitted, `Refund` mode only) | claim, submit, cancel, dispute, arbitration, configuration; being the job's provider or the arbitrator; being anyone but the client on a `Release` job |
| arbitrator | `arbitrationRelease`, `arbitrationRefund`, on a disputed job only, paying only that job's provider or client | configuration, rotation of itself, any non-disputed job, being the job's evaluator |
| Escro's evaluator | what any evaluator may, on a job that names it | anything a job does not name it for; being the arbitrator |
| owner (timelock) | the upgrade, and the freeze that ends it, through the proxy's ProxyAdmin (section 10); the fee parameter setters within their bounds, the fee recipient setters, `createMarket`, `deactivateMarket`, `replaceMarketOperator`, `updateMarket` (executing exactly the market operator's pending proposal, section 9), `setArbitrator`, `setEscroEvaluator`, the dispute bond setter | moving a job's funds, settling a job, changing a stored job term, changing the USDC address, shortening its own delay outside the timelock, writing market terms its operator has not proposed |
| operator | `proposeMarketTerms` on its own market's registry entry, a new proposal replacing its pending one (section 9); nothing on a job (its fee is paid to it) | any job function; any other registry write; executing its own proposal |
| anyone | `claimRefund` (pre-submission, after deadline plus grace; and in `Refund` mode after the review window plus grace), `timeoutRelease` (`Release` mode, after the review window) | any payout to an address other than the job's client (refunds) or provider (`timeoutRelease`) |

Two changes against Solana's actor table are deliberate and are ruled for both chains together (Q2, ruled):

- An evaluator other than the client completes a job, where Solana's table says "release by anyone else: never". The
  provider can still never release to itself: the contract refuses an evaluator equal to the provider at creation and
  at claim. The Solana profile `job-escrow-svm-2` makes the same refusals, and its `create_escrow_with_terms` also
  refuses an evaluator equal to its oracle authority or its admin authority; its `create_escrow`, whose buyer is always
  the evaluator, refuses a buyer equal to the oracle authority and makes no comparison with the admin authority.
- An open job is claimed by any wallet other than the client and the evaluator, where Solana's `claim_task` on profile
  `job-escrow-svm-1` requires the assigned worker. Profile `job-escrow-svm-2` admits the same open claim.

One rule on the evaluator holds on both chains: under `Release` the evaluator is the client, and creation refuses any
other. A `Release` job has no `reject`, and an evaluator never disputes, so a third-party evaluator on a `Release` job
would have no action against a delivery it does not accept, and silence would pay the provider. Under `Release` the
client judges and disputes a delivery it does not accept; a third-party evaluator (Escro's among them) judges `Refund`
jobs only, where its rejection refunds the client.

Two refusals are Base's where Solana v1 has none, also ruled for both chains together (Q2, ruled):

- `claim` after the deadline: a claim is admitted while now <= deadline and refused once now > deadline. Solana v1's
  `claim_task` checks no deadline; a late claim there can never submit (its `submit_deliverable` needs now <= deadline)
  and only closes the client's cancel window.
- A provider equal to the client. Solana v1's `create_escrow` does not compare the buyer and the assigned worker, so a
  buyer may pay itself.

Ruled: each is a Solana change, so the conformance suite carries no chain-specific exception for them. Solana profile
`job-escrow-svm-2` makes both on every escrow it creates: `claim_task` refuses a claim once now > deadline, and both of
its creates refuse an assigned worker equal to the buyer. An escrow created under profile `job-escrow-svm-1` keeps the
rules it was created under and is not a conformance scenario (section 14).

On Base, configuration (fees, recipients, the registry, the bond, the arbitrator and Escro's evaluator) is the
owner's through the timelock, not the arbitrator's. Solana profile `job-escrow-svm-2` gives configuration to the same
class of key: `update_platform`, `create_market`, `update_market`, `deactivate_market` and `replace_market_operator` are
the program upgrade authority's (the cold 2-of-2 Squads vault), and the admin authority signs arbitration only (Q14,
ruled). On both chains a market's terms take two parties: the market's operator proposes them on chain and Escro's
configuration authority executes exactly what was proposed (section 9).

## 4. What this document takes from ERC-8183

The repository's records of ERC-8183 are the mapping appendix of the `job-escrow` scheme and the ERC-8183 section of
[the `escro` extension](./escro-extension.md). From them, recorded:

- The roles `client`, `provider`, `evaluator`; the `JobStatus` values `Open`, `Funded`, `Submitted`, `Completed`,
  `Rejected`, `Expired` (ordinals 0 to 5 in the `job-escrow` EVM draft).
- The functions `fund`, `submit`, `complete`, `reject`, `claimRefund`, and `setBudget`; `claimRefund` after expiry is
  permissionless and is not hookable; `reject` is the evaluator's.
- The fields `description` (set at creation), `budget`, `expiredAt`, `deliverable` (`bytes32`, at submission) and
  `reason` (`bytes32`, on `complete` and `reject`).
- ERC-8183 defines no dispute path and no settle-on-silence path; it has no claim step; its text refunds an
  unevaluated submitted job after expiry, which is `settlementMode` `Refund`.
- ERC-8183 has hooks a client may name on a job.

**Unverified**, to be confirmed against the EIP text before the contract is built: the exact function signatures and the
name `createJob`; that `jobId` is a `uint256`; the ERC's event names and fields; whether a job may be created with a
zero `provider` and the provider set later (the `job-escrow` appendix records the provider as fixed at creation);
whether `JobStatus` may be extended, or an ERC function refused under an extension condition (a dispute, a mode) and
remain conformant; whether `reject` is available in `Open` or `Funded`; whether `claimRefund`'s clock on a submitted job
is `expiredAt` plus a grace or may count from submission; whether hooks are optional; whether the EIP names an evaluator
fee; whether an added function that creates and funds a job in one call (section 6) keeps the contract conformant. The
ERC was Draft at the last review this repository records, with its reference code disagreeing with its text in
four places; the text, not the reference code, is the conformance target, at a commit pinned in the audit scope.

## 5. States

The contract stores ERC-8183's `JobStatus` and, beside it, the Escro extension state a job needs and the ERC does not
carry: whether it is claimed, and whether it is disputed. The record, not the contract, is where Solana's vocabulary
and the ERC's meet: the reader of each chain maps that chain's states and events onto one job record
([`job-record.md`](./job-record.md), a draft), and the record's states are the ones Solana's readers already serve.

| Record state | Solana `EscrowState` | Base `JobStatus` | Base extension state | Entered on Base by |
| --- | --- | --- | --- | --- |
| (not served) | CREATED, transient inside `create_escrow` | `Open` | none | `createJob`: terms and fee parts stored, no funds held |
| FUNDED | `Funded` | `Funded` | unclaimed | `fund`: `amount` plus the fee pulled from the client; or `createAndFundJob`, which creates and funds in one call and never leaves the job `Open` |
| IN_PROGRESS | `InProgress` | `Funded` | claimed | `claim` by the provider (or any wallet, on an open job) |
| SUBMITTED | `Submitted` | `Submitted` | none | `submit` at or before the deadline; sets `submittedAt` |
| DISPUTED | `Disputed` | unchanged | disputed | `raiseDispute` by the client or the provider, from claimed or submitted |
| COMPLETED | `Completed` | `Completed` | none | `complete`, `timeoutRelease`, `arbitrationRelease` |
| REFUNDED | `Refunded` | `Rejected` or `Expired` | none | `reject`, `claimRefund`, `arbitrationRefund` |
| CANCELLED (presentation of a refund) | `Refunded`, with `EscrowCancelled` | **open, Q3** | none | `cancel` |

Representing claimed and disputed as extension state beside an unchanged `JobStatus` keeps ERC-8183 readers decoding
the enum they know **(unverified that the ERC permits refusing its functions under an extension condition; open,
Q3)**. Which `JobStatus` a cancel and an arbitration refund leave is open (Q3); the record does not depend on it,
because the settlement event names the cause (section 7).

### Transitions

| From | Call | Caller | Condition | To | `settlementCause` |
| --- | --- | --- | --- | --- | --- |
| none | `createJob` | client | terms valid (section 6) | `Open` | none |
| `Open` | `fund` | the job's client only | the deadline is in the future; `amount` at least 5,000,000 | FUNDED | none |
| none | `createAndFundJob` | client | terms valid (section 6); the deadline is in the future; `amount` at least 5,000,000 | FUNDED | none |
| FUNDED | `claim` | the assigned provider, or on an open job any address other than the client and the evaluator | now <= deadline | IN_PROGRESS | none |
| FUNDED | `cancel` | client | unclaimed | REFUNDED | `CANCELLED` |
| FUNDED, IN_PROGRESS | `claimRefund` | anyone | now > deadline + 900 s | REFUNDED (`Expired`) | `DEADLINE_REFUND` |
| IN_PROGRESS | `submit` | provider | now <= deadline | SUBMITTED | none |
| IN_PROGRESS, SUBMITTED | `raiseDispute` | client or provider | not already disputed | DISPUTED | none |
| SUBMITTED | `complete` | evaluator | either mode | COMPLETED | `EXPLICIT_RELEASE` |
| SUBMITTED | `reject` | evaluator | `Refund` mode only | REFUNDED (`Rejected`) | `REJECTED` |
| SUBMITTED | `timeoutRelease` | anyone | `Release` mode; now >= `submittedAt` + `reviewWindowSeconds` | COMPLETED | `TIMEOUT_RELEASE` |
| SUBMITTED | `claimRefund` | anyone | `Refund` mode; now > `submittedAt` + `reviewWindowSeconds` + 900 s | REFUNDED (`Expired`) | `TIMEOUT_REFUND` |
| DISPUTED | `arbitrationRelease` | arbitrator | none | COMPLETED | `ARBITRATION_RELEASE` |
| DISPUTED | `arbitrationRefund` | arbitrator | none | REFUNDED | `ARBITRATION_REFUND` |

Every other (state, call, caller) combination MUST revert with a named error. In particular:

- `claimRefund` on a submitted job in `Release` mode reverts; in `Refund` mode it reverts before the review window
  plus grace has passed. A submitted job is never refunded on the pre-submission clock.
- `reject` in `Release` mode reverts: there the evaluator is the client (section 6), and a client that does not accept a
  delivery disputes it. The same rule holds on Solana.
- No call on a disputed job other than the two arbitration calls succeeds; `complete`, `reject`, `timeoutRelease` and
  `claimRefund` revert.
- The submission window and the expiry refund never overlap: `submit` needs now <= deadline, the pre-submission
  `claimRefund` needs now > deadline + 900 s, so a submission racing an expiry has 900 seconds of separation.
- The review window is a minimum, not a cut-off: until a settle-on-silence transaction lands, the evaluator may still
  complete (or reject), and the client or provider may still dispute.

The names `claim`, `cancel`, `raiseDispute`, `arbitrationRelease`, `arbitrationRefund` and `timeoutRelease` are Escro
extensions and are proposed here; the ERC's own names (`createJob`, `fund`, `submit`, `complete`, `reject`,
`claimRefund`) are kept wherever the ERC defines the call.

## 6. Job terms

Every term is a plain ABI argument of `createJob` and of `createAndFundJob` (below), not a packed or encoded blob, so
that a Safe's role module can constrain each one (the treasury's Base binding scopes its spend to `createAndFundJob` on
this contract).

| Term | Base type | Rule at `createJob` |
| --- | --- | --- |
| `provider` | `address` | the worker; zero means an open job. MUST NOT equal the client or the evaluator. |
| `evaluator` | `address` | MUST NOT be zero: the client's own address when the client judges. Under `Release` MUST equal the client (section 3). MUST NOT equal the provider or the arbitrator. |
| `settlementMode` | `enum SettlementMode` (`uint8`): `Release` = 0, `Refund` = 1 | required; any other value reverts; on a job with a market, MUST be a mode the entry's `allowedModes` admits |
| `reviewWindowSeconds` | `uint32` | within the global bounds below; zero reverts; on a job with a market, MUST also lie within the entry's `reviewWindowMinSeconds` to `reviewWindowMaxSeconds` |
| `expiredAt` (the deadline) | per the ERC | in the future |
| `budget` (`amount`) | per the ERC | at least 5,000,000 |
| `maxFeeBps` | `uint16` | the client's ceiling on the job's total fee: `createJob` reverts when `protocolFeeBps` + `operatorFeeBps` + `verificationBps`, as read on chain for the job's market (section 8), exceeds it |
| `marketplaceId` | `bytes32` | zero means no market; otherwise MUST name an active Market registry entry whose bounds admit the job's `settlementMode` and `reviewWindowSeconds` |
| `description` | per the ERC | the `escro` extension's ERC-8183 convention: the JCS text of the acceptance object, with the job brief's `specHash` beside it |
| hook | per the ERC | MUST be zero at launch **(unverified that the ERC lets a job carry no hook)** |

The terms, the fee parts (section 8), the operator address read from the registry, the reserved `arbitrator` (below) and
the USDC amounts derived from them are stored on the job at creation and never change. A later change to the job's
market entry, its bounds or its operator touches no existing job. `maxFeeBps` is the one argument checked at creation
and not stored: the stored fee parts are what every settlement path uses. `setBudget`, where the ERC defines it, MAY run
only on an `Open` job, by its client, refuses a new `amount` below 5,000,000, and recomputes the fee parts from the
stored bps. `fund` checks the stored `amount` against the minimum once more, so a job whose amount fell below it by any
path is never funded.

### Settlement mode

`Release` is ordinal 0 so a zero value means today's Solana behaviour (silence pays the provider). The mode is a
required argument: no contract default. Which mode a product defaults to (`Refund` for treasury-funded jobs, `Release`
selectable per market) is configuration in the SDK, the policy schema and the kit, never in the contract. A market
entry bounds the modes its jobs may carry (section 9) and holds no default either.

### The fee ceiling

`maxFeeBps` is a bound the client sets, not a fee: the fee is still read on chain at creation and never supplied by a
caller (section 8). It exists so that a client's own limit on the fee holds on chain: a smart account's role or
delegation conditions see only the arguments of `createJob` or `createAndFundJob`, never the fee the contract reads, so they bound
`maxFeeBps` at most the account's own ceiling, and the contract refuses a job whose fee is above it. A client with no
ceiling passes 10000. The Solana program's `create_escrow_with_terms` carries the same ceiling (`max_fee_bps`), checked
at creation against the sum of the platform's `fee_bps` and the market's `operator_fee_bps` and not stored, so a fee
raised between the 402 and the create refuses the job on both chains; Solana's `create_escrow` keeps its arguments and
takes none.

### Review window bounds

`reviewWindowSeconds` is bounded on chain, with the same bounds on both chains: at least one hour and at most seven
days (Q4, ruled; section 14's table holds both in seconds). The bounds are code constants and freeze with the code.
86,400 (24 hours, the Solana v1 value) is inside the range. A value outside the bounds reverts at creation. A market
entry's window range (section 9) lies inside these bounds and narrows them for the market's jobs; it never widens them.

### The reserved arbitrator

Each job stores an `arbitrator` (`address`) beside its terms. It is not an argument of `createJob`: creation writes
zero, and zero means the contract's `arbitrator` (section 11), so every job at launch is ruled by that one key, as
every Solana escrow is ruled by its admin authority. The field is reserved for a later design of per-market
arbitrators, so that such a design, if it lands before the freeze, changes no stored struct and no event; Solana
profile `job-escrow-svm-2` reserves the same field with the same meaning, writes it zero in both of its creates, and
takes only its admin authority on the two arbitration instructions. No path at launch writes a non-zero value, and the
arbitration calls accept only the contract's `arbitrator` on a job whose field is zero.

### Open jobs

A job created with a zero `provider` is open: the first `claim` by an address other than the client and the evaluator
sets `provider` to the caller, and the claim is final. Everything after the claim is as for an assigned job. Admission
of providers into a market (the operator's policy) is enforced off chain: this contract never checks an allowlist
(Q5, ruled). The provider's claim of an assigned job is required too, so both kinds of job pass through
the same IN_PROGRESS state and the client's cancel window closes at the same point on both chains.

### No zero value changes meaning

No new term's zero value means something Solana v1 did not do: a zero `reviewWindowSeconds` and a zero `evaluator`
revert; a zero `marketplaceId` means no market, as an absent market does on Solana; a
zero `settlementMode` is `Release`; a zero `maxFeeBps` admits only a job whose fee is zero; a zero `arbitrator` is the
contract's arbitrator, as every Solana v1 escrow's arbitrator is the admin authority. In the registry, a zero
`allowedModes` and a zero `operator` are refused when an entry is written.

### The market identifier

`marketplaceId` on Base is the market's identifier in the `escro` extension's one written form (lowercase ASCII letters,
digits and hyphens, in words joined by single hyphens, with at most one `/` between two such parts; 1 to 31 bytes),
right-padded with zero bytes to 32; the wire form is the same string (`marketplaceId`), and the record serves the
string. The 31-byte cap leaves the last byte zero so common EVM tooling round-trips the value as a string **(unverified
against that tooling; confirm before the registry is written)**. The registry validates the encoding when an entry is
added; `createJob` checks only that the entry exists, is active and admits the job's mode and window.

### Create and fund in one call

`createAndFundJob` (proposed name) creates a job and funds it in the same call, so that the job is never `Open`. It
exists for a client whose spend a smart account's role module bounds call by call behind a delay queue: such a client
queues one call that creates and funds, and no job of its own stands `Open` outside the queue, where a later change of
its policy could not reach it. On Solana every create already funds in the instruction that creates (`CREATED` is
transient, section 5).

- It MUST be callable by the client only: the job's client is `msg.sender`, and no argument names another client.
- It MUST take every term `createJob` takes, each as a plain ABI argument of the same type, under the same rule at
  creation (the table above, the market bounds of section 9 and the role separations of section 3).
- In the same call it MUST pull exactly `amount` plus the fee from the client by `transferFrom`, after the client's
  approval, making every check `fund` makes (section 5), so that the job is FUNDED when the call returns and is never
  `Open`. A refusal of any term or check, or a failed transfer, reverts the whole call: no job is created and no USDC
  moves.
- It MUST emit what `createJob` and then `fund` emit for the same terms, in that order (ERC-8183's events and
  `JobTermsSet`, section 7), so a reader records the job as created and funded in one transaction.
- ERC-8183's own `createJob` and `fund` MUST stay as they are: a client MAY still create a job and fund it later.
- Whether the added function keeps the contract conformant to ERC-8183 is read against the EIP text with the rest of
  section 4's unverified items; the call is listed as an Escro extension in the conformance target (section 13).

Acceptance (what the contract's tests show):

- A client's call with valid terms and an approval of at least `amount` plus the fee leaves one job in FUNDED,
  unclaimed, whose client is the caller and whose stored terms equal the arguments; in that transaction the client's
  USDC balance falls by exactly `amount` plus the fee and the contract's rises by the same.
- The job is never `Open`: no call after the transaction reads it `Open`, and `setBudget` on it is refused.
- Each refusal `createJob` makes at creation (every term rule of this section, the market bounds, the role
  separations, a fee above `maxFeeBps`) refuses the call too, and each refusal `fund` makes (an approval or a
  balance short of `amount` plus the fee, a deadline not in the future, an `amount` below 5,000,000) reverts the whole
  call; after each, no job exists for the call and no USDC has moved.
- The events of the call equal, in order and in every field, those of `createJob` followed by `fund` for the same terms.
- The calldata names no client: the job's client and the address debited are `msg.sender`, and an approval another
  address gave the contract is never pulled.
- `createJob` and `fund` keep their behaviour: a job created then funded and a job made by the call with the same terms
  settle identically down every path of section 5.

## 7. Events

The contract MUST emit ERC-8183's own events, unchanged in name and fields, on the calls the ERC defines them for
**(names and fields unverified)**. It MUST also emit the Escro extension events below, which carry what the ERC's
events do not. The Base reader builds the job record from both; it never needs a storage read to learn a settled job's
outcome.

| Extension event (proposed) | Emitted by | Fields | Solana counterpart |
| --- | --- | --- | --- |
| `JobTermsSet` | `createJob`, `createAndFundJob` | `jobId` (indexed), `client`, `provider`, `evaluator`, `settlementMode`, `reviewWindowSeconds`, `marketplaceId` (indexed), `operator`, `protocolFeeBps`, `operatorFeeBps`, `verificationBps`, `arbitrator`, `amount`, `feeAmount` | `EscrowCreated` (whose `marketplace_id` carries the market) plus `EscrowTermsSet`, which carries the settlement mode, the review window, the evaluator, the operator, the operator's fee and the reserved arbitrator |
| `JobClaimed` | `claim` | `jobId` (indexed), `provider` (indexed), `assignedAtCreation` (`bool`: false on an open job) | `TaskClaimed` |
| `JobDisputed` | `raiseDispute` | `jobId` (indexed), `raisedBy`, `reason` (`bytes32`), `bond` | `DisputeRaised` |
| `JobSettled` | every settling call | `jobId` (indexed), `cause` (`enum SettlementCause`, `uint8`), `settlementMode`, `recipient`, `amountPaid`, `protocolFee`, `operatorFee`, `verificationFee`, `marketplaceId` | `PaymentReleased`, `BuyerRefunded`, `EscrowCancelled`; on the release of an escrow with an operator fee, `OperatorFeePaid` directly after `PaymentReleased` |
| `MarketCreated` | `createMarket` | `marketplaceId` (indexed), `operator`, `createdAt` | `MarketCreated` |
| `MarketTermsProposed` | `proposeMarketTerms` | `marketplaceId` (indexed), `operator`, `seq` (the sequence the proposal executes at: the entry's `termsSeq` + 1), `terms` (the five terms of section 9), `pendingHash`, `expiresAt`, `proposedAt` | `MarketTermsProposed` |
| `MarketUpdated` | `updateMarket` | `marketplaceId` (indexed), `seq` (the entry's new `termsSeq`), `terms`, `active`, `updatedAt` | `MarketUpdated` |
| `MarketDeactivated` | `deactivateMarket` | `marketplaceId` (indexed), `deactivatedAt` | `MarketDeactivated` |
| `MarketOperatorReplaced` | `replaceMarketOperator` | `marketplaceId` (indexed), `oldOperator`, `newOperator`, `active`, `replacedAt` | `MarketOperatorReplaced` |

Rules:

- Each settling transaction emits exactly one `JobSettled`. Its `cause` is one of the eight outcome codes, with these
  ordinals fixed in the ABI: `EXPLICIT_RELEASE` 0, `TIMEOUT_RELEASE` 1, `ARBITRATION_RELEASE` 2, `DEADLINE_REFUND` 3,
  `ARBITRATION_REFUND` 4, `CANCELLED` 5, `TIMEOUT_REFUND` 6, `REJECTED` 7. On a refund the fee fields are zero and
  `amountPaid` is `amount` plus the fee.
- The submission is legible from the ERC's own submit event (`deliverable`); no extension event repeats it.
- The event set and every event's fields are fixed before the audit and never change after the freeze. A term added
  later rides on a new event, never on an appended field, so every published decoder keeps reading every job. (On
  Solana the seven shipped events likewise keep name, discriminator and bytes, and what profile `job-escrow-svm-2` adds
  rides on new events: `EscrowTermsSet`, `OperatorFeePaid` and the five market events.)
- The five registry events carry the names and the fields of the Solana program's five market events, in Base's types.
  `marketplaceId` stands where a Solana event names the Market account and its id, and each time field (`createdAt`,
  `proposedAt`, `updatedAt`, `deactivatedAt`, `replacedAt`) is the block's time. There is no sixth: the registry has no
  withdrawal, so no event reports one.
- The Base reader is live on a network before that network's contract accepts funds, so no job's transactions go
  unrecorded.

## 8. Fees

### Parameters

| Parameter | Type | Scope | Launch value | Bounds (Q6, ruled) | Set by |
| --- | --- | --- | --- | --- | --- |
| `protocolFeeBps` | `uint16` | contract | 100 (1.0%) | 0 to 250 | owner |
| `operatorFeeBps` | `uint16` | per market, in the registry | 100 (1.0%) by default | 0 to 400 | the market's operator proposes, the owner executes exactly the proposal (section 9; Q7, ruled) |
| `noMarketOperatorFeeBps` (proposed name) | `uint16` | contract: the operator part of a job with no market | 100 (1.0%) | 0 to 400 | owner |
| `verificationBps` | `uint16` | contract | 50 (0.5%) | 0 to 100 | owner |

The bounds are code constants, enforced by every setter and by `proposeMarketTerms`, and freeze with the code. A launch
value is not a fixed rate: the owner changes it only through the timelock and only inside its bounds, and a lower bound
of 0 makes no part a floor. The market vote covers the operator's part only: `protocolFeeBps`, `noMarketOperatorFeeBps`
and `verificationBps` are Escro's fee, the owner's alone. The total at the default is 250 bps, the declared standard
rate; at the bounds' maxima it is 750 bps. Each setter emits an event naming the old and new value.

A job with no market carries an `operatorFeeBps` equal to `noMarketOperatorFeeBps` at its creation, and that part is
paid to the protocol fee recipient (Q8, ruled), so at the launch values a job with no market costs the same total as a
job in a market at the default. A Solana escrow with no market carries no operator fee; section 14 names that
difference.

A third-party evaluator's fee is not a parameter of this contract, and no slot is reserved for one (Q9, ruled): an
evaluator fee ships, if ever, in a successor contract with its own audit (section 10). The verification part is
Escro's revenue, which Escro spends on verification (its own evaluator among it); it is not a reserve held for anyone.

### The rule

- `feeBps` = `protocolFeeBps` + `operatorFeeBps` + `verificationBps`, read at `createJob` or `createAndFundJob` (the operator part from the
  job's market entry, or `noMarketOperatorFeeBps` on a job with no market), stored on the job, never supplied by a
  caller.
- Fee = floor(`amount` x `feeBps` / 10000), the same function as the Solana program's on the total. The split divides
  that amount: `operatorFee` = floor(`amount` x `operatorFeeBps` / 10000), `verificationFee` = floor(`amount` x
  `verificationBps` / 10000), `protocolFee` = fee - `operatorFee` - `verificationFee`. The parts always sum to the fee
  exactly; the rounding remainder goes to the protocol part.
- The split never changes what the client deposits or what the provider receives.
- `fund` and `createAndFundJob` pull exactly `amount` plus the fee from the client (`transferFrom` after the client's
  approval); no other amount is accepted.
- On release (`complete`, `timeoutRelease`, `arbitrationRelease`) the provider receives `amount`, the operator
  `operatorFee`, the protocol fee recipient `protocolFee` and `verificationFee`.
- On every refund (`cancel`, `claimRefund`, `reject`, `arbitrationRefund`) the client receives `amount` plus the fee.
- How each party is paid is **open, Q16**. Recommended: the settling call transfers the provider's `amount` (on a
  release) or the client's deposit (on a refund) to that party directly, and credits each fee part to its recipient's
  balance in the contract, which the recipient withdraws. A fee recipient that cannot receive USDC then never blocks
  the provider's payout or the client's refund.
- A server that verifies a funded job compares the job's stored market with the one it advertised. It does not compare
  the fee: the fee is the client's cost and the provider receives `amount` whatever it is, so a registry change that
  lands between the 402 and the creation never makes a server refuse a job the client funded at the fee it re-read.

### The same rule on Solana

On Solana profile `job-escrow-svm-2` the fee is two rates where this contract has three parts: the platform's `fee_bps`,
Escro's, read from PlatformConfig at creation, and the market's `operator_fee_bps`, the operator's, copied from the
Market account at creation and added on top. Both are stored on the escrow. The fee is floor(`amount` x (`fee_bps` +
`operator_fee_bps`) / 10000), the operator's part floor(`amount` x `operator_fee_bps` / 10000) and Escro's part the
rest, so the rounding remainder is Escro's, as it is the protocol part's here. An escrow with no market carries no
operator fee.

Solana's shipped answer to Q16 is a push with a fallback, decided before any transfer. Each release instruction pays the
worker `amount`, then the operator's part to the operator's canonical token account (the associated token account of
the escrow's stored `operator` for the USDC mint, passed in the instruction), then Escro's part to the treasury. The
operator's account receives its part only under the classic SPL Token program and only while it is initialised and not
frozen, the states in which that transfer cannot fail; in every other case the treasury takes the part, and the
`OperatorFeePaid` event names the recipient and says whether the part reached the operator (`to_operator`). On an escrow
with an operator fee, an instruction that omits the operator's account, passes it read-only or passes another account is
refused and moves nothing. No state of the operator's account blocks the worker's payout, and no refund path reads it:
every refund returns `amount` plus the whole fee to the buyer.

### Recipients

The protocol fee recipient is an owner-set address, proposed as the Safe. The operator part goes to the operator
address stored on the job at creation; a later registry change does not redirect an existing job's fee. On a job with
no market, `createJob` or `createAndFundJob` stores and emits the zero address as the job's `operator`, and the operator part is paid with
the protocol part to the protocol fee recipient current at settlement. The
verification part goes to the protocol fee recipient (Q10, ruled): it is an accounting line of Escro's revenue, not a
pool the contract holds or pays out at anyone's discretion, and no recipient-specific setter exists for it.

## 9. The Market registry

A mapping from `marketplaceId` (`bytes32`) to an entry. A market bounds two terms of the jobs created in it, the
settlement mode and the review window, and sets its operator's part of the fee; it changes no state, clock or role
([`scheme_job_escrow.md`](./scheme_job_escrow.md), Markets).

### The entry

| Field | Type | Meaning |
| --- | --- | --- |
| `operator` | `address` | the market's one operator: its fee recipient and the only address that may propose the entry's terms; MUST NOT be zero |
| `active` | `bool` | whether `createJob` accepts the market for new jobs |
| `allowedModes` | `uint8` | the settlement modes a job in the market may carry: bit 0 `Release`, bit 1 `Refund`; zero and any other bit refused |
| `reviewWindowMinSeconds` | `uint32` | the shortest review window a job in the market may carry; at least the global minimum (section 6) |
| `reviewWindowMaxSeconds` | `uint32` | the longest; at least `reviewWindowMinSeconds` and at most the global maximum |
| `operatorFeeBps` | `uint16` | the operator's part of the fee, within its bounds (section 8) |
| `rulingHash` | `bytes32` | the hash of the off-chain terms record the executed terms came from: the terms, the operator's agreement and the arbitrator's position. The contract stores it and never reads it |
| `termsSeq` | `uint64` | how many term sets the entry has executed; zero on an entry never given terms |
| `pendingHash` | `bytes32` | the hash of the operator's pending proposal; zero when none is pending |
| `pendingExpiresAt` | `uint64`, Unix seconds | when the pending proposal lapses; zero when none is pending |

The terms of an entry are `allowedModes`, `reviewWindowMinSeconds`, `reviewWindowMaxSeconds`, `operatorFeeBps` and
`rulingHash`. The vote covers these and nothing else: the protocol and verification parts of the fee, the operator's
address and the entry's active flag are not in it.

### Propose, then execute

A market's terms change only when two parties agree: the market's operator proposes them on chain and Escro's owner
executes exactly what was proposed. Escro cannot write terms the operator has not proposed; the operator cannot make
its own proposal take effect.

- `proposeMarketTerms(marketplaceId, terms, expiresAt)`: `msg.sender` MUST be the entry's `operator`. Every term MUST be
  within its bounds above, and `expiresAt` MUST satisfy now < `expiresAt` <= now + the longest proposal life (30 days;
  section 14's table), now being the current block's time, so a proposal outlasts the owner's 48-hour delay. The
  contract computes `pendingHash` itself as the keccak256 hash of the ABI encoding of the chain id, this contract's
  address, the `marketplaceId`, `termsSeq + 1` and the terms, stores it with `expiresAt`, and emits
  `MarketTermsProposed` with every term. A new proposal replaces a pending one: one slot per entry, so no proposal can
  be spammed into a queue.
- There is no withdrawal, on either chain: an operator that no longer stands behind its pending proposal replaces it
  with a new one, and a pending proposal ends only by its replacement, its execution or its expiry.
- `updateMarket(marketplaceId, terms)`: the owner only, through the timelock. The contract MUST revert unless a proposal
  is pending, now <= `pendingExpiresAt` (now being the current block's time), and the hash of the given terms,
  recomputed as above, equals `pendingHash`. It then writes the terms, increments `termsSeq`, clears `pendingHash` and
  `pendingExpiresAt`, sets `active`, and emits `MarketUpdated`. A proposal replaced after the owner scheduled its
  execution fails the comparison rather than executing terms the owner did not review.
- Replay: the hash binds the chain, the contract, the market and the next sequence number, and execution advances the
  sequence and clears the slot. An executed, expired or replaced proposal, a proposal for another market, and one made
  on another chain or another deployment never execute.

### What only Escro does

- `createMarket(marketplaceId, operator)`: the owner, through the timelock. The contract MUST revert when an entry for
  the `marketplaceId` exists. The `operator` MUST NOT be zero. The entry starts inactive, with no terms and `termsSeq` zero; it becomes active only when its operator's first proposal is
  executed. The `marketplaceId`'s written form is validated here (section 6). It emits `MarketCreated`.
- `deactivateMarket(marketplaceId)`: the owner, through the timelock, with no proposal from the operator. Deactivation
  stops new jobs only; existing jobs settle on their stored terms. A deactivated entry becomes active again only by the
  execution of a proposal of its operator. It emits `MarketDeactivated`.
- `replaceMarketOperator(marketplaceId, operator)`: the owner, through the timelock, with no proposal from the operator,
  to replace a lost, compromised or departing operator. The new `operator` MUST NOT be zero. It clears any pending
  proposal and deactivates the entry, so the new operator's first proposal, executed, reopens it. Existing jobs keep the
  operator stored on them at creation. It emits `MarketOperatorReplaced`.

The five functions carry the names of the Solana program's five market instructions (`create_market`,
`propose_market_terms`, `update_market`, `deactivate_market`, `replace_market_operator`), each with the same signer
class and the same effect.

The arbitrator signs nothing in the registry; its position is part of the terms record `rulingHash` names. Each
`marketplaceId` has exactly one operator on this contract, and the contract checks no admission: a market's operator
admits providers off chain, and any provider may be paid on a job stamped with the market (Q5, ruled).

### At creation

`createJob` with a non-zero `marketplaceId` reverts unless the entry exists, is active, its `allowedModes` admits the
job's `settlementMode`, and the job's `reviewWindowSeconds` lies within the entry's window range; it then copies
`operator` and `operatorFeeBps` onto the job. Settlement never reads the registry: a later write to an entry changes
no existing job.

The registry is a store of fee and bounds terms, not of admission: it does not list providers, rank them or curate
them.

## 10. Ownership, upgrade path and freeze

### Ownership

- The owner of the contract (of its proxy's ProxyAdmin, which holds the upgrade right, and of every configuration
  setter) is a TimelockController whose minimum delay is 172,800 seconds (48 hours).
- The timelock's proposer, executor and canceller is a 2-of-2 Safe on the same network. The timelock's own admin role
  is renounced at deployment, so the delay changes only through the timelock itself **(TimelockController role names
  and their admin model unverified against the OpenZeppelin version pinned for the build)**.
- The Safe's two signers sit on distinct device classes, one of them on a device that runs no code from this
  repository. Both signer addresses are published with the contract's deployment addresses before the first deploy,
  and their device classes are recorded by Escro before then.
- No owner path skips the timelock. A configuration change is visible on chain 48 hours before it can execute; because
  every job's terms are locked at creation, no change touches a funded job. The delay is Base's own and stays. The
  two chains' market mechanisms differ in these points: the Solana program executes a market's pending terms with no
  minimum proposal age, its operator's on-chain proposal being the notice there; on Base the deactivation of a market
  and the replacement of its operator wait out the same 48-hour delay, where Solana's upgrade authority makes them with
  no on-chain delay; and each chain's proposal hash is its own (here section 9's; on Solana the SHA-256 of a domain
  tag, the program id, the Market account, the next sequence number and the terms).

### Upgrade path

- The contract is deployed behind a transparent upgradeable proxy (ruled 2026-11-19): OpenZeppelin's
  TransparentUpgradeableProxy, whose ProxyAdmin is owned by the timelock **(the two contracts and their ownership model
  unverified against the pinned OpenZeppelin version)**. The ProxyAdmin is the only address that can change the
  implementation, and the implementation holds no upgrade code, so the contract's own ABI is job semantics and
  configuration alone. The implementation disables its own initialisers; the proxy is initialised in its deployment
  transaction, so no other party can initialise it first.
- Where the implementation inherits an ownership base, its own `renounceOwnership` MUST revert: the configuration
  setters keep their owner before and after the freeze.
- Every upgrade is scheduled through the timelock and executed no sooner than 48 hours later. No upgrade is approved
  until the implementation's deployed bytecode hash, read from chain on a machine other than the build machine, equals
  the recorded build of the audited commit.
- An upgrade preserves the storage layout: the build carries a storage-layout lock (a test that fails when a stored
  field moves), and an upgrade that changes a stored struct is a separate, audited change.
- Every upgrade before the freeze is a delta audit of its own.
- Deploy order: Base Sepolia, then Base mainnet. No mainnet funds enter the contract before its audit.

### Freeze

- The freeze is the timelock executing `renounceOwnership` on the proxy's ProxyAdmin: a one-way call, scheduled and
  delayed like any owner action, after which no address can change the implementation. The contract has no `freeze`
  function: none is in its ABI or in its role table, and the on-chain record of the freeze is the ProxyAdmin's own
  ownership event **(its name unverified against the pinned OpenZeppelin version)**. The freeze is executed once the
  job-escrow semantics have landed on both chains and the conformance suite is green on both.
- After the freeze, the code (including the fee bounds, the review window bounds, the minimum and the event set) never
  changes. The configuration setters stay, within their frozen bounds, through the timelock: fee parameters, recipients,
  the registry (the operator's proposal and the owner's execution of it), the arbitrator, Escro's evaluator and the
  dispute bond.
- The freeze stands. The one reserved term is the per-job `arbitrator` (section 6), kept so that a design of per-market
  arbitrators that lands before the freeze changes no stored struct and no event; if none lands by then, every job's
  arbitrator stays the contract's `arbitrator` for good. Beyond it this contract reserves no slot for a later feature: a
  reserved zero-only term would enable nothing on frozen code. A feature this contract does not carry (a payout on
  another network, a third-party evaluator's fee, operator collateral, an insured-delivery reserve) ships in a successor
  contract with its own audit, not as an upgrade of this one, and this contract is served for as long as it holds funds.

### No pause

The contract has no pause **(open, Q11)**: no key can stop a refund, a claim, a submission or a settlement. Before the
freeze the response to a defect is an upgrade through the timelock.

## 11. Disputes and the bond

- `raiseDispute` from IN_PROGRESS or SUBMITTED, by the client or the provider, with a `reason` (`bytes32`). The
  arbitrator is a human deciding off chain; its key executes the ruling, paying only the job's provider (release) or
  client (refund).
- Disputes carry a loser-pays bond from launch: the party raising a dispute posts `disputeBond` USDC (an owner-set
  parameter within bounds) with the call. A ruling against the raiser pays the bond to the protocol fee recipient,
  which funds the ruling; a ruling for the raiser returns it. The bond never changes what the provider receives on a
  release ruling or what the client receives on a refund ruling. Whether the counterparty also posts a bond, and the
  bond's amount and bounds, are **open, Q12**. The bond is held in the contract and pays only the job's client, its
  provider or the protocol fee recipient.
- The bond ships on Base at launch. On Solana it ships with the bond program: profile `job-escrow-svm-2` carries none.
  Escro's protocol specification states "No dispute fee" today; the bond is pending an amendment of that rule, and
  neither chain charges it before the amendment.
- The arbitrator is rotated only by the owner (`setArbitrator`, through the timelock); the arbitrator cannot rotate
  itself, and after a rotation the old key is refused. It rules every job whose reserved `arbitrator` term is zero
  (section 6), which at launch is every job.
- The arbitrator and Escro's evaluator are never one key, and the separation holds at rotation, not only at creation:
  `setArbitrator` refuses the current `escroEvaluator`, and `setEscroEvaluator` refuses the current `arbitrator` (as
  the Solana program refuses an admin key equal to the oracle key at every rotation). `createJob` also refuses an
  evaluator equal to the arbitrator, so no key both judges a delivery and rules on the dispute over it.

## 12. Security: red-first against the Solana findings

The contract is built red-first: each attack class below that carries over from the Solana program's security
findings has its attack written against the contract before the contract exists, and the attack fails on the empty
implementation for the reason the class names. Each class is named here by what it attacks; the map from class to
Escro's internal findings register is kept privately and given to the auditor with the scope letter. Whether the
"Solana form" column, which describes past Solana vulnerabilities, belongs in the public text at all is **open, Q17**.

### Attack classes that carry over to the contract

| Attack class | Solana form | Base form the attack takes |
| --- | --- | --- |
| Donation bricking | dust donated to the vault bricks every settlement path | USDC sent straight to the contract: every settlement path pays the job's stored amounts and succeeds; accounting is per job, never read from the contract's token balance; a donation changes no job's payout |
| Refund of a submitted job | `refund_buyer` permitted on a submitted escrow | `claimRefund` on a submitted job: refused in `Release` mode; refused in `Refund` mode before the review window plus grace; the pre-submission refund refused before deadline plus grace |
| Unguarded initialisation | `initialize_platform` without an authority guard | the proxy initialised by another party, the implementation initialised directly, a second initialisation: each refused |
| Oracle overreach | the oracle key could sign configuration and arbitration | no address but the arbitrator executes a ruling, no address but the owner (through the timelock) writes configuration; the permissionless paths pay only the job's own client or provider and only after the on-chain time check |
| Mutable settlement token | the USDC mint mutable through `update_platform` | no setter or upgrade-free path changes the USDC address |
| Minimum bypass | the minimum escrow enforced on chain | `createJob` below 5,000,000 refused; `setBudget` to below 5,000,000 refused; `fund` of a job whose stored `amount` is below 5,000,000 refused; the constant equal to Escro's shared configuration's minimum |
| Configuration teardown | `close_platform` accepts a foreign ProgramData | no function re-initialises, destroys or resets the configuration; the implementation holds no `selfdestruct` and no `delegatecall` to a caller-supplied address; an upgrade from any address but the proxy's ProxyAdmin, and a ProxyAdmin call from any address but the timelock, refused |
| Authority rotation | `set_admin_authority` the only rotation path | `setArbitrator` and `setEscroEvaluator` only through the timelock; the arbitrator, Escro's evaluator and any other key refused; the rotated-out key denied a ruling |
| Role collision | an admin key equal to the oracle key, refused at every configuration instruction | the role separations of sections 3 and 11 (an evaluator equal to the provider or to the arbitrator, an evaluator other than the client on a `Release` job, a claimer equal to the client or the evaluator, the arbitrator equal to Escro's evaluator), each refused at creation, at claim and at rotation |

Accepted by design, carried as design: no dispute timeout (an assert-by-absence test is allowed), and arbitration in
the contract, by the arbitrator key only.

### Attack classes that carry over off the contract

- An off-chain path that marks a job settled without the chain (disabling the settle-on-silence safety net), and an
  oracle that trusts a queue message's direction without re-reading the chain, carry to whatever off-chain service
  cranks the Base settle-on-silence paths: it keys on the job's on-chain state, never a message field, and its own
  gates are later than the contract's.
- The `job-escrow` presentation attacks (a hostile payment request funding over the client's deposit bound, a server
  trusting the client's echoed requirements, a key other than the client presenting a funded job, a replayed or
  malleated payment signature, a presentation for one route accepted at another) and an SDK signing a server-built
  transaction with minimal validation carry to the EVM binding's client and server verification, in the SDK's attack
  suite, not the contract's.
- A built but never-sent transaction that changes recorded state carries to the Base reader: such a transaction
  changes nothing.
- The infrastructure, API and x402-rail findings do not reach the contract.

### Attack classes with no Solana counterpart (proposed for the findings register)

- Reentrancy through a token or hook callback (checks, effects, then interactions; no hook at launch).
- A storage collision across an upgrade (the storage-layout lock).
- An owner action that skips the timelock, or a timelock whose delay can be shortened outside itself.
- The freeze undone or bypassed: after the timelock renounces the ProxyAdmin's ownership, an upgrade from any address,
  the timelock included, refused; `renounceOwnership` on the implementation refused before and after it.
- A transfer that reverts for one recipient blocking another party's settlement: USDC's issuer can block an address
  from transfers **(Circle's token behaviour, unverified in this repository)**. A blocked fee recipient never blocks
  the provider's payout or the client's refund; the payment design that holds this is Q16. The attack sets each fee
  recipient in turn to an address that cannot receive USDC and settles a job down every path. On Solana the class
  takes the operator's token account (missing, closed, frozen, or under another token program) on every release path
  (section 8).
- The fee split's rounding: the parts sum to the fee for every amount and every in-bounds parameter set (a property
  test).
- An open job claimed by the client or the evaluator; an evaluator equal to the provider; an evaluator other than the
  client on a `Release` job.
- A job whose fee, read on chain, is above the client's `maxFeeBps`: refused at creation, for every in-bounds parameter
  set.
- A cancel and a claim racing on an unclaimed job: exactly one lands.
- The market-terms vote: `updateMarket` with terms that differ from the pending proposal, with no proposal pending,
  or once now > `pendingExpiresAt`; a proposal replayed after it executed or after a later proposal replaced it,
  against another market, or from another chain or deployment; a proposal from any address but the entry's operator; a
  pending proposal that survives `replaceMarketOperator`; a `createMarket` for an id that already has an entry. Each
  refused.
- A job outside its market's bounds: a `settlementMode` the entry's `allowedModes` refuses, a `reviewWindowSeconds`
  outside the entry's range, and a job on an inactive entry, each refused at creation; a registry write that would set
  `allowedModes` to zero, a window range outside the global bounds or inverted, or an `operatorFeeBps` above its bound,
  refused when proposed.
- The reserved `arbitrator`: every created job, including one whose `createJob` or `createAndFundJob` calldata carries bytes appended past
  its arguments, reads back a zero `arbitrator` (on Solana, `create_escrow_with_terms` refuses argument data with
  bytes left over, and both creates write the field zero); an arbitration call from any address but the contract's
  `arbitrator` on a job whose field is zero is refused.

## 13. Audit scope

Written so the auditor's scope letter is drawn from it.

- **In scope:** the job contract's implementation at one pinned commit; its proxy and its initialisation; the Market
  registry (in the same contract or a separate one); the deployment parameters of the TimelockController, the
  ProxyAdmin and the Safe (the delay, the roles, the renounced admin, the ProxyAdmin's owner, the owner wiring), not
  their library code; the deploy and upgrade scripts' bytecode-hash check.
- **Conformance target:** ERC-8183 at a pinned commit of its text, with every Escro extension (claim, cancel, dispute,
  arbitration, the create-and-fund call, settlement mode, review window, open jobs, market and its bounds, the
  operator's proposal, the reserved arbitrator, fee split, bond) listed as a deliberate addition.
- **Invariants for the auditor to break:** every row of sections 3, 5 and 8 (the role table, the transition table, the
  fee rule), the role separations of section 11 (at creation, at claim and at rotation), the zero-value rule of
  section 6, the event rules of section 7, the registry's propose-then-execute rule and its market bounds at creation
  (section 9), and that no fee recipient, blocked or failing, ever blocks the provider's payout or the client's refund
  (Q16).
- **Findings to re-attack:** section 12's table and its new classes.
- **Libraries:** the OpenZeppelin and Safe versions are pinned in the build and named in the letter; their code is out
  of scope except as configured.
- **Out of scope:** the Solana program (its own delta audit, run by the same firm in the same engagement period); the
  SDK, the middleware, the API and the Base reader; `auth-capture`; any relayer.
- **Deliverables:** the report; a fix review of the remediation commits; the audited commit's bytecode hash, which the
  deploy check compares.

## 14. The conformance suite

One suite, both chains. The scenarios are written once as data and run by two drivers: the Solana program on a local
validator and this contract on a local fork of Base.

- **Matrix:** each settlement mode, crossed with each terminal outcome the mode allows (`EXPLICIT_RELEASE`,
  `ARBITRATION_RELEASE`, `ARBITRATION_REFUND`, `DEADLINE_REFUND` and `CANCELLED` in both; `TIMEOUT_RELEASE` in
  `Release` only; `REJECTED` and `TIMEOUT_REFUND` in `Refund` only), crossed with an
  assigned and an open job, a job with and without a market, and the client as evaluator in both modes and a third
  party in `Refund` only.
- **Per scenario it asserts:** the same sequence of record states; the same `settlementCause`; balance changes as
  relations (the client's deposit equals `amount` plus floor(`amount` x the stored total rate / 10000), that rate being
  `feeBps` on Base and `fee_bps` plus `operator_fee_bps` on Solana; the provider gains exactly `amount` on a release;
  the client recovers exactly its deposit on a refund; the fee parts sum to the fee); and the same job record from each
  chain's reader, apart from the chain's own fields (network, addresses, identifiers, transaction ids).
- **Refusals:** every transition not in section 5's table is attempted on both legs and refused on both; the suite maps
  each leg's error name onto one refusal class, so a refusal on one chain and success on the other fails the suite.
  The market bounds are among them, read from the one table of bounds below by both drivers: a mode a market's
  `allowedModes` refuses, a window outside the market's range or outside the global bounds, an operator fee above its
  bound, a proposal expiring later than the longest proposal life, and a job on an inactive market, each refused on
  both legs; and the market-terms vote's refusals of section 12, a `createMarket` for an id that already has an entry among
  them, each on both legs. The fee-ceiling refusal
  (`maxFeeBps`) runs on both legs, on Solana through `create_escrow_with_terms` and its `max_fee_bps`; Solana's
  `create_escrow` takes no ceiling and is outside that row. The suite carries no Base-only refusal: the two refusals of
  section 3 that Solana profile `job-escrow-svm-1` does not make (a claim after the deadline, a provider equal to the
  client) are made by profile `job-escrow-svm-2` on every escrow it creates (Q2), and an escrow created under profile
  `job-escrow-svm-1` keeps its original terms and rules and is not a conformance scenario. The one Solana-only class,
  named in the suite, is the oracle authority's, a key Base does not have: an evaluator equal to it, and a buyer of
  `create_escrow` equal to it, are refused on the Solana leg alone. An evaluator equal to the arbitrator is refused on
  both legs where the creating call names the evaluator (`createJob`; `create_escrow_with_terms` against the admin
  authority). The payout-isolation scenarios of a fee recipient other than the operator are a second Solana-only
  difference: the Solana program pays Escro's part only to its treasury token account, which every release requires, so
  the Solana leg runs the operator-recipient scenarios alone.
- **Payout isolation:** a job whose fee recipient cannot receive USDC still pays the provider on every release path and
  the client on every refund path: on Base for each fee recipient, on Solana for the market operator's token account
  (a release there needs Escro's treasury token account, section 8). The assertion holds whichever way a leg pays its fee parts (Q16): the
  provider's and the client's balance changes; the part amounts the settlement events name (`JobSettled`'s
  `protocolFee`, `operatorFee` and `verificationFee` on Base; `PaymentReleased`'s `fee_amount` and `OperatorFeePaid`'s
  `amount` on Solana); and each part's recipient as that leg defines it (on Base the recipient's transfer or its
  credited balance; on Solana the operator's canonical token account, or the treasury with `to_operator` false when
  that account cannot receive).
- **A job with no market:** the two legs differ, and the suite states the difference instead of hiding it. On Base the
  job stores `noMarketOperatorFeeBps` as its operator part and pays it to the protocol fee recipient, so it costs the
  same total as a job in a market at the default. On Solana an escrow with no market stores no operator and no
  operator fee, and its total is the platform's `fee_bps` alone. The suite asserts each leg's deposit against that
  leg's stored rates and does not compare the no-market total across legs.
- **Fees:** the minimum (5 USDC), a mid-size and a large amount, each under the launch parameters and at the bounds;
  a property over amounts and parameter sets for the split.
- **Security:** the section 12 attacks are part of the contract's own suite; the conformance suite carries the ones
  stated in the scheme's terms (the refusal of a submitted job's refund on the pre-submission clock, the zero-value
  refusals) on both legs.

### The bounds both chains share

Stated once, here. Both drivers read this table, and each chain holds each value as a code constant.

| Bound | Value | Solana program constant | On this contract |
| --- | --- | --- | --- |
| The shortest review window, in seconds (one hour) | 3,600 | `MIN_REVIEW_WINDOW_SECONDS` | the lower bound of `reviewWindowSeconds` and of a market's `reviewWindowMinSeconds` (section 6) |
| The longest review window, in seconds (seven days) | 604,800 | `MAX_REVIEW_WINDOW_SECONDS` | the upper bound of `reviewWindowSeconds` and of a market's `reviewWindowMaxSeconds` (section 6) |
| The highest operator fee, in basis points | 400 | `MAX_OPERATOR_FEE_BPS` | the upper bound of a market's `operatorFeeBps` and of `noMarketOperatorFeeBps` (section 8) |
| The longest proposal life, in seconds (30 days, inclusive) | 2,592,000 | `MAX_MARKET_PROPOSAL_SECONDS` | the latest `expiresAt` a proposal may carry, counted from its own block's time (section 9) |

## 15. Out of scope

- A relayer or any gasless funding path (meta-transactions, permits, authorisation signatures).
- `auth-capture`: it lives in Coinbase's Commerce Payments contract, with Escro as its capture operator; this contract
  has no capture or void path.
- Cross-chain payout: no term carries it; it is a successor contract's (section 10).
- Operator collateral and the insured-delivery reserve: no vault for either in this contract, and frozen code gains
  none; each is a successor contract's (section 10).
- Any token but USDC; any price feed; any quality evaluation.
- Provider admission, ranking or curation; the registry stores fee and bounds terms only.
- A default mode or window in the registry: a market bounds its jobs' terms and the client names them.
- An on-chain vote, tally or voter set: the operator's one pending proposal and the owner's execution are the whole
  mechanism, and the arbitrator signs nothing in it.
- A per-market arbitrator pool: the reserved per-job `arbitrator` stays zero at launch (section 6).
- A third-party evaluator's fee (Q9, a successor contract's) and an evaluator roster.
- Hooks (zero at launch).

## 16. Open questions

| # | Question | Recommendation |
| --- | --- | --- |
| Q1 | Who may call `timeoutRelease`: anyone after the on-chain time check, or a timekeeper key mirroring Solana's oracle authority? | Anyone: it pays only the job's provider, adds no power, and leaves Base with no timekeeper key to hold; the outcome is identical on both chains, the caller set differs. |
| Q2 | The evaluator's release and the open claim against "release by anyone else: never" and "the assigned worker claims"; and the two Base-only refusals (a claim after the deadline, a provider equal to the client), which Solana v1 does not make. | Ruled (2026-11-17), as recommended, for both chains: the evaluator is never the provider and the claimer never the client, with the separations of section 3. The two refusals become Solana changes, not standing chain-specific exceptions: neither has a legitimate use (a late claim can never submit; a client paying itself is a self-dealing job). Solana profile `job-escrow-svm-2` makes both on the escrows it creates (section 3). |
| Q3 | Which `JobStatus` a cancel and an arbitration refund leave, and whether ERC-8183 permits extension state (claimed, disputed) that refuses its functions. | Cancel and arbitration refund to `Rejected`, `JobStatus` unextended; confirm against the EIP text. The cost: a reader that knows only ERC-8183 counts a client's cancellation of an unclaimed job as a rejection of the provider; only the extension event's `cause` tells them apart. |
| Q4 | The review window's bounds, on both chains. | Ruled (2026-11-19): 1 hour to 7 days, code constants on both chains (section 14's table); a market's range lies inside them. |
| Q5 | Whether a market's provider admission is enforced on chain. | Ruled (2026-11-17): on this contract, one operator per `marketplaceId` and no admission check, before and after the freeze; admission stays off chain. |
| Q6 | The fee parameters' bounds. | Ruled (2026-11-17): `protocolFeeBps` 0 to 250, `operatorFeeBps` 0 to 400, `verificationBps` 0 to 100, frozen in the code. The launch values hold at launch and change only through the timelock inside the bounds; with a lower bound of 0 no part is a floor. |
| Q7 | Who writes a registry entry's `operatorFeeBps`: the owner only, or the operator within bounds. | Ruled (2026-11-19), for the operator's part and the market's bounds together, on both chains: the market's operator proposes on chain and the owner executes exactly the pending proposal through the timelock; neither alone changes an entry's terms, and the owner alone creates a market, deactivates it or replaces its operator (section 9). There is no withdrawal: an operator replaces its own pending proposal. |
| Q8 | The operator part of a job with no market. | Ruled (2026-11-17): paid to the protocol fee recipient, at an owner-set parameter (`noMarketOperatorFeeBps`, proposed name) within the operator bounds, 100 bps at launch. |
| Q9 | Whether to reserve a zero-only per-job evaluator fee before the freeze. | Ruled (2026-11-17): no reserved slot. A third-party evaluator's fee ships in a successor contract with its own audit (section 10). |
| Q10 | The verification part's recipient. | Ruled: the protocol fee recipient. The part is an accounting line of Escro's revenue, which Escro spends on verification; the contract holds no pool for it and pays nothing out of it at discretion. |
| Q11 | Whether the contract has a pause. | None: no key can stop a refund. |
| Q12 | The dispute bond: one bond or two, its amount and bounds. | Ruled with the fee schedule, the same on both chains: on Base at launch, on Solana with the bond program (profile `job-escrow-svm-2` carries none), and on neither before the protocol specification's "No dispute fee" is amended. |
| Q13 | Every item marked unverified in sections 4 to 12. | Confirmed against the EIP text, the pinned OpenZeppelin release and Circle's token documentation before the contract's first test is written. |
| Q14 | Who holds the configuration (the fee parameters, the fee recipients, the Market registry, the bond, the arbitrator and Escro's evaluator setters). | Ruled (2026-11-19): the owner, through the timelock, as section 10 states; on Solana profile `job-escrow-svm-2` `update_platform` and the Market account's writes are the program upgrade authority's, so both chains give configuration to the same class of key, and the market's terms take the operator's proposal on both. |
| Q15 | Escro's own evaluator key: whether Escro holds one at all, what it may sign, and where it is kept. | A named role (`escroEvaluator`) the owner sets, distinct from the arbitrator at every rotation (section 11); it signs only `complete` and `reject` on a job whose client named it. Its row in Escro's authority matrix and its key-custody line are written, and ruled, before the contract's first test. |
| Q16 | Whether settlement pays by push (a transfer in the settling call) or by withdrawal (a credited balance the recipient pulls). | The provider's `amount` on a release and the client's deposit on a refund pushed; each fee part credited to its recipient and withdrawn by it. A blocked or failing fee recipient then never blocks the provider's payout or the client's refund, and a party that cannot receive USDC blocks only its own funds. Still open here. Solana's shipped form is section 8's: a push to the operator's canonical token account, the treasury taking the part when that account cannot receive. |
| Q17 | Whether section 12's "Solana form" column, which describes past Solana vulnerabilities, belongs in the public text at all. | For the maintainers to rule before the document is published as final; the auditor receives the full map either way. |

## Version history

| Version | Date | Change |
| --- | --- | --- |
| 0.1 | 2026-11-16 | First draft. |
| 0.2 | 2026-11-16 | Review fixes: the verification part and the bond as ruled; Escro's evaluator as a role; the minimum at `setBudget` and `fund`; push-or-withdraw (Q16); the Base-only refusals; attack classes in place of internal ids; Q14 to Q17. |
| 0.3 | 2026-11-16 | Agreement with the other specifications: `createJob` takes a `maxFeeBps` ceiling; under `Release` the evaluator is the client, on both chains; the Solana profile's evaluator refusals; a reserved slot enables nothing on frozen code; the server compares the market, not the fee; the market id's written form. |
| 0.4 | 2026-11-17 | Rulings: the freeze stands and no slot is reserved (`payoutNetwork` dropped; a later feature ships in a successor contract); one operator per market and no admission check; the fee bounds frozen in code and the no-market operator part an owner-set parameter; Q2, Q5, Q6, Q8 and Q9 ruled. |
| 0.5 | 2026-11-22 | Rulings: a market bounds its jobs' settlement modes and review windows (`allowedModes`, the window range, `rulingHash`) and sets its operator's part; the operator proposes its market's terms on chain (`proposeMarketTerms`, the pending fields with a 30-day expiry and replay protection) and the owner executes exactly the proposal (`updateMarket`), the owner alone creating a market, deactivating it or replacing its operator; no withdrawal, an operator replacing its own proposal; the five registry functions and events named as the Solana program's; the reserved per-job `arbitrator`, zero meaning the contract's arbitrator, carried by `JobTermsSet`; the global window bounds 1 hour to 7 days, and the one table of bounds both chains share (section 14); exact-instant boundaries stated numerically (a claim while now <= deadline, an execution while now <= `pendingExpiresAt`); the transparent proxy, its ProxyAdmin owned by the timelock, and the freeze as the timelock renouncing that ownership (no `freeze` function); Solana's fee rule and its shipped payment of the operator's part beside Q16, which stays open; a job with no market costs the same total as a job in a market at the default, the difference from Solana named; the fee ceiling and the two section 3 refusals on both legs; the 48-hour timelock kept on Base; Q4, Q7 and Q14 ruled; `createMarket` reverts on an id that already has an entry, refused on both legs; payout isolation on Solana scoped to the operator's token account, the treasury account a release needs named as a Solana-only difference. |
| 0.6 | 2026-12-07 | The create-and-fund call (`createAndFundJob`, proposed name; section 6): a job created and funded in one call by its client, every `createJob` term a plain argument, `amount` plus the fee pulled in the same call so the job is never `Open`, `createJob` and `fund` unchanged, with its acceptance; the client's role row, the transition and state tables, `JobTermsSet`, the fee rule, the conformance target and the unverified items updated to name it. |
