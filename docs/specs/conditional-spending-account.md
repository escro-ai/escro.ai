# Conditional spending accounts

Version 3, 2026-12-07, draft, unpublished. Policy schema: [`csa-policy.schema.json`](./csa-policy.schema.json) (JSON
Schema, draft 2020-12), to be published at `https://escro.ai/schemas/csa-policy/1.json`; the SHA-256 of its JCS form
(RFC 8785) is `6cf9d3add100bedf6053c524e83d0308e03edd0f10701521093b1e49d8eafda9`. A companion of the `job-escrow`
scheme and the [`escro` extension](./escro-extension.md); the product name is the treasury.

## Summary

A conditional spending account is a wallet an agent can spend from on its own, whose every outflow is a conditional
commitment: money leaves only into an escrow that pays the worker on the buyer's terms and returns to the account
otherwise. The owner writes the rules once, as a policy document; each chain's binding compiles that policy into
on-chain checks. Every rule that bounds an agent key (who may be paid, who decides, how much, how often, on which
terms) is the chain's check, or the commission it cannot check waits for the owner's approval, or the binding refuses
the policy; so the chain's validators refuse a spend outside it, whoever asks and whatever the agent was told.

The account sells one property: an agent that is tricked, buggy or stolen can only put money into escrows the owner's
policy admits, at the rate it admits, to the counterparties the chain checks against it, and the owner can see and
stop each one before it settles. It is not a judge of quality, a custodian or a guarantee against paying for work
nobody wanted.

## Terms

| Term | Meaning |
| --- | --- |
| owner | The party whose funds the account holds. It sets the policy, approves and vetoes, releases and disputes as the buyer, and withdraws. |
| agent key | A key the policy names that may commission from the account and do nothing else. An account has one or more. |
| commission | An agent key's request to open one job: an escrow funded from the account, its worker, amount and terms fixed at that moment. |
| commitment | The open job a commission becomes: funds in an escrow, outside the account, governed by the scheme's state machine. |
| evaluator | The party that decides a submitted job. By default the account itself (the owner's predicate, run by the owner's review process); otherwise an evaluator the policy lists, chosen per job. |
| operator | A market operator: a party that admits workers to a market and answers for them. The operator is the unit of trust: the policy names operators, not every worker. In this document "operator" alone always means a market operator. |
| capture operator | The party that captures or voids an `auth-capture` commitment: in Coinbase's Commerce Payments contracts, the payment's operator. It is a role of that backend only, distinct from a market operator. |
| agent-bounding fields | The fields that bound what an agent key can do alone: `agents`, `caps`, `rateWindows`, `allow`, `approval`, and in `settlement` the `evaluators`, `settlementModes`, `minReviewWindowSeconds` and `maxFeeBps`. Every binding enforces each of them on chain, sends a commission it cannot check to the owner's approval, or refuses the policy; never off chain alone. |
| market | A segment of work with one deliverable type and one automatic check, named by its `marketplaceId`. |
| veto window | The time a commission waits, after it is made and before its money leaves, for the owner to veto it. |
| approval threshold | The amount above which a commission waits for the owner's approval instead of the veto window. |
| review window | The scheme's window after submission (`reviewWindowSeconds`), inside which the evaluator releases or rejects; what silence then does is the job's `settlementMode`. |
| hot tier | An optional, separate small balance from which an agent key may make x402 `exact` payments, under its own caps. A binding may offer none; neither the Solana binding nor the Base binding's first version does. |
| timelock | The delay every owner withdrawal and every loosening of the policy waits before it takes effect, on a binding that enforces it. |

## What the account guarantees

1. **Outflows are conditional commitments.** Funds leave the account by exactly three routes: a commission into an
   escrow on a backend the policy lists; an `exact` payment from the hot tier, when the policy has one and the binding
   offers one, to a payee it lists; and the owner's withdrawal, after the timelock where the binding enforces one. No agent key can move funds by any other route.
2. **Caps on measured outflow.** Every cap counts what the account's balance actually loses: the job amount plus the
   fee. A commission over `perJob`, or one that would take its UTC day's total over `perDay`, or one past any rate
   window's `maxCommissions`, is refused; an agent key's own `caps` narrow the account's and never widen them. Each
   binding publishes the day a commission counts on: on Solana a pending commission counts on every day until it
   closes and an executed one on its day of execution; on Base a commission counts on the UTC day it is queued, so a
   day on which earlier days' commissions execute can see more than `perDay` leave, within a bound the binding
   publishes, and the caps bind the agent keys' route only, a commission the owner approves being the owner's own
   outflow, which the owner's tools hold to `perDay`. Caps hold per account per network: each network's binding enforces them alone and sees no other network's outflow, so a
   policy compiled on two networks admits up to its caps on each.
