# The job record

Version 0.8, 2026-12-06, draft. One record for every job Escro serves, whatever backend holds it and whatever chain it
lives on: its fields, their types and nullability, where each comes from on each backend, the outcome codes that close
it, the label that says whether it is organic demand, and the fields the public API gains to serve it. Nothing here is
served yet but, on Solana, the list filters of section 7 (`buyer`, `worker` and a `state` list), the `funding` label and
its four `/rep` counts (`asWorker.rejectionsReceived`, `asBuyer.rejectionsIssued`, `asBuyer.refundsOnSilence`,
`asWorker.treasuryFundedJobs`): the API's additions are
listed in section 7, Planned fields, and change no field the API serves today.

The record is where the chains' vocabularies meet. Each chain's reader maps that chain's states and events onto it; no
reader compares event names across chains, and no client branches on the chain to learn an outcome. The wire
vocabulary is the one the scheme and the extension already publish ([`scheme_job_escrow.md`](./scheme_job_escrow.md),
[`escro-extension.md`](./escro-extension.md)): every name below is used once, with one meaning, on every surface.

Sources: the Solana binding ([`scheme_job_escrow_svm.md`](./scheme_job_escrow_svm.md)), the EVM binding
([`scheme_job_escrow_evm.md`](./scheme_job_escrow_evm.md)), the Base contract's requirements
([`evm-contract-requirements.md`](./evm-contract-requirements.md)), the backend matrix
([`two-halves.md`](./two-halves.md)) and the policy schema's `settlement` block
([`conditional-spending-account.md`](./conditional-spending-account.md)). The Base contract is specified, not deployed:
a Base source below names what its requirements propose, and a line marked **unverified** depends on text this
repository holds no copy of (ERC-8183, Coinbase's Commerce Payments contracts). It is confirmed against that text before
the reader that produces it is built, and never inferred.

Requirement keywords: MUST, MUST NOT, SHOULD and MAY as in RFC 2119.

## 1. Summary

- One record type for three backends: `job-escrow` on Solana (live), `job-escrow` on Base (specified) and
  `auth-capture` on Base (planned; its sources are unverified).
- The job is named by the extension's existing `job` object (`network`, `program`, `id`), so a decision record and a
  job record name the same job the same way. `job.network` is CAIP-2; the API's existing `network` member keeps its
  Solana cluster names and is never widened.
- `settlementMode` is `"release"` or `"refund"`, as on the wire. `evaluator` is always an address, never null and
  never `"client"`: when the buyer judges, it is the buyer's address.
- `settlementCause` is one of eight upper-case outcome codes, the same on both chains, null while the job is open.
- `origin` labels every job `organic`, `demo`, `probe` or `collateral`, per network, from Escro's own list of the
  wallets it operates or funds, never from anything a caller writes. A public surface serves a probe as `demo`.
- `/v1/escrows` and `/rep` gain optional members and new request forms only. For every request a client can send
  today, every member keeps its value domain and its meaning.

## 2. Written forms

Each value has one written form, so one job gives one record.

| Kind | Solana | Base |
| --- | --- | --- |
| Network | `solana:` and the first 32 characters of the cluster's genesis hash: `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` (mainnet), `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (devnet) | `eip155:` and the chain id in decimal: `eip155:8453` (Base), `eip155:84532` (Base Sepolia) |
| Address | base58, decoding to exactly 32 bytes and re-encoding to the same text | `0x` and 40 lowercase hex characters (no checksum casing) |
| Job id | the escrow account's address | the contract's `jobId` in decimal with no leading zero, as a string |
| Amount | micro-USDC (6 decimals) as a decimal string, since a JSON number loses u64 precision | the same |
| Time | Unix seconds, integer | the same |
| Recorded hash | the string recorded on chain, unchanged: by convention 64 lowercase hex characters (a SHA-256), but the program checks no format, and older escrows' `spec_hash` reads `ipfs://` before the hash | the value the job records, as text, unchanged (its on-chain type unverified) |

A deployment that serves Solana mainnet serves Base (`eip155:8453`); one that serves Solana devnet serves Base Sepolia
(`eip155:84532`). A local test deployment labels its jobs with the devnet identifier, as its `network` member already
says `devnet`.

## 3. The record

| Field | Type | Null | Meaning |
| --- | --- | --- | --- |
| `backend` | `"job-escrow"` \| `"auth-capture"` | never | The contract family that holds the job. Equal to the `scheme` of the accept entry the job was paid through, and to the policy schema's `backends` values. |
| `job` | object: `network`, `program`, `id` (strings, section 2) | never | The job, as the extension's decision record names it: its CAIP-2 network, the program or contract that holds it, and its id there. |
| `state` | `"FUNDED"` \| `"IN_PROGRESS"` \| `"SUBMITTED"` \| `"DISPUTED"` \| `"COMPLETED"` \| `"REFUNDED"` \| `"CANCELLED"` | never | The job's state in Solana's vocabulary, the states the API serves today. A job that holds no funds yet (Solana's transient `CREATED`, Base's `Open`) is never served. |
| `buyer` | address | never | The party that paid: Solana's `buyer`, ERC-8183's `client`. |
| `worker` | address | until claimed | The party paid on release: Solana's assigned worker, ERC-8183's `provider`. Null on an open job until its claim. |
| `evaluator` | address | never | Who releases or rejects a submitted job. The buyer's own address when the buyer judges. |
| `settlementMode` | `"release"` \| `"refund"` | on `auth-capture` only | Which way silence after the review window settles. |
| `reviewWindowSeconds` | integer, at least 1 | on `auth-capture` only | The review window after submission. |
| `marketplaceId` | string, 1 to 31 bytes, the extension's grammar | when the job has no market | The market the job belongs to. |
| `amount` | amount | never | The job amount: what the worker receives on release. The fee is on top. |
| `feeBps` | integer, 0 to 10000 | never | The total fee rate stored on the job at creation; the buyer deposited `amount` plus `floor(amount * feeBps / 10000)`. |
| `protocolFeeBps`, `operatorFeeBps`, `verificationBps` | integer each, 0 to 10000 | all three together, where the chain stores no split | The three parts of `feeBps`, which they sum to. Present only where the chain enforces the split. |
| `specHash` | recorded hash | never | The string recorded on chain for the job brief the job was created for (by convention a 64-hex SHA-256). |
| `deliverableHash` | recorded hash | until submitted | The string recorded on chain at submission for the delivered bytes (by convention a 64-hex SHA-256). |
| `createdAt` | time | never | When the job was funded. |
| `deadline` | time | never | The delivery deadline: Solana's `deadline`, ERC-8183's `expiredAt`. |
| `claimedAt` | time | until claimed | When the worker claimed the job. |
| `submittedAt` | time | until submitted | When the deliverable was submitted; the review window runs from here. |
| `settlementCause` | one of the outcome codes (section 5) | while the job is open | How the job ended. Never caller-supplied. |
| `origin` | `"organic"` \| `"demo"` \| `"probe"` \| `"collateral"` | never | Whether the job is third-party demand (section 6). |
| `funding` | `"wallet"` \| `"treasury"` | never | Whether a wallet or an Escro treasury program funded the job. On Solana, `"treasury"` when the program's create ran under a treasury instruction, which also names the treasury, its owner and its agent; derived from that create alone. |

Invariants a reader MUST hold, checkable on any served record:

- `settlementCause` is null exactly when `state` is `FUNDED`, `IN_PROGRESS`, `SUBMITTED` or `DISPUTED`.
- `state` is `COMPLETED` exactly when the cause is `EXPLICIT_RELEASE`, `TIMEOUT_RELEASE` or `ARBITRATION_RELEASE`;
  `CANCELLED` exactly when it is `CANCELLED`; `REFUNDED` exactly when it is `DEADLINE_REFUND`, `ARBITRATION_REFUND`,
  `TIMEOUT_REFUND` or `REJECTED`.
- On a `job-escrow` record, `TIMEOUT_RELEASE` appears only with `settlementMode` `"release"`; `TIMEOUT_REFUND` and
  `REJECTED` only with `"refund"`. An `auth-capture` record has a null `settlementMode` and may carry `REJECTED`
  (section 5).
- `worker` is never `evaluator` and never `buyer` on Base or on Solana profile `job-escrow-svm-2`: each refuses such
  a job at creation, and at the claim of an open job refuses the buyer and the evaluator as claimant. Solana profile
  `job-escrow-svm-1` makes no such check, so its records can name one wallet as buyer, evaluator and worker.
- On a `job-escrow` record whose `settlementMode` is `"release"`, `evaluator` is `buyer`: both bindings refuse another
  evaluator for a `release` job.
- `job.network` and every address in the record are in the written form of the same chain.
- The three fee parts are all present or all null; when present they sum to `feeBps`.

### Sources

Where each field comes from. The Solana columns are the program's live account layout (profile `job-escrow-svm-1`)
and its next one (profile `job-escrow-svm-2`, planned). Every Solana source is an instruction's event, read from the
transaction that carries it, the way the API's ingester reads chain today; every Base source is an event the contract's
requirements propose, so the Base reader needs no storage read to learn a settled job's outcome.

| Field | Solana, `job-escrow-svm-1` (live) | Solana, `job-escrow-svm-2` (planned) | Base, `job-escrow` (specified) | `auth-capture` (planned) |
| --- | --- | --- | --- | --- |
| `backend` | `"job-escrow"` | `"job-escrow"` | `"job-escrow"` | `"auth-capture"` |
| `job.network` | the deployment's Solana network | the same | the deployment's Base network | the same |
| `job.program` | the program id | the program id | the contract's address | the Commerce Payments contract's address (unverified) |
| `job.id` | `EscrowCreated.escrow` | the same | `jobId` from `JobTermsSet` | the payment's identifier (unverified) |
| `state` | the instruction sequence, as today | the same, with `evaluator_release`, `timeout_refund` and `reject_deliverable` | the call sequence (section 4) (the event that carries it unverified) | authorised, then captured or voided (unverified) |
| `buyer` | `EscrowCreated.buyer` | the same | `JobTermsSet.client` | the payer (unverified) |
| `worker` | `EscrowCreated.assigned_worker` (always set in this profile) | the same; on an open job `TaskClaimed.worker`, with `assigned_at_creation` false | `JobTermsSet.provider`, or on an open job `JobClaimed.provider`; zero is null | the payee (unverified) |
| `evaluator` | the buyer: this profile has no other judge | `EscrowTermsSet.evaluator` | `JobTermsSet.evaluator` | the capture operator's address, the party whose capture or void decides the job (unverified) |
| `settlementMode` | `"release"`: this profile has no other mode | `EscrowTermsSet.settlement_mode` | `JobTermsSet.settlementMode` | null: a capture or a void has no review window |
| `reviewWindowSeconds` | 86400, this profile's fixed window | `EscrowTermsSet.review_window_seconds` | `JobTermsSet.reviewWindowSeconds` | null |
| `marketplaceId` | null: `create_escrow` sets no market in this profile | `EscrowCreated.marketplace_id` | `JobTermsSet.marketplaceId`, its bytes up to the first zero byte; zero is null | the market the capture operator serves (unverified) |
| `amount` | `EscrowCreated.amount_usdc` | the same | `JobTermsSet.amount`, or the budget a later `setBudget` set on the `Open` job (the event that carries it unverified) | the authorised amount (unverified) |
| `feeBps` | `EscrowCreated.fee_bps` | `EscrowCreated.fee_bps` plus `EscrowTermsSet.operator_fee_bps`, the escrow's total rate | the sum of the three parts in `JobTermsSet` | set by the capture operator (unverified) |
| fee parts | null: one fee on chain | null: the escrow stores two rates, Escro's `fee_bps` and its market operator's `operator_fee_bps` (`EscrowTermsSet`), not the three parts | `JobTermsSet.protocolFeeBps`, `operatorFeeBps`, `verificationBps` | null (unverified) |
| `specHash` | `EscrowCreated.spec_hash`, as recorded (`ipfs://` and the hash on older escrows) | the same | the `specHash` beside the acceptance text in the job's `description`, per the extension's ERC-8183 convention (the event that carries `description` is unverified) | unverified |
| `deliverableHash` | `DeliverableSubmitted.deliverable_hash` | the same | the job's `deliverable` from the ERC's submit event (its name unverified) | none: null |
| `createdAt` | `EscrowCreated.created_at` | the same | the block time of the funding call (the event that carries it unverified) | the block time of the authorisation (unverified) |
| `deadline` | `EscrowCreated.deadline` | the same | `expiredAt` (the event that carries it unverified) | the authorisation's expiry (unverified) |
| `claimedAt` | `TaskClaimed.claimed_at` | the same | the block time of `JobClaimed` | null |
| `submittedAt` | `DeliverableSubmitted.submitted_at` | the same | the block time of the submit event (the event that carries it unverified) | null |
| `settlementCause` | the settling instruction, by its discriminator | the same, with three more instructions (`evaluator_release`, `reject_deliverable`, `timeout_refund`) | `JobSettled.cause` | section 5 (unverified) |
| `origin` | section 6 | section 6 | section 6 | section 6 |

On profile `job-escrow-svm-1` the operator share Escro pays from its fee revenue is not a term of any job and never
appears as a fee part: the job's fee is one rate, and a statement that divides Escro's revenue afterwards changes
nothing the buyer paid or the worker received. On profile `job-escrow-svm-2` a market operator's fee is a term of the
escrow: copied from the Market account at creation, stored on the escrow beside Escro's `fee_bps` and added on top of
it, named in `EscrowTermsSet` with the escrow's `operator`, and paid by the program at each release, where
`OperatorFeePaid` names the account credited. The buyer of such an escrow deposited `amount` plus the fee at the sum
of the two rates, `EscrowCreated.fee_bps` plus `EscrowTermsSet.operator_fee_bps`, and that sum is the escrow's total
rate. The operator and its fee are read from the escrow's own events, never from the market's current terms, which a
later proposal may have changed.

## 4. States

The record's states are the ones Solana's readers already serve. The Base contract stores ERC-8183's `JobStatus` and,
beside it, whether the job is claimed and whether it is disputed (Base contract requirements, section 5); its reader
maps the pair:

| Record `state` | Solana | Base `JobStatus` and extension state |
| --- | --- | --- |
| (not served) | `CREATED`, transient | `Open` |
| `FUNDED` | `Funded` | `Funded`, unclaimed |
| `IN_PROGRESS` | `InProgress` | `Funded`, claimed |
| `SUBMITTED` | `Submitted` | `Submitted` |
| `DISPUTED` | `Disputed` | the status before the dispute, disputed |
| `COMPLETED` | `Completed` | `Completed` |
| `REFUNDED` | `Refunded` | `Rejected` or `Expired`, or the status an arbitration refund leaves (open in the contract's requirements) |
| `CANCELLED` | `Refunded`, with `EscrowCancelled` | the status a cancel leaves (open in the contract's requirements) |

On both chains the cause, not the status, decides `REFUNDED` against `CANCELLED`: a job whose cause is `CANCELLED` is
served as `CANCELLED`.

## 5. Outcome codes

One set, upper case, for both chains. A settled job carries exactly one; it is read from chain and never supplied by a
caller. ERC-8183's `Completed`, `Rejected` and `Expired` are contract states the Base reader maps to these codes, not a
second code set.

| `settlementCause` | Who wins | Solana instruction | Base call | Base `JobStatus` after | Status |
| --- | --- | --- | --- | --- | --- |
| `EXPLICIT_RELEASE` | worker | `release_payment`, or `evaluator_release` (planned) | `complete` | `Completed` | live |
| `TIMEOUT_RELEASE` | worker | `timeout_release` | `timeoutRelease`, `release` mode | `Completed` | live |
| `ARBITRATION_RELEASE` | worker | `arbitration_release` | `arbitrationRelease` | `Completed` | live |
| `DEADLINE_REFUND` | buyer | `refund_buyer` | `claimRefund` before submission | `Expired` | live |
| `ARBITRATION_REFUND` | buyer | `arbitration_refund` | `arbitrationRefund` | open | live |
| `CANCELLED` | buyer | `cancel_escrow` | `cancel` | open | live |
| `TIMEOUT_REFUND` | buyer | `timeout_refund` (planned) | `claimRefund` on a submitted job, `refund` mode | `Expired` | planned |
| `REJECTED` | buyer | `reject_deliverable` (planned) | `reject`, `refund` mode | `Rejected` | planned |

`complete`, `reject` and `claimRefund` are ERC-8183's names; `timeoutRelease`, `arbitrationRelease`,
`arbitrationRefund` and `cancel` are the names the contract's requirements propose, and the ordinal of each code in the
contract's `JobSettled.cause` is fixed there. The Solana causes are told apart by the settling instruction, never by
event payload alone, since several instructions emit the same event.

`auth-capture` maps onto the same set, proposed and **unverified** until its binding is written: a capture is
`EXPLICIT_RELEASE`, a void on the predicate's failure is `REJECTED`, and the payer's reclaim of an authorisation that
expired uncaptured is `DEADLINE_REFUND`. A refund after a capture is outside the record, which is closed at the capture
(open question 3).

The two planned codes are additions to the single list of causes in `@escro/shared` (`SETTLEMENT_CAUSES`), and to the
reputation reducer's event kinds as `buyer_refunded_timeout` and `buyer_refunded_rejected`, beside today's
`buyer_refunded_deadline` and `buyer_refunded_arbitration`. A client that switches exhaustively over the exported
`SettlementCause` type sees two new cases when it upgrades.

## 6. Organic or not: `origin`

Every job is labelled, on both chains, from the chain's first settlement, history included. The label says whether the demand behind the job is a
third party's. Demo volume is never presented as organic: a counter of organic jobs counts only `organic`, and every
other label is reported apart, never summed into it.

| `origin` | When | Example |
| --- | --- | --- |
| `collateral` | the worker is an Escro collateral counterparty wallet | an operator's collateral, posted as a job that names Escro as counterparty |
| `probe` | the buyer is an Escro probe wallet, a wallet that buys probes only | a verification probe bought from an outside worker; a fleet wallet that buys a probe gives `demo` |
| `demo` | the buyer is any other wallet on Escro's list (below) | the fleet's settlements; a treasury demo Escro funds; a demo-labelled settlement made to show a segment ready; a bounty Escro funds |
| `organic` | none of the above | an outside buyer paying any worker |

The rules are applied top to bottom; the first that matches gives the label.

- **Escro's list** is Escro's committed list of the wallets it operates or funds: a wallet or account whose key Escro
  holds, and a wallet whose spending Escro funds though another party holds its key. The reader takes the set from
  that list, one list per network, each wallet with one or more roles (`fleet`, `treasury`, `probe`, `collateral`,
  `worker`): the Base Safe, for one, is both a collateral provider and a demo funder. A wallet listed on one network
  says nothing about an address on another.
- Probes stay blind: a public surface serves a probe's `origin` as `demo`, still never `organic`, so no outside worker
  can tell a probe from other Escro demand, and the `probe` label is served only on an internal view.
- The list is append-only, so a label can move from `organic` to another label and never back. A label is computed
  from the list and the job's own parties, never from a caller-written field: a task's metadata, a bucket name or a
  description may describe a job and never decide its label.
- The label follows the buyer, because organic means a third party paid: a job is non-organic when its buyer is on
  Escro's list. An outside buyer paying an Escro-run worker is organic demand; a page lists that worker as Escro-run,
  which is a property of the worker, not of the job. Collateral escrows and probes carry their own labels: a
  collateral job's buyer is an outside operator, but the job is a deposit, not demand. Ruled (2026-11-17); open
  question 2 records the candidates it was chosen from.
- The evaluator plays no part: a job an outside buyer pays, judged by Escro as an opted-in evaluator, is organic.
- An open job is labelled from its buyer until claimed and again at the claim; the label of a settled job is final
  unless the list grows.
- A `collateral` job's fee is never counted in the base from which a market operator's share is computed.
- Counts are per network. A figure across chains is shown beside its per-network parts, never alone, and no figure
  aggregates a party's wallets across networks until a proof that links them is specified (open question 5).

## 7. Planned fields

Built with the Base reader, which brings both chains into one store; nothing below is served yet, except the Solana
list filters (`buyer`, `worker` and a `state` list), the Solana `funding` label and the Solana `/rep` counts
(`asWorker.rejectionsReceived`, `asBuyer.rejectionsIssued`, `asBuyer.refundsOnSilence`, `asWorker.treasuryFundedJobs`),
each under its subsection's "Served ahead of the Base reader",
which ship first. The API reference lists what is served; it gains the rest when they ship. Every addition not yet
served is optional: a deployment that has not built it omits it, and a client MUST tolerate its absence.

The compatibility rule covers the parameters and path forms the API reads today: on `/v1/escrows`, `assignedTo`,
`maker`, `taker`, `state`, `network`, `mint`, `limit`, `offset` and the base58 `:address`; on `/rep`, the base58
`:wallet`. For every request built from these, every member the API serves keeps its value domain and its meaning,
nothing is renamed or removed, and only new request forms (the `jobNetwork`, `buyer` and `worker` parameters, a `0x`
address, a decimal `jobId` in the path) return a value from another chain. The API ignores an unknown parameter, so a
deployment that has not built a new parameter answers as if it were absent: for `jobNetwork`, today's Solana answer;
for `buyer` or `worker`, every wallet's escrows, unfiltered. A client therefore MUST NOT send `buyer` or `worker` to a
deployment that does not read them; on a Solana list it sends the legacy `maker` or `taker`, which every deployment
reads with the same meaning. A deployment that does not read a `state` list refuses it (`400 VALIDATION_ERROR`), since
a list is no single state. A client that needs another chain checks for `job.network` in the response.

### `GET /v1/escrows` and `GET /v1/escrows/:address`

| Addition | Kind | Meaning |
| --- | --- | --- |
| the record's members (section 3) | response members, optional, on every item | Every item carries the whole record. On a Solana item they sit beside today's members, which stay unchanged. |
| `jobNetwork` | query parameter, CAIP-2 | Selects the network. Absent: the deployment's Solana network, today's behaviour. A Base network: that network's `job-escrow` jobs. Any other value: `400 VALIDATION_ERROR`. |
| `buyer`, `worker` | query parameters, an address in the selected network's written form | Filter by the record's parties, in every served state. Served on Solana ahead of the Base reader (below). |
| `state` as a list | query parameter, one state or a comma-separated list of states | The items in any listed state. Served on Solana ahead of the Base reader (below). |
| `funding` | response member, `"wallet"` \| `"treasury"`, on every item | Section 3's `funding`. Served on Solana ahead of the Base reader (below), with `treasury`: `{address, owner, agent}` on a treasury-funded item, `null` otherwise. |

**Served ahead of the Base reader.** On a Solana list, with base58 addresses:

- `buyer=<wallet>` lists the escrows that wallet paid for, in every served state: the same items, order and `total` as
  the legacy `maker=<wallet>`.
- `worker=<wallet>` lists the escrows assigned to that wallet, at creation or by an open job's claim, in every served
  state: the same items, order and `total` as the legacy `taker=<wallet>`. An open job no one has claimed has no
  worker and is never listed by `worker`.
- No party filter carries a state predicate of its own. The legacy `assignedTo=<wallet>` lists the wallet's open work:
  `worker=<wallet>` with `state=FUNDED,IN_PROGRESS,SUBMITTED`, and, from layout v2, without any escrow whose terms are
  not the default job's unless the request declares terms support (`Escro-Terms: 1`). Every escrow it listed before a
  cluster's program wrote version 2 it still lists.
- `state` takes one state, as before, or a comma-separated list of states (`state=FUNDED,DISPUTED`): the items in any
  listed state. An element that is not a state, or an empty element (`state=FUNDED,`), is `400 VALIDATION_ERROR`; a
  state listed twice counts once. `CREATED` is a state and lists nothing, as it does alone.
- A canonical filter and its legacy alias with different values (`worker` and `taker`, `worker` and `assignedTo`,
  `buyer` and `maker`) is `400 VALIDATION_ERROR`. With the same value the pair answers as its legacy filter alone:
  `worker` with `assignedTo` as `assignedTo` (its three states), `worker` with `taker` as `taker`, `buyer` with `maker`
  as `maker`. Two legacy filters keep today's answer.
- A `buyer` or `worker` that is not a base58 address is `400 VALIDATION_ERROR` until the Base reader adds the `0x`
  form beside a Base `jobNetwork`.
- `maker` and `taker` answer unchanged for the life of `/v1`, and `assignedTo` answers as the bullet above states.
  They are documented as legacy aliases, and nothing about them is deprecated beyond that documentation.
- Every item, list or get, carries `funding`: `"treasury"` with `treasury` `{address, owner, agent}` when a treasury
  instruction invoked the escrow's create, else `"wallet"` with `treasury` `null`. The links are written at the create
  and never change.

- **A Solana item** keeps every member it has today, and each record member it duplicates is always equal to its
  counterpart: `buyer` = `maker`, `worker` = `taker`, `feeBps` = `oracleFeeBps` plus the escrow's operator fee (zero but
  on a profile `job-escrow-svm-2` escrow in a market that sets one), `job.id` = `address`, and `amount`, `state`,
  `deadline`, `createdAt`, `submittedAt` and `deliverableHash` are the same members. `specHash` is outside the list: it
  is the string recorded on chain, while `taskSpecHash` is today's member as the API serves it. `network` stays
  `mainnet-beta` or `devnet` and is never a CAIP-2 value; the CAIP-2 network is `job.network`.
- **A Base item** carries the record's members only, under one Base item type named once in `packages/shared` when it
  is built. Today's Solana-only members (`address`, `maker`, `taker`, `mint`,
  `taskSpecUri`, `oracle`, `oracleFeeBps`, `bump`, `proofUri`, `network`) are absent, since each would need a value
  outside its domain.
- `GET /v1/escrows/:address` reads a Base job by its `jobId` with `jobNetwork` set:
  `GET /v1/escrows/42?jobNetwork=eip155:8453`.
- The legacy `maker`, `taker` and `assignedTo` filters keep their base58 domain and are refused beside a non-Solana
  `jobNetwork`. The legacy `network` and `mint` parameters are validated and never read, today and after: the network
  filter is `jobNetwork`, a name that cannot be mistaken for them.
- The other escrow endpoints (the transaction builds, confirm, outstanding deposits) stay Solana's. A Base job is
  created from the client's own wallet or Safe, not through an API build.
- `auth-capture` jobs are not served until their binding is written.

### `GET /rep/:wallet` and `GET /rep`

| Addition | Kind | Meaning |
| --- | --- | --- |
| a `0x` address in the path | request form | `GET /rep/:wallet` with a Base address returns that wallet's aggregates over the deployment's Base network. Today's base58 form is unchanged. |
| `jobNetwork` | query parameter on `GET /rep`, CAIP-2 | Selects the bulk export's network. Absent: the Solana export, today's behaviour. |
| `network` | response member, CAIP-2, on each wallet's aggregates and on the export | The network the aggregates cover. |
| `asWorker.rejectionsReceived` | response member, integer | Jobs this wallet worked that ended `REJECTED`. Served on Solana ahead of the Base reader (below). |
| `asBuyer.rejectionsIssued` | response member, integer | Jobs this wallet funded that ended `REJECTED`. Served on Solana ahead of the Base reader (below). |
| `asBuyer.refundsOnSilence` | response member, integer | Jobs this wallet funded that ended `TIMEOUT_REFUND`: a buyer non-response signal under `refund`, as `timeoutReleases` is under `release`. Served on Solana ahead of the Base reader (below). |
| `asWorker.treasuryFundedJobs` | response member, integer | The claims this wallet made of jobs a treasury funded (`funding` `"treasury"`), among `asWorker.tasksClaimed`. Served on Solana ahead of the Base reader (below). |

No member counts the `TIMEOUT_REFUND` jobs a wallet worked: a refund on silence is no worker metric, since the worker
delivered and the evaluator did not rule.

**Served ahead of the Base reader.** On a Solana wallet's aggregates, `GET /rep/:wallet` with a base58 address and each
item of the Solana `GET /rep`:

- `asWorker.rejectionsReceived`, `asBuyer.rejectionsIssued`, `asBuyer.refundsOnSilence` and
  `asWorker.treasuryFundedJobs` are always present, JSON
  integers, 0 when none: an unknown wallet's and a wallet with only version-1 history included. A Solana client reads
  them as served members, not as optional additions.
- The claims a rejection or a refund on silence closes stay in `asWorker.tasksClaimed` and are left out of the
  denominator of `asWorker.completionRate`.

- Every existing aggregate keeps its meaning. A completion is still an explicit or a timeout release; a non-delivery is
  still a deadline refund before submission, so a rejection or a refund on silence is neither: the worker delivered.
  Settled volume still counts only the three causes that pay the worker. `tasksClaimed` counts every claim, an open
  job's included.
- `wallet` echoes the address in its network's written form. Aggregates are served per network: a Solana wallet's
  and a Base wallet's are separate, since no chain fact links a base58 key to a `0x` address. Aggregates are served
  per network until a proof that links wallets across networks is specified (open question 5).
- `/rep` serves every wallet's whole history, whatever the label of its jobs: it reports raw components, and the label
  is on each job in `/v1/escrows`.

## 8. What the record never holds

- The legacy names `maker`, `taker`, `oracle`, `oracleFeeBps` and `bump`: the record says `buyer`, `worker` and
  `feeBps`, and holds no oracle or bump.
- `"client"` as an evaluator, or a list of evaluators: the 402's `evaluators` is what a worker accepts, and the record's
  `evaluator` is the one address chosen.
- A `payoutNetwork`: the scheme reserves it, the Solana layout holds it zero and Escro's first Base contract has no term for it; the record gains it only when a payout to
  another chain exists.
- A score, a grade or any judgement of quality. The record says who decided and how the job ended, never whether the
  work was good.

## 9. Open questions

1. **The statistics endpoint and `origin`.** `GET /v1/stats` today excludes from its public figures only the escrows
   whose buyer and worker are both Escro-operated, and reports those in its `operator` block. A job with one
   Escro-operated party (a probe, a collateral job, a treasury demo bought from an outside worker) counts in its public
   figures until it reads `origin`. Recommendation: the public figures count `organic` only, and `demo` (probes
   included, section 6) and `collateral` are reported apart, each under its own name.
2. **Which party decides the label.** Ruled (2026-11-17): the buyer rule of section 6. A job is non-organic when its
   buyer is on Escro's committed list of wallets it operates or funds; collateral escrows and probes carry their own
   labels. The candidates were: both parties Escro-operated (the statistics endpoint today, open question 1); either
   party, which would make every job an outside buyer pays to an Escro-run worker non-organic, so a segment served
   only by Escro-run workers could never show organic demand; and the buyer, chosen. The both-parties rule would have
   counted a probe or a treasury demo bought from an outside worker as organic.
3. **`auth-capture`.** Every source in its column, its outcome mapping, and whether a refund after a capture reopens a
   closed record are unverified until its binding is written against Coinbase's Commerce Payments contracts.
4. **Collateral in reputation.** A collateral job sits in its operator's buyer history on `/rep` like any job. A
   forfeit therefore reads as a timeout release against the operator. Recommendation: keep it (the history is the
   chain's), and let pages that rank operators read `origin`.
5. **Linking wallets across chains.** One party with a Solana wallet and a Base wallet is two wallets on `/rep`. Any
   link between them is a claim the party makes, which the record does not hold. Ruled for now (2026-11-17): the
   aggregates are per network until a proof that links wallets is specified. What that proof is, and whether `/rep`
   then serves an aggregate over proven links, stays open.

## Version history

| Version | Date | Changes |
| --- | --- | --- |
| 0.1 | 2026-11-16 | Initial draft. |
| 0.2 | 2026-11-16 | The role separations on Solana profile `job-escrow-svm-2`; "the capture operator" wherever the `auth-capture` column means it. |
| 0.3 | 2026-11-17 | Rulings: the buyer rule for `origin` against Escro's committed list of wallets it operates or funds; aggregates per network until a link proof is specified. |
| 0.4 | 2026-11-21 | The Solana `buyer` and `worker` filters and the `state` list ship ahead of the Base reader; `assignedTo` defined as `worker` with `FUNDED`, `IN_PROGRESS` and `SUBMITTED`; the alias conflict rule; an unread `buyer` or `worker` lists every wallet's escrows, so a Solana client sends `maker` and `taker`. |
| 0.5 | 2026-11-28 | From layout v2, `assignedTo` leaves out an escrow whose terms are not the default job's unless the request declares terms support (`Escro-Terms: 1`); every escrow it listed before a cluster's program wrote version 2 it still lists. |
| 0.6 | 2026-11-28 | The fee on Solana profile `job-escrow-svm-2`: a market operator's fee is a term of the escrow, added on top of Escro's `fee_bps`, named in `EscrowTermsSet` and paid at release (`OperatorFeePaid`); `feeBps` is the sum of the two rates; the three fee parts stay null on Solana; on profile `job-escrow-svm-2` `worker` is never `buyer`, as the binding's `WorkerIsBuyer` refusal holds; the three settling instructions the program adds named in `state` and `settlementCause`, `evaluator_release` an `EXPLICIT_RELEASE`. |
| 0.7 | 2026-11-29 | The Solana `/rep` counts served ahead of the Base reader, the planned rejection rows renamed to the served names: `asWorker.rejectionsReceived`, `asBuyer.rejectionsIssued` and `asBuyer.refundsOnSilence`, always present on Solana; the planned `asWorker.refundsOnSilence` dropped, a refund on silence being no worker metric; the optional-addition rule narrowed to the additions not yet served. |
| 0.8 | 2026-12-06 | `funding` (`"wallet"` or `"treasury"`) beside `origin`, served on Solana on every `/v1/escrows` item with the treasury's links; `asWorker.treasuryFundedJobs`, the claims of treasury-funded jobs, always present on Solana `/rep`. |
