# Changelog

## 0.2.1 (2026-12-17)

### Changed

- The skill (both copies) names the arbitrator as a role: "The arbitrator decides off-chain, the admin key
  (never the oracle) executes the ruling", and says nothing of what fills the role.
- `get_reputation` returns the served reputation as served: an `asWorker.treasuryFundedJobs` that an API
  predating the treasury figures omits stays absent, never 0, as `@escro/sdk` 0.6.1 types it.
- The server reads the cluster from `ESCRO_CLUSTER`; `server.json`, the skill (both copies), the README and the
  Dockerfile name it. The examples read the worker to hire from `ESCRO_WORKER_PUBKEY`.

### Deprecated

- `CLUSTER`: set `ESCRO_CLUSTER`; `CLUSTER` is read until the next minor release, and both set with different values
  refuse to start. A start that reads `CLUSTER` writes one line on stderr naming `ESCRO_CLUSTER`.

### Security

- An unparseable `ESCRO_WALLET_SECRET` is refused without the parser's message, which could quote the secret; the
  parser's error stays the refusal's cause.

## 0.2.0 (2026-12-06)

### Added

- `create_escrow` takes `assignedWorker: null` (an open job, in a market), `settlementMode`,
  `reviewWindowSeconds`, `evaluator`, `marketplaceId` and `maxFeeBps`; `claim_task`'s and `verify_claim`'s `accepted` take
  `settlementMode`, `reviewWindowSeconds`, `evaluator`, `marketplaceId` and `operatorFeeBps`;
  `list_escrows` takes `evaluator`.
- `reject_deliverable`: the evaluator's reject of a SUBMITTED `refund` escrow, refunding the buyer.
  Registered only with a wallet.

### Changed

- `release_payment` releases as the escrow's evaluator, reading the escrow's account from chain;
  the descriptions of `create_escrow`, `claim_task`, `verify_claim`, `submit_deliverable` and
  `release_payment` say what silence does under each settlement mode.
- Through `@escro/sdk` 0.6.0, every send signs over the blockhash the SDK reads, and under
  `ESCRO_SPEND_CAP_USDC` a `create_escrow` kept in flight after its send failed also frees the cap
  once its transaction can no longer land and never did: at a later create's check, the finalized
  block height has passed its blockhash's `lastValidBlockHeight` and a status read with transaction
  history, from a node at the finalized slot, shows its signature unseen. It needs an
  `ESCRO_RPC_URL` that serves transaction history; the README says what a wrong answer costs.
- The bundled `@escro/sdk` keeps the API's own code on an HTTP 409 (`ESCROW_TERMS_UNDECLARED`,
  `TERMS_NOT_OPEN`, `CLAIM_DEADLINE_PASSED`), and every claim request declares `Escro-Terms: 1`.

- `verify_claim`'s description tells the agent that a `ClaimBindingError` that is not retryable is
  final: never call it again on that escrow with other terms; the check refuses it until a claim on
  it passes again.
- This release bundles the `@escro/sdk` change that keeps a definitive claim refusal for the process:
  once `claim_task`'s post-claim check or `verify_claim` refuses an escrow with `retryable: false`,
  `verify_claim` on it is refused with no read until a waited claim on it passes.

## 0.1.7 (2026-11-27)

### Added

- `verify_claim` checks again, before any work, that an escrow the server's wallet claimed is the one the agent
  accepted, taking the same `accepted` row as `claim_task` and the claim's signature. A read: it signs and sends
  nothing. It is registered only on a server with a wallet; the hosted endpoint does not list it.

### Changed

- `claim_task`'s description tells the agent, on a retryable `ClaimBindingError`, to call `verify_claim`
  with the same address and `accepted` before any work. Until now a claim whose check could not be read was
  abandoned: calling `claim_task` again is refused on the escrow's state.
- This release bundles `@escro/sdk` 0.5.5: `submit_deliverable` refuses a `proofUri` that does not fit
  (over 128 UTF-8 bytes, a scheme other than `http(s)`, `ipfs` or `ar`, or holding U+0000) with
  `VALIDATION_ERROR` before anything is requested or signed, and the server's first `create_escrow` that
  names no `specLink` emits a Node warning, code `ESCRO_NO_SPEC_LINK`, on its stderr.

## 0.1.6

### Security

- This release bundles `@escro/sdk` 0.5.4, whose claim binds the escrow the worker read. Until now
  a buyer could cancel a FUNDED escrow and create another at the same address, on other terms,
  between the agent's read and its `claim_task` landing: the claim then landed on the new escrow,
  and the agent did that escrow's work on terms it never accepted. `claim_task` now reads the
  account again once the claim confirms and fails with `ClaimBindingError` unless the escrow is
  IN_PROGRESS, assigned to the server's wallet, and holds the terms the agent read; the agent must
  not start the work.