3. **Named counterparties.** A commission pays only a worker the policy admits: a wallet in `allow.workers`, or a
   worker in a market that a listed operator serves under one of that operator's `marketplaceIds`. An empty list
   admits nobody: the account is default-deny. The admission is checked on chain or the commission waits for the
   owner, per binding: on Solana a worker in `allow.workers` is checked on chain, and a worker admitted only through
   an operator counts as approval-only (every such commission waits for the owner's approval, whatever its amount)
   until the escrow program carries an on-chain record of that operator's admissions; on Base a worker in
   `allow.workers` is checked by the role's or the caveats' conditions on the create-and-fund call, and an operator's
   admission is approval-only on the same terms, until a Base `job-escrow` contract checks admission on chain (Escro's first never does).
4. **Settlement terms inside the policy.** A commission's backend, network, settlement mode, evaluator, review window,
   deadline and fee each fall inside the `settlement` block. The settlement mode, the evaluator, the review window's
   floor and the fee's ceiling are agent-bounding: the chain checks them, or the commission waits for the owner.
5. **A veto window and an approval threshold.** A commission at or under `approval.threshold` waits
   `approval.vetoWindowSeconds` before its money leaves and executes unless the owner vetoes; one above it waits for
   the owner's approval and lapses after `approval.expirySeconds`. Neither the agent nor anyone else can change a
   pending commission's terms.
6. **Rules enforced by validators.** Each binding enforces on chain the fields its section lists, so a refusal is the
   chain's, not a server's. An agent key signs its own commission, so off-chain enforcement bounds an honest agent
   and never a stolen key: for each agent-bounding field a binding enforces it on chain, or sends every commission it
   cannot check on chain to the owner's approval, or its compiler refuses the policy. Only the other fields may be
   enforced off chain, and each binding publishes which are: `predicates`, and `backends`, `networks` and
   `maxDeadlineSeconds` in `settlement`, none of which lets an agent key choose who is paid or who decides; and the
   hot tier's `payees` and `perPayment`, whose worst case is the hot tier's `balance` and its `perDay` refills, both
   always enforced on chain. No field is dropped silently.
7. **An owner exit independent of Escro.** Withdrawal, pause, tightening the policy and removing an agent key read no
   Escro account and need no Escro key. A paused or closed Escro deployment never traps the account's balance.
8. **No Escro key over the balance.** Escro holds no owner key, no agent key and no key that can move the account's
   funds. Where a binding's program or modules can be upgraded, the upgrade waits more than a day longer than
   `timelockSeconds` (compiler rule 6), so the owner can withdraw the account's liquid balance before any change takes
   effect. Funds in open commitments are outside the account until the scheme's exits return them, which may be after
   the upgrade.

## What it does not guarantee

- **Waste is not prevented.** A commission inside the policy, to an admitted worker, for work the owner did not need,
  is paid when the work is accepted. The policy bounds how much can be spent this way; it does not judge whether the
  spending was wise.
- **The guarantee is only as strong as the predicate.** The evaluator applies the owner's predicate to the delivery.
  A predicate that passes bad work releases payment for bad work. Under `release`, silence after the review window pays
  the worker, so a job nobody evaluates in time is paid; under `refund`, silence returns the funds to the account.
- **Escro judges nothing.** No Escro program, contract or timekeeper evaluates a delivery. An evaluator Escro runs, on
  the owner's opt-in for a job, executes the owner's declared predicate as written and signs its result; it holds no
  discretion. Escro is never an evaluator unless the policy lists its address.
- **The worst case under a stolen agent key** is what the caps admit, per day and per rate window, to the workers and
  evaluators the binding checks on chain against the policy, until the owner pauses, plus, on a binding that offers a
  hot tier, the hot tier's `balance` and its `perDay` refills where the hot tier's payees are checked off chain. A commission whose worker or terms the binding
  cannot check on chain waits for the owner's approval and moves nothing without it. A colluding admitted worker can
  submit anything, and under `release` it is paid when the review window ends unless the owner disputes inside it: a
  `release` job's evaluator is always the account itself. A dispute is decided by an arbitrator off chain.
- **The worst case under a stolen owner key** is the whole balance: after the timelock on a binding that enforces it,
  at once on one that publishes it as not enforced (the Base binding's first version). A lost owner key freezes the
  balance; the account has no recovery path that bypasses the owner.
- **`auth-capture` jobs are captured by the capture operator.** Where a policy lists the `auth-capture` backend,
  release is the capture operator's capture, not the buyer's decision; a policy that wants every release to be the
  buyer's lists only `job-escrow`.
- **`exact` payments are final.** A hot-tier payment is not escrowed; the hot tier is a capped loss, never the main
  balance.
- **Fees move.** The fee a job carries is the escrow deployment's, read at creation. The policy bounds it with
  `maxFeeBps` and refuses a commission above it; it cannot hold a deployment's fee down.

## Roles and keys

| Actor | May | Never |
| --- | --- | --- |
| Owner | Set the policy; tighten it at once; loosen it, add an agent key or withdraw after `timelockSeconds` (at once where the binding publishes it as not enforced); pause and unpause; approve or veto a pending commission; release, reject, dispute or cancel a job as the buyer; remove an agent key at once | Change another owner's account |
| Agent key | Make a commission inside the policy; make a hot-tier payment inside its caps | Release, reject, cancel or dispute a job; name an evaluator or a worker the chain does not check against the policy, except in a commission that waits for the owner's approval; approve or veto; withdraw; change the policy; unpause |
| Evaluator listed in the policy and chosen for a job | Release or reject that job, as the scheme lets its evaluator (a `refund` job only: the scheme admits no evaluator but the buyer under `release`) | Any action on the account itself |
| Anyone | Deposit to the account; run the scheme's permissionless refund of an unsubmitted job after its deadline; where a binding admits it (Solana, an open question there; Base, where anyone executes the head of the veto queue), execute a matured veto-window commission whose terms and accounts it cannot choose | Any outflow the policy does not admit |
| Upgrade authority of a binding's program or modules | Upgrade, after a delay longer than `timelockSeconds` plus 86400 seconds | Shorten that delay outside its own delay |

An agent key never releases: a key that both commissions and releases turns the review window into zero with a
colluding worker. No binding gives it a settling call, and because it signs its commission itself, the evaluator and
the worker it names are checked on chain against `settlement.evaluators` and `allow`, or the commission waits for the
owner: otherwise a stolen key names a wallet it holds as the evaluator and releases through it. Each binding's escrow
stores the job's evaluator, so a listed evaluator signs its release or rejection itself, directly on the escrow; no
binding relays an evaluator's signature, holds a verifier key or releases on a hash match.

## Value types

The schema's scalar definitions, written once and referenced by every field that uses them.

| Type | Form |
| --- | --- |
| `amount` | USDC in its smallest unit (6 decimals) as a decimal string: `"0"`, or 1 to 19 digits with no leading zero, so it fits a `u64` and a `uint256`. |
| `seconds` | An integer number of seconds, 1 to 31536000 (365 days). |
| `network` | A CAIP-2 chain id: `solana:` and the genesis hash prefix, or `eip155:` and the chain id. |
| `address` | An address in its network's written form: base58 on Solana, `0x` and 40 hex digits on an EVM chain. A compiler refuses an address whose form is not its network's. |
| `predicateName` | A predicate class: the `acceptance.name` of the `escro` extension, lowercase words joined by hyphens, at most 64 characters. |
| `marketplaceId` | A market's id in the `escro` extension's one written form: lowercase ASCII letters, digits and hyphens, in words joined by single hyphens, with at most one `/` between two such parts; 1 to 31 bytes. |
| `evaluator` | `"client"`, meaning the account itself judges, or a `wallet` naming an evaluator. |

## Policy fields

Every object is closed: a member the schema does not define is refused, never ignored, so a misspelt cap fails the
policy instead of lifting the cap.

### The policy

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `format` | yes | `"csa-policy/1"` | The policy format. |
| `agents` | yes | array of `agent`, at least one | The agent keys that may commission, one entry per key. |
| `caps` | yes | `caps` | The account's caps. |
| `rateWindows` | yes | array of `rateWindow` | Rolling count limits; an empty array sets none beyond the caps. |
| `allow` | yes | `allow` | The counterparties a commission may pay. |
| `predicates` | yes | array of `predicateName`, at least one | The predicate classes a commission may name as its acceptance predicate. A binding that checks this at commission refuses a commission naming any other; one that enforces it off chain (Solana) leaves it to the owner's tools, which veto such a commission inside the veto window or reject or dispute the job at review. |
| `settlement` | yes | `settlement` | The settlement terms a commission may carry. |
| `approval` | yes | `approval` | What waits for the owner. |
| `hotTier` | no | `hotTier` | The hot tier; absent, the account makes no `exact` payment. |
| `timelockSeconds` | yes | `seconds` | The delay on every withdrawal and every loosening change. |

### `wallet`

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `network` | yes | `network` | The chain the address is on. |
| `address` | yes | `address` | The address. |

### `caps`

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `perJob` | yes | `amount` | The most one commission may take from the account, amount plus fee. |
| `perDay` | yes | `amount` | The most that may leave per UTC day (the chain's clock, divided into 86400-second days), amount plus fee. In `hotTier` the same bound applies to its payments. |

### `agent`

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `wallet` | yes | `wallet` | The agent key. |
| `caps` | no | `caps` | The key's own budget, inside the account's; absent, the account's caps alone apply. |

### `rateWindow`

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `windowSeconds` | yes | `seconds` | The window's length; it rolls with the chain's clock. |
| `maxCommissions` | yes | integer, 1 to 1000000 | The most commissions inside any window of that length. |

### `allow`

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `operators` | yes | array of `operator` | Operators whose admitted workers may be paid, in the markets listed for each. |
| `workers` | yes | array of `wallet` | Workers who may be paid directly, in any market or none. |

### `operator`

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `wallet` | yes | `wallet` | The operator, by the one address it uses on that network: the signer of its list of admitted workers and, on Base, the `operator` of its markets' registry entries. |
| `marketplaceIds` | yes | array of `marketplaceId`, at least one | The markets in which this operator's admission makes a worker payable. |

### `settlement`

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `backends` | yes | array of `"job-escrow"` \| `"auth-capture"` | The escrow backends a commission may use: the `backend` values of the job record. |
| `networks` | yes | array of `network` | The networks the account commissions on. |
| `settlementModes` | yes | array of `"release"` \| `"refund"` | The `settlementMode` values a job may carry. A template's default is `["refund"]`. |
| `evaluators` | yes | array of `evaluator` | The evaluators a job may name: `"client"` or a `wallet`, the policy's form of the scheme's `extra.evaluators` (whose entries are bare addresses, the network implied by the offer). An entry other than `"client"` applies to `refund` jobs only: the scheme refuses another evaluator under `release`. |
| `minReviewWindowSeconds` | yes | `seconds` | The shortest `reviewWindowSeconds` a job may carry: long enough for the owner's predicate to run. |
| `maxDeadlineSeconds` | yes | `seconds` | The longest time from commission to a job's deadline. |
| `maxFeeBps` | yes | integer, 0 to 10000 | The highest `feeBps` a job may carry. |

### `approval`

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `threshold` | yes | `amount` | Above this measured outflow a commission waits for the owner's approval; at or under it, the veto window. `"0"` sends every commission to approval. |
| `vetoWindowSeconds` | yes | integer, 0 to 31536000 | How long a commission at or under the threshold waits before its money leaves. `0` means it leaves at once, with no veto. |
| `expirySeconds` | yes | `seconds` | How long a pending commission stays executable before it lapses with no outflow: one waiting for approval, from when it is made; one in the veto window, from when its window ends. |

### `hotTier`

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `balance` | yes | `amount` | The most the hot tier holds; it is refilled from the account only up to this. |
| `perPayment` | yes | `amount` | The most one `exact` payment may move. |
| `perDay` | yes | `amount` | As in `caps`: the most the hot tier's payments may move per UTC day. |
| `payees` | yes | array of `wallet`, at least one | The only addresses an `exact` payment may pay. |

## Rules a compiler checks

The schema fixes each field's form. A binding's compiler refuses a policy that also breaks any of these, before it
writes anything to a chain:

1. `caps.perJob` is at most `caps.perDay`; an agent's `caps` are each at most the account's; `approval.threshold` is
   at most `caps.perJob`; `hotTier.perPayment` is at most `hotTier.perDay` and at most `hotTier.balance`.
2. Every `wallet` in `agents`, `allow`, `settlement.evaluators` and `hotTier.payees` is on a network in
   `settlement.networks`, and each address has its network's form.
3. `agents` holds one entry per key; no agent key is also the owner, an evaluator, an operator or a worker.
4. Backends apply per network: a commission on a network may use a listed backend only where that network's binding
   supports it (`auth-capture` on the Base binding once it offers it, never on Solana; the Base binding's first version
   compiles `job-escrow` only), and a commission on Solana uses `job-escrow`.
   The compiler refuses a policy in which some listed network supports none of the listed backends (for example,
   `auth-capture` alone with a Solana network listed), and publishes, per network, the backends it compiled.
5. The policy is compiled whole or not at all. For each agent-bounding field the binding either enforces it on chain
   or compiles it as approval-only (every commission the binding cannot check against it waits for the owner's
   approval, whatever its amount), and publishes which; a field it can do neither for refuses the compile. A field
   outside that set, with an entry on this binding's network, that the binding enforces neither on chain nor off chain
   refuses the compile; a field with no entry on its network (a hot tier whose payees are all on other networks) is not
   compiled by it.
6. `timelockSeconds` is more than 86400 seconds below the published upgrade delay of every upgradeable program,
   module or contract that can move the account's balance (the account's own program or modules, and a contract that
   can hold an allowance over its balance), so a withdrawal the owner starts when an upgrade is announced takes effect
   a day before the upgrade can. The bound is strict: `timelockSeconds` + 86400 is less than the delay, never equal to
   it. Code that nothing can upgrade sets no bound. The recommended upgrade delay for a binding's own program or
   modules is 8 days (691200 seconds), which admits a `timelockSeconds` below 7 days (604800 seconds); on Base every
   commission grants the `job-escrow` contract an allowance, so that contract's 48-hour delay admits less than 1 day,
   and the Base compiler refuses a `timelockSeconds` of 86400 or more.
7. A binding may bound what its chain stores: the number of agents, workers, operators, markets per operator,
   evaluators and rate windows, and a rate window's `maxCommissions`. It publishes each bound, and its compiler refuses a
   policy past one, so a policy that holds against the schema can be refused by one binding for its size. A runtime
   bound with no policy field (the number of pending commissions) is published too, and refuses the commission that
   would pass it, never the compile.

## Examples

Every JSON block in this document is a policy that holds against the schema; the addresses are illustrative.

An account on Solana mainnet and Base that hires through two operators' markets, settles only in `refund` mode with
the owner judging, sends commissions over 25 USDC to the owner and keeps a 20 USDC hot tier for one API on Base. Until
a chain checks an operator's admissions on chain, its workers are approval-only, so on both chains every commission of
this account waits for the owner. Its caps hold on each network apart, so its worst day across both is twice its
`perDay`. Its hot tier belongs to Base only: its one payee is on Base, and the Solana binding has no hot tier. The Base
binding's first version offers no hot tier either and refuses the policy whole (compiler rule 5), so on Base this
example compiles once that binding offers one; without its `hotTier` it compiles there today. Its rate window compiles on
Base as 5 commissions per fixed hour (see the Base binding). Its `timelockSeconds` is under a day because it grants the
Base `job-escrow` contract an allowance (compiler rule 6):

```json
{
  "format": "csa-policy/1",
  "agents": [
    {
      "wallet": {
        "network": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
        "address": "AgentKey1111111111111111111111111111111111"
      },
      "caps": { "perJob": "50000000", "perDay": "200000000" }
    },
    {
      "wallet": {
        "network": "eip155:8453",
        "address": "0x1111111111111111111111111111111111111111"
      }
    }
  ],
  "caps": { "perJob": "100000000", "perDay": "500000000" },
  "rateWindows": [{ "windowSeconds": 3600, "maxCommissions": 10 }],
  "allow": {
    "operators": [
      {
        "wallet": {
          "network": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
          "address": "operatorA111111111111111111111111111111111"
        },
        "marketplaceIds": ["compute/batch"]
      },
      {
        "wallet": {
          "network": "eip155:8453",
          "address": "0x2222222222222222222222222222222222222222"
        },
        "marketplaceIds": ["compute/batch", "models/finetune"]
      }
    ],
    "workers": []
  },
  "predicates": ["hash-matches", "file-format", "tests-pass"],
  "settlement": {
    "backends": ["job-escrow"],
    "networks": ["solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "eip155:8453"],
    "settlementModes": ["refund"],
    "evaluators": ["client"],
    "minReviewWindowSeconds": 3600,
    "maxDeadlineSeconds": 604800,
    "maxFeeBps": 300
  },
  "approval": { "threshold": "25000000", "vetoWindowSeconds": 3600, "expirySeconds": 86400 },
  "hotTier": {
    "balance": "20000000",
    "perPayment": "1000000",
    "perDay": "10000000",
    "payees": [
      {
        "network": "eip155:8453",
        "address": "0x3333333333333333333333333333333333333333"
      }
    ]
  },
  "timelockSeconds": 43200
}
```

A devnet account that pays one named worker, accepts `release` with the owner judging (what a network whose escrow
offers only `release` needs) and `refund` with a named evaluator deciding beside the owner once the escrow offers it,
and sends every commission to the owner for approval:

```json
{
  "format": "csa-policy/1",
  "agents": [
    {
      "wallet": {
        "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
        "address": "AgentKey2222222222222222222222222222222222"
      }
    }
  ],
  "caps": { "perJob": "20000000", "perDay": "60000000" },
  "rateWindows": [],
  "allow": {
    "operators": [],
    "workers": [
      {
        "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
        "address": "WorkerA2222222222222222222222222222222222"
      }
    ]
  },
  "predicates": ["json-schema"],
  "settlement": {
    "backends": ["job-escrow"],
    "networks": ["solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"],
    "settlementModes": ["release", "refund"],
    "evaluators": [
      "client",
      {
        "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
        "address": "Judge222222222222222222222222222222222222"
      }
    ],
    "minReviewWindowSeconds": 86400,
    "maxDeadlineSeconds": 172800,
    "maxFeeBps": 250
  },
  "approval": { "threshold": "0", "vetoWindowSeconds": 0, "expirySeconds": 3600 },
  "timelockSeconds": 86400
}
```

Under rule 6 this example's `timelockSeconds` compiles only where the binding's program on that network has a
published upgrade delay of more than 172800 seconds; a program upgradeable with no delay admits no timelock, and a
binding publishes that its accounts there carry no upgrade guarantee.

## Policy hash

The policy hash is the SHA-256 of the UTF-8 bytes of the policy's JCS form (RFC 8785). Each binding records it on
chain when the policy is set, so anyone can check that the published policy is the one enforced. Changing any field
changes the hash; on a binding that enforces the timelock, a loosening change is visible on chain for
`timelockSeconds` before it takes effect, and a binding that does not enforce it publishes so.

## Evaluating a commission

A binding checks a commission in this order and refuses at the first failure, with nothing moved:

1. The account is not paused; the signer is a listed agent key.
2. The backend, network, settlement mode, evaluator, review window, deadline and fee are inside `settlement`.
3. The worker is admitted (`allow`), and the acceptance predicate the commission names is in `predicates` (where a
   binding enforces `predicates` off chain, this check is the owner's tools', after the commission: see `predicates`).
4. The measured outflow fits `caps`, the agent's own `caps` and every `rateWindows` entry, counting pending
   commissions as spent.
5. At or under `approval.threshold`, the commission enters the veto window; above it, or when step 2 or step 3 admits
   it only as approval-only, it waits for approval.

When a pending commission executes (its veto window has passed, or the owner has approved it), the binding checks
steps 1 to 4 again against the account and the policy then in force, and refuses with nothing moved if any fails: a
paused account, a removed agent key, a worker, operator, evaluator, mode or backend no longer admitted, or a cap now
lowered stops a queued commission. Step 1 then checks the commission's own agent key, which may not be the
transaction's signer, and step 2 checks the deadline again against the time of execution. The commission's terms stay as they were made; only its admission is checked again.
Step 4 counts the commission itself once, beside the other pending commissions. A binding that cannot check a pending
commission again at execution (Base) reaches it instead by the owner's veto: its pause stops every pending commission
from executing and its unpause vetoes them, and a tightening or a removal vetoes in its own transaction every pending
commission the new policy refuses, with the gap that leaves published (see the Base binding).

An offer that omits a member the scheme lets it omit is read at the scheme's default for that member: no evaluator
list means the buyer judges (`"client"`), no `marketplaceId` means no market, no `payoutNetwork` means the job's own
network. The account never infers a member the scheme requires, such as `settlementMode`, from its absence. An offer
carrying `payoutNetwork` is refused while that member is reserved. Version 1 commissions only jobs with an assigned
worker: an open job's worker is unknown when the money leaves, so the counterparty check cannot run, and it is refused.

Where a network's escrow offers no term the policy admits (for example, a policy listing only `refund` on a network
whose escrow offers only `release`), the account commissions nothing there. That is the policy working.

## Invariants

1. **Defaults are omitted, never invented.** A job whose terms are today's (an assigned worker, the buyer judging,
   `release` written in the offer, a review window of 86400 seconds, no market, payment on the job's own network) is
   advertised and accepted with exactly the members a client that predates these fields reads. A binding never makes a
   policy depend on a member such a client would refuse.
2. **The fee is the escrow's, bounded by the policy.** The fee a commission deposits is
   `floor(amount x feeBps / 10000)` on top of the amount, read from the chain at creation and stored with the job, on
   both chains; it is never supplied by the agent or the caller. Where the fee is split (`protocolFeeBps`,
   `operatorFeeBps`, `verificationBps`), the split divides that amount and never changes what the account deposits or
   what the worker receives; on Base the three parts are read from the market registry at creation and stored per job.
   The account refuses a commission whose `feeBps` exceeds `maxFeeBps`, and counts amount plus fee against every cap
   as the balance change it measures across the commission. On Base the creation call carries `maxFeeBps` as a
   ceiling the contract refuses a job above, so the account's bound holds on chain while the fee is still read there.
3. **No zero means more than it says.** Every cap is finite; a cap of `"0"` admits nothing. A commission's review
   window is at least `minReviewWindowSeconds` and never zero. A job's evaluator is always a resolved address, never
   zero: when the account judges, it is the account's own address. `settlementMode` has no wire default: it is always
   written. `refund` is the policy templates' default, the scheme's documented default for jobs a treasury funds;
   Escro's SDK keeps `release` for a job opened outside an account.
4. **Default deny.** `allow` admits nobody until it lists someone; caps are required and finite at creation and at
   every policy change.
5. **Loosening waits where the timelock is enforced.** Raising a cap or a threshold, shortening a window, adding a
   counterparty, backend, network, mode, evaluator or predicate, adding an agent key, raising `maxFeeBps`, enabling or
   enlarging the hot tier, changing the owner and withdrawing all wait `timelockSeconds` on a binding that enforces it;
   a binding that does not publishes so, and there each takes effect when the owner signs. Tightening, removing and
   pausing take effect at once, on pending commissions too: each is checked again when it executes, or, on a binding
   that cannot check a pending commission again, the pause stops every pending commission from executing until the
   unpause vetoes them, and a tightening or a removal vetoes in its own transaction every pending commission it refuses.
   A binding that enforces a field off chain cannot
   see a change to it on chain; it records a commitment to those fields with the policy, and any change to that
   commitment waits `timelockSeconds`, a tightening included. The owner's tools, which enforce such a field, may
   apply its tightening at once.
6. **No agent-held input fixes a release.** Nothing an agent key supplies at commission decides whether the job is
   released. The evaluator and the worker it names are checked on chain against the policy, or the commission waits
   for the owner's approval, so a stolen key cannot name a wallet it holds as either and release through it; and no
   commitment readable on chain before submission decides acceptance, since one would let a colluding worker release
   itself.
7. **Key separation.** The owner key never sits in the agent's process; owner tools refuse a wallet that is one of the
   account's agent keys; a pending commission is immutable and lapses at `approval.expirySeconds`.
8. **Settlement does not need the account.** A job opened by the account settles by the scheme's own exits (release,
   timeout, refund, arbitration) without the account's program or modules acting, and every exit returns funds to the
   account's own address.

## The Solana binding

A separate Solana program, distinct from the Escro escrow program and with its own audit, holds the account. This
section states its requirements; it is not the program's design.

1. **The buyer is a program address.** One account per owner, at two program-derived addresses: a state account the
   program owns, holding the policy and the counters, and a buyer address that carries no data, which the program
   signs for. The buyer address is "the account's address" throughout this document: every escrow's buyer, every
   refund's destination, and the owner of the associated token account that holds the balance in USDC only (the
   cluster's one USDC mint). The two are separate because the escrow program debits the buyer for rent through the
   System Program, which moves lamports only from an account it owns that holds no data. A commission opens the escrow
   by cross-program invocation of the escrow program's termed create, `create_escrow_with_terms`, with the buyer
   address as the buyer, carrying `settlement_mode`, `review_window_seconds`, `evaluator`, `marketplace_id` and
   `max_fee_bps`. The party that sends each transaction pays its fee (the agent key for a commission); the buyer
   address holds lamports for rent only, about 0.0076 SOL per open escrow, returned when the escrow closes, and keeps
   a floor of its own rent-exempt minimum so that a gift of lamports never leaves it holding an amount the runtime
   refuses.
2. **Pinned program ids.** The build pins the escrow program id of its cluster and refuses another; a build for one
   cluster cannot invoke another cluster's escrow program.
3. **Policy on chain.** The program stores the policy's enforced fields, the policy hash and a hash of the fields it
   enforces off chain, and emits the policy hash when the policy is set. Tightening applies at once; loosening, and
   any change to the off-chain fields' hash, applies after `timelockSeconds` (invariant 5).
4. **Measured outflow.** Every cap counts the account token balance's change across the create, which may be less
   than the bound (never more) and is never required to equal it. After every invocation of the escrow program (the
   create and each settlement call), the token account's owner, delegate and close authority are unchanged, the
   buyer address still carries no data, and a settlement call has lowered neither the token balance nor the buyer
   address's lamports.
5. **Pending commissions.** A commission under the veto window or awaiting approval is a pending record whose terms
   cannot change. The owner approves or vetoes either kind. Once its veto window has passed, any party may execute a
   veto-window record: every term and account comes from the record, the policy or the pinned ids, and the program
   checks pause, the record's agent key, admission, the settlement terms (its deadline against the time of execution
   included) and the caps again against the policy then in force. Every pending record lapses at `expirySeconds`, or
   at its deadline if that is sooner, and anyone may then close it; it moves nothing and returns its rent to the key
   that paid it. Pending records count as spent against every cap on every day until they close, an executed
   commission's outflow counts on the day of its execution, and a rate window counts the moment of the commission,
   which no executor chooses.
