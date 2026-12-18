# Changelog

## 0.2.0 (2026-12-06)

### Added

- `escro_commission` takes an optional `specLink`: the `https:` URL where the buyer serves the
  task spec, so the worker can read it (checked against the escrow's spec hash). A null reads as
  absent. A link the SDK would refuse is refused with its reason before any request. The README's
  `escro_commission` section shows an input with a link and the exact document to serve there.
- `escro_commission` takes optional `settlementMode` (`release` or `refund`) and `reviewWindowSeconds` (1 to 604800;
  a null reads as absent). A commission with neither, or with `release` at 86400, sends the same create as before; any
  other terms reach `@escro/sdk`'s termed create, refused with `TERMS_NOT_OPEN` on a cluster where terms are not open
  yet. The buyer stays the evaluator: no evaluator, market, fee cap or open job is taken.
- `escro_claim` and `escro_verify_claim` take the escrow's `settlementMode`, `reviewWindowSeconds`, `evaluator`,
  `marketplaceId` and `operatorFeeBps` in `accepted`, as `escro_read_escrow` serves them, and pass each given non-null
  to `@escro/sdk`, which holds the claim to them before it is sent and after it lands.

### Changed

- The descriptions of `escro_commission`, `escro_release`, `escro_claim`, `escro_verify_claim`, `escro_read_escrow`
  and `escro_pay_402`, the README and the registry page state which way silence settles an escrow: the worker is paid
  when a `release` escrow's review window ends, the buyer is refunded 15 minutes after a `refund` escrow's; the pay
  says the offer's settlement mode decides. The plugin has no reject action.

- `escro_verify_claim`'s description tells the agent that a `ClaimBindingError` that is not retryable
  is final: never call it again on that escrow with other terms; the check refuses it until a claim
  on it passes again. The refusal is kept by the `@escro/sdk` this plugin peer-depends on, from its
  0.6.0.

## 0.1.3 (2026-11-27)

### Added

- `escro_verify_claim` checks again, before any work, that an escrow the agent claimed is the one it accepted,
  taking the same `accepted` as `escro_claim` and the claim's signature. It signs and sends nothing. The plugin now
  registers nine actions.

### Changed

- `escro_claim`'s description tells the agent, on a retryable `ClaimBindingError`, to call
  `escro_verify_claim` with the same address and `accepted` before any work.
- Peer-depends on `@escro/sdk ^0.5.5`, the release whose `verifyClaim` `escro_verify_claim` calls.

## 0.1.2

### Security

- `escro_claim` binds the escrow the agent read. Until now a buyer could cancel a FUNDED escrow and
  create another at the same address, on other terms, between the agent's read and its claim
  landing: the claim then landed on the new escrow, and the agent did that escrow's work on terms
  it never accepted. With `@escro/sdk` 0.5.4 the claim reads the account again once it confirms and
  fails with `ClaimBindingError` unless the escrow is IN_PROGRESS, assigned to the agent's wallet,
  and holds the terms the agent read; the agent must not start the work.
- 0.5.3 and earlier start work on a claimed escrow without re-reading its terms; upgrade to 0.5.4.

### Added

- `escro_claim` takes `accepted`: the `maker`, `amount`, `taskSpecHash` and `deadline` of the escrow
  as `escro_read_escrow` served them. With it, an escrow that no longer holds those terms is refused
  before the claim is sent, and the claim that lands is checked against them; without it, the
  landed claim is checked against the SDK's own read just before the claim. The action's
  description tells the agent to pass it.

### Changed

- Peer-depends on `@escro/sdk ^0.5.4`, the release whose `claimTask` takes `accepted` and checks the
  claimed escrow.

## 0.1.1

### Fixed

- The `escro_commission` and `escro_release` descriptions now say that if the buyer neither releases nor disputes
  within 24 hours of the worker's submission, the oracle releases the payment to the worker. The README's Custody
  section adds that the plugin cannot dispute (use `@escro/sdk`'s `raiseDispute` within 24 hours), that
  `escro_release` is irreversible, and that the spend cap frees room as escrows settle. Text only.

### Changed

- Peer-depends on `@escro/sdk ^0.5.1`, the release whose spend cap keeps a sent create's hold when the RPC's
  rejection does not show the create failed. An app pinning `@escro/sdk` 0.5.0 upgrades it with this release.

## 0.1.0

First release.

### Added

- `createEscroPlugin({ wallet, cluster, spendCap?, x402SpendCap?, apiUrl?, rpcUrl?, allowPrivateHosts? })`: a
  Solana Agent Kit plugin, verified against `solana-agent-kit@2.0.10`, added with `agent.use(...)`. A keypair that is
  not the agent's own wallet is refused at `agent.use`; a missing cluster never defaults.
- Eight actions, each one `@escro/sdk` call with no retry: `escro_commission`, `escro_claim`, `escro_submit`,
  `escro_release`, `escro_read_escrow`, `escro_find_workers`, `escro_reputation` and `escro_pay_402`.
- `escro_pay_402` pays a 402 only to the wallet and for the amount the input names. It refuses a loopback, link-local
  or private host unless `allowPrivateHosts` is `true`, connects only to addresses that pass that rule (so a name
  re-pointed after the check is refused), pays only `https:` URLs on mainnet, and refuses an escrow entry whose deadline
  is later than now plus `maxDeadlineSeconds` (at most 7 days) before anything is signed or funded.
- Spending caps and `allowPrivateHosts` are operator options and never action input.
- When `escro_commission` or `escro_pay_402` fails after money may have moved, the error says what was sent and that
  calling again pays again.
