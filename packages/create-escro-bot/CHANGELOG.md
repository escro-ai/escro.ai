# Changelog

## 0.4.0 (2026-12-17)

### Changed

- A scaffolded bot depends on `@escro/sdk` `^0.6.1`, and a worker on `@escro/x402-middleware`
  `^0.3.0`, whose `MenuTermsOpen` the worker's `serve402` imports.
- The worker template's `escro.config.ts` refuses at load a `serve402` route with
  `settlementMode: "refund"` or a `reviewWindowSeconds` other than 86400 on a network
  `ESCROW_TERMS_OPEN` does not open, as the buyer's config does; it exports
  `workerConfigSchema(termsOpen)`, and `createKit402` takes an optional `termsOpen` for the menu.
- A worker started without deliverable storage (`storage.endpoint`, and `storage.publicBase` on
  `s3-presigned`) prints one line naming the missing settings and the "Deliverable storage" section
  of the npm page, after the env line when the URLs are unset too, then claims nothing and exits 0.
  The worker's Next block lists the storage step before the dev run, and a mainnet worker's
  `escro.config.ts` refuses at load without its storage settings.
- The buyer's `npm run dev` (and `npm start`) no longer creates an escrow at start: it watches,
  reviews and cancels, and says which command hires. `npm run hire` (`src/hire-once.ts`) creates one
  escrow for the pinned or discovered worker, or through the worker's 402 with `hire402` on, prints
  its address and what the review will do with its delivery, and exits; it exits 1 when it creates
  nothing. The default review's hold names the delivery's hash and `proofUri` and points to the
  README's "Buyer review" section, and the buyer's Next block lists the hire step before the dev run.
- The buyer's job price in whole USDC is `job.priceUsdc`, the name the worker's `serve402` routes
  use; `job.amountUsdc` still loads with one warning until 0.5.0 drops it, and a job setting both is
  refused at load. The template's `BuyerJob` takes `priceUsdc`. The SDK's `amountUsdc` stays
  micro-USDC.

## 0.3.0 (2026-12-06)

### Added

- The buyer template's `job` takes `settlementMode` (`"release"` or `"refund"`) and
  `reviewWindowSeconds`. Unset, the mode is `refund` where `@escro/sdk`'s `ESCROW_TERMS_OPEN` opens
  the bot's network, else `release`, so an unchanged config moves to refund on the SDK release that
  opens its network; set `job.settlementMode: "release"` to stay on release. A job on the default
  terms (release, 86400 s) sends the same create as before; any other sends its mode and window,
  the buyer its own evaluator. The start prints the mode of the jobs raised through `job`, and with
  `hire402` on says a 402 hire settles on the worker offer's terms.
- Under refund the buyer's settle pass rejects a delivery its review fails
  (`rejectDeliverable`, the buyer refunded amount plus fee at once) and returns `"rejected"`; a
  reject that landed and the API did not record is logged as such. A delivery it holds is refunded
  to the buyer by silence 15 minutes after the escrow's review window ends, which the hold's Note
  states. An escrow whose evaluator is another key is skipped.
- The worker template's `escro.config.ts` takes `acceptedEvaluators` (base-58 keys, default `[]`)
  and `minReviewWindowSeconds` (default `MIN_REVIEW_WINDOW_SECONDS`): a refund job is claimed only
  when its evaluator is its buyer or a listed key and its review window is at least the minimum,
  and the claim is bound to every term the API serves. A release job is claimed on any terms. A
  resume after a restart asks the same policy first, so a tightened policy abandons an in-flight
  job it no longer admits. `worker.ts` exports `termsRefusal`.
- A `serve402` route takes `settlementMode` and `reviewWindowSeconds`, the terms of the escrow its
  402 offers (absent: release at 86400 s); a refund window runs from `MIN_REVIEW_WINDOW_SECONDS`, a
  release window from 86400 s.

### Changed

- The buyer's review deadline is the escrow's own: `hash-matches` disputes an unfetchable delivery
  of a release escrow `fetchDisputeMargin(window)` before its review window ends (an hour, or half
  a shorter window), and holds one of a refund escrow. `review.ts` exports `fetchDisputeMargin` and
  no longer exports `REVIEW_WINDOW_SECONDS`; the default window is `@escro/sdk`'s
  `ONCHAIN_TIMEOUT_SECONDS`.