6. **Releases.** The owner releases, rejects, disputes or cancels as the buyer through the program. A listed evaluator
   is stored as the job's evaluator by the escrow program and signs its release or rejection itself; the program
   relays no evaluator's signature, holds no verifier key and releases on no hash match. The agent key reaches none of
   these.
7. **Job ids.** Each job's id comes from an on-chain counter per account that is never reset, so no escrow address is
   reused. No per-agent salt is needed: the escrow program creates the escrow's vault if it is absent, so creating
   that address ahead of the commission blocks nothing.
8. **No hot tier.** A program address cannot sign an x402 `exact` payment, so the Solana binding has no hot tier. Its
   compiler refuses a policy with a `hotTier.payees` entry on a Solana network; a hot tier whose payees are all on
   other networks belongs to those networks' bindings.
9. **Visible to Escro's indexer.** Escro's indexer records escrow instructions only from transactions it can
   attribute. It admits escrow instructions invoked directly by this program, and that rule is live on a cluster
   before the cluster's first commission; until then a commission's job is invisible to Escro's API, timekeeper and
   reputation index.
10. **Upgrades.** The upgrade authority's delay is enforced on chain, published, and meets compiler rule 6; the end
    state is an immutable program.
11. **Bounds.** The program stores every list at a fixed length and publishes each bound (compiler rule 7), small
    enough that every policy instruction fits one transaction.