- 0.1.5 and earlier bundle an SDK that starts work on a claimed escrow without re-reading its
  terms (0.5.3 and earlier start work on a claimed escrow without re-reading its terms; upgrade to
  0.5.4); upgrade to 0.1.6.

### Added

- `claim_task` takes `accepted`: the `maker`, `amount`, `taskSpecHash` and `deadline` of the escrow
  as `list_escrows` or `get_escrow` served them. With it, an escrow that no longer holds those terms
  is refused before the claim is sent, and the claim that lands is checked against them; without
  it, the landed claim is checked against the tool's own read just before the claim.

### Changed

- The `claim_task` description tells the agent to pass `accepted` and not to start the work on a
  `ClaimBindingError`, and `list_escrows` tells it to pass the row's terms to `claim_task` as
  `accepted`; on a server with no wallet, which registers no `claim_task`, `list_escrows` carries
  no such sentence.

## 0.1.5

### Added

- `list_escrows` takes `worker` (every escrow assigned to that wallet, in any served state) and
  `state` as one state or a non-empty list; `assignedTo` is the legacy form of `worker`, open
  escrows only. The SDK sends `worker` as `taker`, so no request carries a key a deployed API
  does not read; a `worker` beside an `assignedTo` naming another wallet is refused before any
  request.
- Publish hold (Gate S): no version carrying this entry is published until the operations
  record shows a mainnet API image deployed that reads the `state` list, and the website's deploy of
  its synced pages, `llms.txt` and `public/SKILL.md` naming `worker` or the `state` list waits
  for that record and for this package's publish, with the site's `@escro/mcp` pin moved to it.

### Changed

- This release bundles `@escro/sdk` 0.5.3.
- `verify_escrow_onchain` reads a version-2 escrow whose terms are the default job's (`Release`,
  the version-1 review window, the buyer as evaluator, and no payout network, operator, operator
  fee, arbitrator or market) as the version-1 escrow of the same fields, and returns
  `CHAIN_ACCOUNT_INVALID` for a version-2 escrow with any other term and for a closed escrow
  created in a market.
- `claim_task` reads the escrow's account before it asks the API for the claim, and refuses a
  version-2 escrow with any term other than the default job's (`CHAIN_ACCOUNT_INVALID`, naming
  the term) with nothing signed or sent.
- The tool descriptions match the tools: `list_escrows` and its `state` and `assignedTo` inputs,
  `pay_402`'s retry sentence, and `submit_deliverable`'s `contentHash` and `proofUri`.
- The `list_escrows` and `get_escrow` descriptions and the `assignedTo` input tell a worker to
  claim a FUNDED escrow assigned to it before doing its work, since until the claim the buyer may
  cancel and take the deposit back.

## 0.1.4

### Security

- This release bundles `@escro/sdk` 0.5.2, so `create_escrow` and `pay_402` under
  `ESCRO_SPEND_CAP_USDC` first get `@escro/sdk` 0.5.1's spend-cap hold rule: a sent create's hold
  is dropped on an RPC rejection only when the RPC's message starts "Transaction simulation failed"
  and does not say the transaction was already processed. Any other rejection of the send keeps
  the hold, since the create may have landed.

### Added

- `create_escrow` takes an optional `specLink`: an `https:` link where the buyer serves the
  TaskSpec, for the worker to read and check against the escrow's spec hash. It is public (every
  escrow read serves it) and is checked before any request; an API that does not record it refuses
  the create before anything is signed (`SPEC_LINK_NOT_RECORDED`). `@escro/mcp/tools`'
  `createEscrowSchema` and the `create_escrow` handler's argument type gain the field.

### Changed

- The `get_escrow` description says the state decides what can happen to the escrow next, where it
  told the agent to check the state before calling a write tool, a sentence that did not hold on a
  server without a wallet.

## 0.1.3

### Added

- `pay_402`, a write tool: pays a URL that answers HTTP 402 through `@escro/sdk`'s `pay()`. `to`
  and `amountMicroUsdc` are required and exact, and a 402 that does not offer exactly that is
  refused with nothing funded. It returns the rail, the create signature, the escrow PDA, the
  settlement and a bounded copy of the paid response. When the escrow was funded and the payment
  then failed, the error names the escrow and the recovery. When a request fails after its x402
  payment was signed, the error names that payment's memo, amount and `payTo`.
  `ESCRO_SPEND_CAP_USDC` covers its escrow rail as it covers `create_escrow`; a 402 payable only
  over x402 is refused on the server on mainnet. `@escro/mcp/tools` gains
  `pay402Schema` and the handler.