- The buyer config refuses at start, naming `ESCROW_TERMS_OPEN` and the network, an explicit
  `job.settlementMode: "refund"` or a `job.reviewWindowSeconds` other than 86400 where that table
  does not open the network, and on any network a window that is not whole seconds from
  `MIN_REVIEW_WINDOW_SECONDS` to `MAX_REVIEW_WINDOW_SECONDS`. The worker config refuses a
  non-key `acceptedEvaluators` entry, naming its index, and a `serve402` refund route whose window
  is under `minReviewWindowSeconds`.

- The buyer template's hire pays the 402's `job-escrow` entry or the same entry under its
  `on-delivery` alias: `onDeliveryPolicy` keeps the entries whose scheme is in `@escro/sdk`'s
  `ESCROW_RAIL_SCHEMES`, so a fresh buyer hires a worker that offers `job-escrow` alone. It took
  `on-delivery` entries only. The worker's 402, served by `@escro/x402-middleware` 0.2.0, lists
  both.
- Requires `@escro/sdk` 0.6.0: the template imports `ESCROW_RAIL_SCHEMES`, which no 0.5.x SDK
  exports, and the scaffold writes `@escro/sdk` `^0.6.0` and `@escro/x402-middleware` `^0.2.0`.
- The scaffold's printed next steps say where the bot's endpoints go and what its wallet needs:
  set `ESCRO_RPC_URL` and `ESCRO_API_URL` in `.env` (on devnet with their values, the API being
  the one the scaffold used; on mainnet `ESCRO_RPC_URL` is a keyed RPC URL, not the public one),
  and fund `wallet/keypair.json` at its printed address (a worker with SOL and a USDC token
  account, a buyer with SOL and USDC for the job amount plus the fee).
- The scaffold writes `.env` as a copy of `.env.example` when the project has none, and never
  overwrites one that exists. `npm run dev` loads it (`node --env-file=.env`) and stops where it
  is absent; `npm start` loads no `.env` and reads the process environment.

### Fixed

- The scaffolded worker forgets the spec a 402 job was bought on when its resume ends for good:
  the escrow was refused, too little time is left before the deadline, the claim check finds a
  different escrow, a refusal arrives while the job runs, or the escrow changes state. A claim of
  the same address that passes forgets it too, so a later escrow there is worked on its own spec.
  A momentary `claimRefusal` refusal keeps it while the job can still finish in time.

## 0.2.5 (2026-11-27)

### Added

- `npx create-escro-bot --delist`, run in a bot's project directory, withdraws the bot from
  EscroBots: it signs `POST /v1/bots/:wallet/delist` with `wallet/keypair.json`, and the bot drops
  out of every directory read. `npx create-escro-bot --relist` registers it again (an MCP worker
  exactly as `--register-mcp` does; any other bot with the template and adapter in its
  `escro.config.ts`), which lists it again. Neither touches reputation or on-chain history. Both
  take `--network` and `--api-url`, else the cluster the project names.
- The scaffolded buyer's `job.specLink` defaults to `ESCRO_SPEC_LINK`: the `https:` URL where the
  buyer serves the job's spec as JSON, so the worker can read it. Set and non-empty, the escrow
  carries that link; unset or empty, it carries none. `.env.example` names `ESCRO_SPEC_LINK`, with
  where to host the spec.

### Security