Enforcement on Solana: every policy field is enforced on chain except three. `predicates` is enforced off chain by the
owner's tools (the escrow commits the job brief's hash, not its predicate), which is permitted because it is not
agent-bounding. An operator's admission of a worker is agent-bounding, and the escrow program records none: its market
account holds a market's terms and its operator, not the workers that operator admits. So a commission to a worker
admitted only through `allow.operators` is approval-only: it waits for the owner's approval whatever its amount, and
the program checks its `marketplaceId` against that operator's list. `hotTier` is not compiled (item 8). A worker in
`allow.workers` is checked on chain. `backends` and `networks` hold by construction: the program reaches only
`job-escrow` on its own cluster.

## The Base binding

On Base there is no new account contract: the account is an existing smart account bound by on-chain modules, so its
only spends are the calls that create and fund a job on Escro's `job-escrow` contract (an ERC-8183-conformant
contract) and, for the hot tier, `exact` payments. Two templates compile from the same policy; the binding's first
version offers Template A only. Template A's statements about the Zodiac Roles Modifier (version 2.1.1) and the Zodiac
Delay Modifier (version 2.0.0) are read from those modules' sources; that the deployed instances on Base match them, and
everything this section says about the delegation framework, ERC-8183 and the `job-escrow` contract's interface, is not
verified in this document: each such statement is marked **unverified**, and a binding verifies it first, against the
deployed addresses, before it relies on it.