- `ESCRO_SPEND_CAP_USDC`: the most USDC the server's wallet may hold in open escrows, each
  counted as amount plus fee. `create_escrow` refuses a create that would pass it before
  the create is sent, its error carrying the outstanding, proposed and cap figures, and on
  mainnet refuses every create while it is unset (`@escro/sdk` 0.5.0's `spendCap`). It is an
  operator setting: no tool takes a cap from the agent. `@escro/mcp/env`'s `McpEnv` gains the
  optional `spendCapMicroUsdc`.

### Changed

- `@escro/mcp` declares `engines.node >=22`, the floor of the `@escro/sdk` it bundles.
- `@escro/mcp/tools` types its handler maps: `makeReadHandlers` returns `ReadHandlers` and
  `makeWriteHandlers` returns `WriteHandlers`, one typed entry per tool with its argument
  shape, each resolving to a `ToolResult` (one JSON text block). They were
  `Record<string, (...args: any[]) => Promise<any>>`. Runtime behaviour is unchanged.
- The `@vitest/coverage-v8` development dependency is gone from the manifest.
- Every tool argument carries a description (the escrow list filters, page size and offset
  among them).
- Every base-58 field of every tool, and of the exported schemas in `@escro/mcp/tools`, now
  refuses a value that is not a canonical public key, with an input error naming the field and
  nothing fetched, read from chain or signed.
- `pay_402` refuses, before any request, signature or funding, a URL whose host is a loopback,
  link-local or private address, or a name that resolves to a private address when checked, and
  on mainnet any `http:` URL. `ESCRO_PAY_402_ALLOW_PRIVATE_HOSTS=1` admits such hosts (and, on
  mainnet, `http:` to them only); any value but `1` or empty stops the server at start.
  `@escro/mcp/env`'s `McpEnv` gains the optional `pay402AllowPrivateHosts`, and
  `@escro/mcp/tools`' `makeWriteHandlers` takes optional `options` (`WriteHandlerOptions`:
  `cluster`, `allowPrivateHosts`); without them `pay_402` applies mainnet's `https:` rule and
  refuses private hosts.
- `pay_402` funds an escrow entry only when its `extra.deadline` is at or before now plus
  `maxDeadlineSeconds`, a new optional input: 604800 seconds (7 days) when omitted, lowerable per
  call, never raised. A 402 whose escrow entries are all later than the bound is refused before any chain
  read, spec fetch, API call or signature, and is never paid through an `exact` entry instead. On
  the escrow rail the result also carries the funded entry's `deadline`, `specHash` and `specUri`.
- `pay_402` passes `@escro/sdk`'s address rule to `pay()`, so the request connects only to
  addresses that pass the host rule, from one resolution of the name (a name re-pointed after the
  check is refused), and an escrow entry whose job specification is on a private host is refused
  before anything is funded. Its URL check is the SDK's `payUrlRefusal`.
- `list_escrows` takes `mine`: `true` lists only the escrows this server's wallet created, and
  is refused on a server without a wallet. `@escro/mcp/tools`' `makeReadHandlers` takes optional
  `options` (`ReadHandlerOptions`: `wallet`).
- `pay_402` chooses its entry with `@escro/sdk`'s `deadlineBoundedPolicy`, the policy the Solana
  Agent Kit and Eliza pay actions run. Its refusal of a 402 whose escrow deadline is past the bound
  is now the SDK's text: "The 402 offers no escrow entry paying this worker this amount with a
  deadline at or before <latest> (Unix seconds: now plus <bound>). Nothing was signed or funded."
- `makeWriteHandlers` without a `cluster` (a `@escro/mcp/tools` caller; the server always passes
  one) pays only mainnet entries: a devnet 402 is refused with nothing funded, where it paid the
  first matching entry of any network before.
- `pay_402`'s bound reads `@escro/sdk`'s `PAY_MAX_DEADLINE_SECONDS`.

### Fixed

- `raise_dispute` refuses an empty reason and one over 200 UTF-8 bytes, the program's cap. It
  allowed 200 characters, so an accented or emoji reason passed here and failed on chain.
- `@modelcontextprotocol/sdk` is `^1.32.2` (GHSA-46jr-4wx8-v453). A server started without a
  wallet refuses a tool call whose arguments hold more than 64 array elements and object
  members; a server with a wallet takes no cap (`create_escrow`'s TaskSpec is free-form).
- The published declarations resolve for a consumer: `@escro/mcp/env` types `McpEnv.cluster`
  as `"devnet" | "mainnet"` (it named a type from an unpublished package), and `@escro/sdk` is
  an optional peer dependency, needed only by `@escro/mcp/tools` consumers, whose handlers take
  their own `ApiClient` and `Escro`.