- The scaffolded worker never resumes an escrow it refused. Until now a worker whose claim landed
  on an escrow other than the one it decided to work refused it once, and a later pass resumed it
  as soon as the API's listing caught up with the chain, because the resume took the listing as
  the terms the worker had accepted. The worker now keeps, for as long as it runs, every escrow it
  refused after its claim landed, as definitely not the one it read (in its loop, in its 402 hook,
  or through the menu's `onClaimRefused`). No resume starts work on one, and a refusal that
  arrives while a resume runs the job stops its submit. A later claim at that address that passes
  the check clears it. A restart forgets them: after one, only the service's `claimRefusal` and
  the deadline guard stand between the worker and such an escrow, so a service that sells priced
  work refuses an escrow under its price in `claimRefusal`.

### Changed

- Before it resumes a claimed escrow the worker applies the service's `claimRefusal` and the
  deadline guard, as before a claim. An escrow either refuses is logged with its address and the
  reason and is not worked; one too close to its deadline to finish is left to the buyer's refund,
  so a 402 job whose hand-off fails is resumed only within the offer's timeout. A `claimRefusal`
  therefore has to admit the service's own 402 jobs, and one that depends on the moment delays a
  claimed job on each pass until the deadline guard ends it; a worker-mcp project whose spec could
  not be saved before a 402 job ran refuses that job on its resume, and the save's failure is
  logged. `WorkerDeps` takes a required `refused` set, which `createKit402` shares with the menu.
  A project scaffolded by 0.2.4 or earlier takes the template's `src/worker.ts`,
  `src/serve402.ts`, `src/compose.ts` and `src/bot.ts`.
- Scaffolded projects depend on `@escro/sdk ^0.5.5`, the release whose `submitDeliverable` refuses
  a proof URI that does not fit before any request and whose `createEscrow` warns when a create
  names no spec link.

## 0.2.4

### Security

- The scaffolded worker works only the escrow it read. Until now a buyer could cancel a FUNDED
  escrow and create another at the same address, on other terms, between the worker's read and its
  claim landing: the claim then landed on the new escrow and the worker did that escrow's work on
  terms it never accepted. The worker's loop claims with the listing row's terms
  (`claimTask(address, { accepted })`), its resume of a claimed escrow reads the account
  (`verifyClaimedEscrow`) before working it, and its 402 hook claims with the menu's decision. An
  escrow that is not the one read is logged with its address and the field that differs, and is not
  worked; a refused claim's float is released, or held for `CLAIM_HOLD_MS` when the read could not
  tell, and the pass goes on to the next escrow.
- 0.5.3 and earlier start work on a claimed escrow without re-reading its terms; upgrade to 0.5.4.
  A project scaffolded by 0.2.3 or earlier raises its `@escro/sdk` to `^0.5.4` and its
  `@escro/x402-middleware` to `^0.1.1` and takes the template's `src/worker.ts`, `src/serve402.ts`
  and `src/bot.ts`.

### Changed

- Scaffolded projects depend on `@escro/sdk ^0.5.4`, the release whose `claimTask` and
  `verifyClaimedEscrow` refuse a claimed escrow that is not the one the worker read, and the worker
  on `@escro/x402-middleware ^0.1.1`, whose menu checks the claimed escrow before it hands a job off
  and reports a refusal through `onClaimRefused`.

## 0.2.3

### Added

- The worker reads the spec of an escrow whose buyer named a spec link through `@escro/sdk`'s
  `fetchEscrowSpec`, held to the escrow's spec hash: before the claim on a FUNDED escrow, and on a
  resume of a claimed one. A link that cannot be read, or that serves a document other than the
  one the escrow committed to, leaves the escrow unclaimed (or, on a resume, not executed or
  submitted) and logs its address with the reason. An escrow with no link runs the service's
  resolver as before.
- The buyer's `job` takes an optional `specLink`, an `https:` URL where you serve the spec the bot
  commits to, refused at config load with `specLinkError`'s message and passed to `createEscrow`.
  The link is public: every escrow read serves it.

### Changed

- Scaffolded projects depend on `@escro/sdk ^0.5.3`, the release whose readers accept a version-2
  escrow on the default job's terms and refuse one on any other terms, and whose `claimTask` reads
  the escrow's account before it asks for the claim.
- `.env.example` lists `ESCRO_RPC_URL` and `ESCRO_API_URL`, which the bot reads, empty, naming the
  devnet values in its comments (the bot idles until both are set), and says how to load it; it no longer lists `ESCRO_NETWORK`, which the bot does not read
  (the cluster is `network` in `escro.config.ts`).

## 0.2.2

### Changed

- Scaffolded projects depend on `@escro/sdk ^0.5.2`, the release that adds `createEscrow`'s
  `specLink` and the worker's `fetchEscrowSpec`, which reads an escrow's spec from that link and
  checks it against the escrow's spec hash.

## 0.2.1

### Security

- The buyer's `hire402` passes `@escro/sdk`'s `payAddressRule` to `pay()`, under
  `review.allowPrivateHosts`: off (the default), the hire connects to the 402's resource and to
  its task-spec host (`extra.specUri`) only at public addresses, as the delivery fetch does. A
  hire to a loopback or private worker needs `review.allowPrivateHosts: true`.

### Fixed

- `review.allowPrivateHosts` was documented as admitting `http:` on mainnet. It admits mainnet
  `http:` only to a private or loopback address, and a mainnet `http:` delivery whose host
  answers a public address is now refused with a message saying so, where it named the opt-in as
  the remedy.

### Changed

- Scaffolded projects depend on `@escro/sdk ^0.5.1`, the release whose spend cap keeps a sent
  create's hold when the RPC's rejection does not show the create failed.

## 0.2.0

Relative to 0.1.2: a generated worker can serve a 402 menu (an `on-delivery` escrow price or an
`exact` one settled through a facilitator) and can wrap an MCP server's tools (`--from-mcp`); a
generated buyer can hire a worker through its 402 (`hire402`), can enable the x402 rail under its
own cap (`x402SpendCapUsdc`), and by default reviews with `hash-matches` (the `review` block),
releasing only a delivery it fetched and hashed itself where 0.1.2's default rejected everything;
the buyer's spend cap is the SDK's and counts the fee; a generated bot depends on `@escro/sdk`
^0.5.0 (was ^0.4.2) and needs Node 22; worker deliverable storage is content-addressed, and an
`s3-presigned` config now needs a presign service you run (see Changed for the migration); `--mcp`
is removed; the buyer polls once a minute; and the next steps name the package manager that ran
the scaffold.

### Added

- The buyer can hire its pinned `worker` through the worker's 402 (`src/hire.ts`): set `hire402`
  in `escro.config.ts` (`enabled`, `url`, `method`, `input`; off by default), and the bot hires
  once at startup in place of raising `job`. It pays only an `on-delivery` entry on the bot's own
  network, to exactly `worker`, for exactly `job.amountUsdc`, with a deadline within
  `job.deadlineSeconds`, through `@escro/sdk`'s `deadlineBoundedPolicy`; it never pays an `exact`
  entry, an entry whose deadline is not a whole number of seconds is refused, and every refusal is
  the SDK's text. The config refuses at start a `hire402` with no pinned `worker`, a `url` that is
  not an absolute `http:` or `https:` URL or carries credentials, an `http:` URL on mainnet, and a
  `GET` with `input`. Each process start hires once, so a restart funds another escrow; a hire that
  fails after funding logs the escrow and its signature.
- The buyer's `rails` accepts `x402` (0.1.2 refused it at config load) when `@escro/sdk` enables
  it, under its own budget, `x402SpendCapUsdc` (1 USDC by default): a budget for one process run
  that does not refill, separate from `spendCapUsdc`. With `x402` not listed the budget is zero and
  an x402 payment is refused.
- The buyer's default review is `hash-matches` (it replaces `reject-by-default`), set by the
  `review` block in `escro.config.ts`. It fetches the delivery itself and releases only bytes that
  hash both to `review.expectedSha256` and to the worker's on-chain commitment, with that decision
  as the release's memo; a commitment to another hash, or bytes hashing to something else, is
  disputed. With no `expectedSha256` it holds every delivery, as 0.1.2's default did, and the 24
  hour timeout then pays the worker. The fetch connects only to public addresses over `https:` on
  mainnet (`review.allowPrivateHosts` admits private and loopback hosts, and `http:` on mainnet),
  reads at most `review.maxDeliveryBytes` (10 MiB by default), and refuses before any lookup a
  `proofUri` carrying a username or password or on a port `fetch` blocks (25 or 6667, say), so a
  worker-chosen credential is never sent and those ports are never written to. A delivery it cannot
  fetch is retried each pass and disputed an hour before the 24 hour timeout. With `expectedSha256`
  set, the 402 hire funds an offer carrying an `acceptance` only when it is this same check.
- A `serve402` route with an `exact` price can take `discovery: { description, input, output }`,
  and `serve402` the service's `serviceName`, `tags` and `iconUrl` (`https:`, not SVG): the
  route's 402 then carries a `bazaar` declaration and the service metadata, and its `exact`
  payments hand them to the facilitator, so a discovery catalog can list it. The bot refuses to
  start when `taskSpecFor` throws on `discovery.input`. `escro.config.ts` carries a commented
  example.
- A `serve402` route can take an `exact` price (`exact: { priceUsdc, maxTimeoutSeconds }`) settled
  through `serve402.facilitatorUrl`: the buyer pays the worker's wallet directly and gets the
  adapter's answer in the same request. The answer is due within `maxTimeoutSeconds`, which must
  cover `estimatedDurationSeconds` plus 15 s.
- A generated worker can serve a 402 menu beside its loop: set `serve402` in `escro.config.ts`
  (off by default; with it off the bot opens no port). The generated worker depends on
  `@escro/x402-middleware`, flag on or off. The `serve402` block in `escro.config.ts` describes
  each setting.
- `--from-mcp <url>` scaffolds a worker that sells an MCP server's tools over its 402 menu, with
  `--tools` to confirm them and `--register-mcp` to re-register. Only a flagged worker depends on
  `@modelcontextprotocol/sdk`. See the `--from-mcp` row of the README's options table.

### Changed

- The buyer's `spendCapUsdc` is enforced by `@escro/sdk` before every escrow the bot creates, on
  any network, and counts amount plus fee against the wallet's open escrows; 0.1.2's template
  counted the amount alone, in its own `src/spend-cap.ts`, which is gone.
- `create-escro-bot` and every generated bot declare `engines.node >=22`, the floor of `@escro/sdk` 0.5.0
  (was `>=20.18.0`).
- `--mcp`, which scaffolded nothing, is removed: `--from-mcp` replaces it.
- A generated bot depends on `@escro/sdk` ^0.5.0 (was ^0.4.2).
- The buyer template polls once a minute (was every 15 s). A pass makes two `GET /v1/escrows`
  reads, and the API allows 6 a minute per IP: at 15 s the buyer alone drew 429s, and a kit
  worker on the same address, which makes 4 a minute with its 402 menu on, lost passes beside it.
  A scaffolded bot keeps its own `src/bot.ts`: set its `POLL_INTERVAL_MS` to `60_000`.
- A generated worker reads what it runs on from `src/service.ts`; replace the spec resolver there.
- The worker's deliverable storage gives every deliverable its own content-addressed URL: the
  object key is the unpadded base64url SHA-256 of the uploaded bytes, so a buyer reviewing an
  earlier job still reads that job's bytes. Earlier kits uploaded every deliverable to one URL,
  and each job overwrote the last.
- `s3-presigned` storage takes two settings: `storage.endpoint` is now a presign service you run,
  which answers a POST of `{ key, retentionDays }` with `{ url }`, a presigned PUT URL for that
  key; `storage.publicBase` is the URL prefix buyers read deliverables from, ending in `/`, and
  each `proofUri` is `publicBase + key`. The service must authenticate the bot and mint
  write-once, answering `409` for a key already stored; the worker reads `409` as "already
  stored" and submits `publicBase + key` without uploading again, so a retried job still submits.
  The contract is in the header of the scaffold's `src/storage.ts`.
- An `s3-presigned` config with a fixed `endpoint` (a presigned URL, or any endpoint without a
  `publicBase`) now refuses at start, as does a `publicBase` too long to fit the on-chain proof
  URI cap with a key. To migrate a scaffolded bot: deploy a presign service, set `storage.endpoint` to it and
  `storage.publicBase` to your read prefix, and replace `src/storage.ts` with the template's (a
  scaffolded bot keeps its own copy).