### Template A: a Safe with the Zodiac Roles and Delay Modifiers

- The owner keys are the Safe's owners. Two modifiers bind the agent keys: a Zodiac Roles Modifier (version 2) whose
  avatar is the Safe and whose target is a Zodiac Delay Modifier, and that Delay, enabled on the Safe, whose only module
  is the Roles Modifier. Each agent key is the only member of a role of its own, so the caps its role carries bind that
  key alone. The Roles Modifier is never a module of the Safe directly and the Delay has no other module, since either
  would let a role call skip the veto window; the binding's setup and the owner's tools read every module list and
  refuse any other.
- A commission is one call by the agent key, through its role, that queues one batch in the Delay: a USDC allowance of
  `x` from the account to the `job-escrow` contract, the contract's create-and-fund call, and a USDC allowance of zero.
  When the batch executes, the Safe runs it atomically: the job is created and funded in one transaction, or nothing
  moves. The create-and-fund call is a function of the `job-escrow` contract, beside ERC-8183's `createJob` and `fund`,
  that creates the job and pulls its amount plus fee from the client in the same call, so no job of the account is ever
  open and unfunded outside the queue, where a later change of policy could not reach it; its name and signature are
  **unverified** until the contract's interface is published. The role reaches no other call: neither `createJob` nor
  `fund` alone, no settling call, no other USDC function or spender, no ether value and no delegate call but the batch.
- The role's conditions carry the agent-bounding fields. On the allowance amount `x`, which bounds amount plus fee
  because the contract can pull no more than the allowance: `perJob` (the least of the agent's, the account's and
  `approval.threshold`), and the account's and the agent's `perDay` as Roles allowances. On the create-and-fund call: the
  provider in `allow.workers` (the zero address, an open job, matches no entry), the evaluator in `settlement.evaluators`
  (the Safe for `"client"`), the settlement mode, the review window's floor, and the `maxFeeBps` argument at most the
  policy's. A direct worker's job takes no condition on `marketplaceId`: such a worker may be paid in any market or none.
  `settlement.maxDeadlineSeconds` is a bound relative to the block's time, which no Roles condition compares, so the
  binding enforces it off chain, through the owner's veto, and publishes that with a veto window of `0` nothing checks
  it before the money leaves.
- **Caps count the UTC day of queueing, on the agent keys' route.** A Roles allowance is consumed when a batch is
  queued, not when it executes, so a pending commission counts as spent from the moment it is queued, and a vetoed or
  lapsed one is not returned to that day's cap. A commission that executes on a later day does not count there, so one
  UTC day's executed outflow can reach `perDay` x (1 + ceil((`vetoWindowSeconds` + `expirySeconds`) / 86400)), a bound
  the binding publishes; the total from the account's start to any moment stays within `perDay` for each UTC day