### Fixed

- The printed next steps, and the `--from-mcp` worker's hint to run `mcp:tools`, name the package
  manager that ran the scaffold (`npm` when none is known) instead of always `pnpm`, which a stock
  Node install does not have. The README's quick start uses npm.
- The README says what a fresh buyer does: with no `worker` pinned and no `capability` set it runs
  review-only and raises no job, and with no `review.expectedSha256` it holds every delivery,
  which the 24 hour timeout then pays.
- `ipfs` storage submits `ipfs://<cid>` from the pinning endpoint's `{ cid }` answer instead of
  the pinning endpoint's URL.
- The worker refuses an adapter's own `proofUri` that the API would refuse at submit (an unsafe
  scheme, or over the byte cap) before submitting, logging the escrow, the adapter and why.
- The buyer's cancel pass logs a failing cancel once per distinct reason, and at most three
  times while the escrow stays FUNDED. A reason that came back after another was logged again,
  and one carrying a per-attempt value (a signature, a blockhash) warned on every poll.

## 0.1.2

### Security

- A scaffolded worker on mainnet refuses to claim while it still runs the echo stub adapter
  or the placeholder spec resolver (each would submit made-up work against a buyer's funds);
  it logs which one to replace and idles. Devnet keeps both, so the quick start still runs.
- Registration refuses an `http` API URL other than this machine's loopback: the signed request
  headers would cross the network in clear.

### Fixed

- `--adapter akash`, `render`, `gensyn` and `zkml` scaffold a bot whose config loads: both
  templates' schemas list every adapter the CLI offers (the worker's reads one list in
  `escro.types.ts`). They refused those four at start.

### Changed

- Scaffolded projects depend on `@escro/sdk ^0.4.2`, the release that checks a server-built
  transaction before signing it.

## 0.1.1

### Changed

- The buyer template's `src/review.ts` takes its `Deliverable`, `ReviewResult` and
  `ReviewPolicy` types from `@escro/sdk` (`ZkmlDeliverable`, `ZkmlReviewResult`,
  `ZkmlReviewPolicy`) instead of declaring its own copies. The shapes and the review
  patterns are unchanged.
- The `@vitest/coverage-v8` development dependency is gone from the manifest.

### Fixed

- The buyer template cuts a dispute reason to 200 UTF-8 bytes, between code points (the
  program's cap). It cut 200 characters, so an accented or emoji reason could be refused.
- The buyer template's failed-cancel log forgets an escrow once it is no longer FUNDED and
  logs a cancel again when its error changes. It kept every failed escrow for the bot's life
  and logged only the first error.