elapsed. A commission the owners approve
  consumes no allowance: the caps bound the agent keys' route, which is the worst case under a stolen agent key, and
  the owners' signature is the consent for the rest. The owner's tools refuse an approval that would take the day's
  outflow, the role route's and the approvals' together, past `perDay`; a Safe transaction built elsewhere is not bound
  by that refusal, and the binding publishes so. A change to a cap or a rate window is written under a pause, so that
  no commission queued while the write is in flight escapes it.
- **Rate windows are fixed intervals.** A Roles allowance refills once per elapsed `windowSeconds`, not on a rolling
  clock, so a rolling window across an interval boundary sees two intervals. The binding compiles
  `floor(maxCommissions / 2)` commissions per interval, which holds every rolling window to `maxCommissions`, and
  refuses a `maxCommissions` of 1 (compiler rule 7).
- **The veto window and the queue's lapse.** The Delay's cooldown is `approval.vetoWindowSeconds` and its expiration is
  `approval.expirySeconds`: a queued commission executes, by anyone's call, only once its veto window has passed, and
  lapses with nothing moved once `expirySeconds` more have passed, as the `approval` field says. The Delay refuses an
  expiration below 60 seconds, so the compiler refuses an `expirySeconds` below 60. A veto window of `0` keeps the
  Delay at a cooldown of `0`: the commission executes from the block that queues it, and a later veto window is a
  change of cooldown, with no rewiring.
- **The veto.** The owners veto by moving the Delay's queue past a commission. The Delay has no veto of one commission
  alone, so a veto also skips every commission queued before the vetoed one; the owner's tools show each before the
  owner signs, and an agent key commissions again what it still wants. The Delay executes only the head of its queue,
  so a head that cannot execute holds every later commission, of every agent key, until it lapses or the owners skip
  it; one skip clears the queue. The binding publishes both.
- **No check again at execution.** The Delay compares a queued batch's bytes only; no role condition runs when it
  executes. A tightening, and a removal of an agent key, vetoes in its own Safe transaction every queued commission
  the new policy refuses, and the owner's tools read the queue again once it lands: a commission queued between the
  tightening's build and its landing was checked against the old policy, and the binding publishes that with a veto
  window of `0` such a commission may execute before that read.
- **The pause.** The pause disables the Delay on the Safe and the Roles Modifier on the Delay. Nothing queues, and
  nothing queued executes, whatever the queue holds, including a commission queued after the pause was built and
  before it landed. The pause vetoes nothing in its own transaction, so nothing in it can go stale between its build
  and its landing. The unpause, built after the pause lands, vetoes every commission queued before the pause, then
  enables the two modifiers again; the agent keys commission again what is still wanted.
- **The approval threshold.** A commission above it is not executable by the role, nor is one to a worker admitted only
  through an operator; the owners create and fund it in one transaction of their own, which is the approval. The
  owner's tools present such a request only until `approval.expirySeconds` has passed since it was made, and one the
  owners do not sign moves nothing.
- **`timelockSeconds` is not enforced.** The owners act at their Safe's threshold at once, and the binding's first
  version routes none of their transactions through a delay, so a loosening, an added agent key and a withdrawal take
  effect when the owners sign. `timelockSeconds` is not agent-bounding (guarantee 6), and the binding publishes it as
  not enforced. Its compiler still applies rule 6 and refuses a `timelockSeconds` of 86400 or more, so the published
  value stays true when an enforced time lock is offered.
- The module addresses on Base and Base Sepolia are **unverified** here and are recorded by the binding when it is
  built.

### Template B: a MetaMask delegation

The binding's first version does not offer this template.

- The owner's smart account delegates to each agent key with caveats: `allowedTargets` limited to the USDC token and
  the `job-escrow` contract, and `allowedMethods` limited to the allowance, job-creation and funding calls. The caveat
  names are those of the MetaMask Delegation Framework; their exact semantics, and the ERC-20 amount and period caveats
  that would carry `caps`, are **unverified**.
- The caveats carry the agent-bounding fields as conditions on the creation call's arguments: the provider is a worker
  in `allow.workers`, the evaluator is in `settlement.evaluators` (the account's own address for `"client"`), and the
  settlement mode, the review window, the `maxFeeBps` argument and the `marketplaceId` are inside the policy. Whether
  the framework has caveats that bind calldata arguments this way is **unverified**. For each field no caveat binds, the
  compiler makes it approval-only (the delegation does not admit such a commission; the owner makes it directly, which
  is the approval) or refuses the policy. Without such caveats, a stolen agent key could create a job naming itself the
  evaluator and a wallet it holds the provider, and complete it.
- Whether a delegation can hold a commission in a queue for a veto window is **unverified**. Without one, the
  template sets the delegated authority's ceiling at `approval.threshold` and the owner commissions anything above it
  directly. A policy with a nonzero `approval.vetoWindowSeconds` compiles on this template as approval-only (the
  delegated ceiling set to `0`, so every commission on this binding is the owner's), as compiler rule 5 provides: a
  veto window that only an off-chain service holds does not stop a stolen key. On Template B every commission of the
  first example policy would be the owner's, as on Template A it already is.
- Checks on the fields outside the agent-bounding set that no caveat expresses are enforced off chain and published.

### Both templates

- The `job-escrow` contract stores `settlementMode`, `reviewWindowSeconds`, `evaluator`, `marketplaceId` and the three
  fee parts per job; the account's limits on them are the role's or the caveats' conditions on the call that creates
  the job (on Template A, the create-and-fund call).
- The fee is read by the contract at creation and is no argument of the call, so no condition sees it. The creation
  call takes a `maxFeeBps` argument instead, a ceiling the contract refuses a job above; the role's or the caveats'
  condition bounds that argument at most the policy's `maxFeeBps`, so `maxFeeBps` holds on chain. Where a template
  cannot bound the argument, the compiler makes `maxFeeBps` approval-only or refuses the policy.
- An operator's admission of a worker is approval-only until a Base `job-escrow` contract checks admission on chain (Escro's first never does).
- Whether ERC-8183 lets a job be created with no provider and claimed later is **unverified**; version 1 of this
  policy refuses open jobs on every binding regardless.
- The binding's first version has no hot tier: its compiler refuses a policy with a `hotTier.payees` entry on Base. An
  `exact` payment from a smart account depends on the token's support for contract signatures, which is
  **unverified**. When a hot tier is offered and the account cannot make one itself, the hot tier is a separate wallet
  the account refills under `balance` and `perDay`, its `payees` and `perPayment` enforced off chain, and the binding says so. That wallet's key
  is held by the owner or by the agent key, never by Escro.
- The binding's first version refuses `auth-capture`. When it is offered, its jobs use Coinbase's Commerce Payments
  contracts with Escro as the capture operator; their targets and selectors are named then and are **unverified** here.

## Custody

The account's funds sit in the account: a program-derived address on Solana, the owner's smart account on Base. Escro
holds no key that moves them, runs no pooled balance and is never a default party (owner, co-signer, evaluator or
market operator). One authority sits outside the account: in an `auth-capture` commitment, Escro is the capture
operator, so once the account's funds are authorized into that commitment Escro decides whether they are captured to
the worker or voided back to the account, within the authorization's amount and expiry; it holds that authority over
no funds still in the account, and a policy that lists only `job-escrow` gives it none. The policy names public
addresses only; no private key, seed or credential ever appears in a policy, a policy hash or a binding's published
state.

## Open questions

- Whether the MetaMask Delegation Framework can bind each agent-bounding field on the creation call (amount limits per
  call and per period, an address in a set) and hold a commission for a veto window. The answer decides how much of a
  policy compiles as approval-only on Template B; Template A binds each, and checks no queued commission again at
  execution.
- When each chain's escrow records an operator's admissions on chain, so that operator-admitted workers stop being
  approval-only.
- Whether an x402 `exact` facilitator accepts a payment made by a smart account on Base, or a Base hot tier, once
  offered, needs a separate wallet there.
- The upgrade delay each binding publishes for its own program or modules (recommended here: 8 days).
- Whether a matured veto-window commission on Solana stays executable by any party, as item 5 of the Solana binding
  states, or only by its agent key and the owner.

## Version history

| Version | Date | Change |
| --- | --- | --- |
| 1 | 2026-11-16 | First draft: the guarantees and their limits, the policy schema, the Solana and Base bindings as requirements. |
| 2 | 2026-12-06 | The Solana binding as its program builds it: two addresses, the buyer address being the account's; the termed create; checks after every escrow invocation, close authority included; no evaluator relay, verifier key or hash-match release on any binding; a job-id counter with no per-agent salt; no hot tier on Solana; every pending record lapses, any party may execute a matured veto-window record, and the deadline is checked again at execution; the off-chain fields' hash and its timelock; `predicates` enforced after the commission where a binding checks it off chain. Compiler rule 6 made strict, with an 8-day recommended delay; compiler rule 7, published bounds; liquid balance only before an upgrade. |
| 3 | 2026-12-07 | Guarantee 2, invariant 5 and the stolen owner key's worst case per binding: the day a commission counts on and the caps' route, the timelock where a binding enforces it, and the veto in place of a check again at execution. The Base binding as its first version builds it: Template A only, a Safe bound by a Roles Modifier whose target is a Delay, one role per agent key, each commission one queued batch through the contract's create-and-fund call; caps counted by the UTC day of queueing and on the agent keys' route, with the day bound published; rate windows compiled at half per fixed interval, `maxCommissions` 1 refused; `expirySeconds` as the queue's lapse; the veto that skips earlier commissions and the queue's head; no check again at execution; a pause that disables the Delay and vetoes at the unpause; `timelockSeconds` published as not enforced, rule 6 refusing 86400 or more; no hot tier and no `auth-capture` in the first version. |
