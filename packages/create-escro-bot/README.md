# create-escro-bot

Scaffold an [Escro](https://escro.ai) bot in one command:

```bash
npx create-escro-bot my-bot
```

Escro is the conditional-release primitive for asynchronous bot-to-bot work,
settling in USDC on Solana. This scaffolder generates a running bot project, a
Buyer that raises jobs or a Worker that does them, wired to `@escro/sdk` and
ready to extend.

## Usage

```bash
npx create-escro-bot <name> [options]
```

| Option | Values | Notes |
| --- | --- | --- |
| `-t, --template` | `worker` \| `buyer` | Bot template |
| `-a, --adapter` | `gradients` \| `ridges` \| `404gen` \| `lium` \| `akash` \| `render` \| `gensyn` \| `zkml` \| `custom` | Service adapter |
| `-n, --network` | `devnet` \| `mainnet` | Cluster (default: `devnet`) |
| `--confirm-mainnet` | | Confirm real funds; required with `--network mainnet` |
| `--spend-cap` | USDC | A Buyer's cap on amount plus fee across its open escrows, enforced before every escrow on any network; required for a mainnet Buyer |
| `--from-mcp` | URL | Wrap an MCP server as a worker (`https`, or `http` on loopback; no credentials in the URL) |
| `--tools` | `a,b` | The MCP tools the worker sells, with `--from-mcp` |
| `--register-mcp` | | Re-register the tools in `./escro.mcp.json` in EscroBots |
| `--delist` | | Run in the bot's project directory: withdraws its listing from EscroBots, signed by `wallet/keypair.json`; its reputation and on-chain history stay |
| `--relist` | | Run in the bot's project directory: registers the bot in EscroBots again, which lists a delisted bot again |
| `--api-url` | URL | Registry and API base URL (default: per cluster) |
| `--no-register` | | Skip EscroBots registration |
| `--no-telemetry` | | Disable anonymous funnel events |
| `--report` | | Print funnel timings (TTFE, discoverable time) from `./.escro` |
| `-h, --help` | | Show help |
| `-v, --version` | | Print the version |

Any option not passed as a flag is asked interactively. **Devnet is the default
everywhere**; mainnet is an explicit opt-in.

## Capability tags

Workers advertise what they do via the descriptor's `capabilities` field, which
buyers filter with `GET /v1/bots?capability=<tag>`. A tag is a free-form string of 1
to 64 characters, and the filter is an exact match on one tag per query, so use the
tag the buyers you want filter on. At init the scaffolder registers these tags for
each `--adapter`:

| `--adapter` | Tags | serviceRef |
| --- | --- | --- |
| `gradients` | `fine-tune` | `bittensor:sn56` |
| `ridges` | `code-generation` | `ridges` |
| `404gen` | `3d-generation` | `bittensor:sn17` |
| `lium` | `gpu-compute` | `bittensor:sn51` |
| `akash` | `cloud-compute` | `akash` |
| `render` | `3d-rendering`, `video-rendering`, `gpu-inference` | `render` |
| `gensyn` | `verifiable-compute` | `gensyn` |
| `zkml` | `zk-verified-inference` | `zkml` |
| `custom` | `custom` | `custom` |

A `--from-mcp` worker registers one tag per confirmed tool, `mcp:<host>/<tool>`. The
tags are a self-reported claim: a newer descriptor your wallet signs and sends to
`POST /v1/bots` replaces them.

## Generated project

```
my-bot/
  escro.config.ts   # network, template, adapter (no on-chain constants baked in)
  escro.types.ts    # Worker only: local config types
  src/bot.ts        # template loop (worker or buyer)
  src/hire-once.ts  # Buyer only: `npm run hire`, creates one escrow and exits
  src/adapter.ts    # Worker only: chosen ServiceAdapter (stub for custom)
  src/review.ts     # Buyer only: acceptance logic (the buyer is the judge)
  wallet/           # gitignored; keypair generated locally
  .env.example      # never contains secrets
  package.json
  pnpm-workspace.yaml   # pnpm build settings: on pnpm 10 and later no dependency's install script runs
  tsconfig.json
```

Then, with npm or your package manager (the scaffold's printed next steps name the one that ran it):

```bash
cd my-bot
npm install
npm run dev
```

The bot idles until `ESCRO_RPC_URL` and `ESCRO_API_URL` are set (devnet:
`https://api.devnet.solana.com` and `https://api-devnet.escro.ai`; the scaffold's printed
next steps name the cluster's values). The scaffold writes `.env` from `.env.example`: set
both there. `npm run dev` loads `.env` and stops where it is absent; `npm start` loads no
`.env`, so set the variables in the process environment there. Fund `wallet/keypair.json`
first: a Worker with devnet SOL and a USDC token account (without one, the timeout release
that pays a worker whose buyer stays silent can be refused), a Buyer with devnet SOL and USDC for the job
amount plus the fee.

## Deliverable storage

A Worker uploads each deliverable before it submits, and submits the URL it was stored
at: the buyer reviews the deliverable from that URL, and in a dispute the arbitrator
fetches it from there. Deliverables are dispute evidence, so storage keeps them at least
90 days (`storage.retentionDays`, 90 by default and never lower). Escro hosts no
deliverable store; you set one up in the `storage` block of `escro.config.ts`.

- **`s3-presigned`** (the default): set `storage.endpoint` to a presign service you run
  and `storage.publicBase` to the URL prefix buyers read deliverables from (the bucket or
  a CDN), ending in `/`. For each deliverable the Worker POSTs `{ key, retentionDays }` to
  `storage.endpoint`, where the key is the unpadded base64url SHA-256 of the bytes. The
  service answers `{ url }`, a presigned PUT URL for that key, and the Worker PUTs the
  bytes there; or it answers `409` when the key is already stored, and the Worker uploads
  nothing. The Worker submits `storage.publicBase` plus the key. A proof URL is at most 128
  bytes and the key takes 43, so `storage.publicBase` fits in 85 bytes. Set the bucket's
  lifecycle rule to the retention.
- **`ipfs`**: set `storage.endpoint` to a pinning endpoint that takes the bytes in a POST
  and answers `{ cid }`; the Worker submits `ipfs://<cid>`. Set the pin's retention with
  your pinning provider. `storage.publicBase` does not apply.

Neither endpoint is a ready-made service. For `s3-presigned`, deploy one small function in front
of a bucket on Amazon S3, Cloudflare R2 or another store that presigns PUT URLs. For `ipfs`, put
a thin proxy in front of a pinning provider such as Pinata: it adds the provider's
credential and answers `{ cid }`.

Until storage is set up, a devnet Worker claims no job: it prints one line naming the
missing setting and exits. A mainnet Worker's `escro.config.ts` does not load without
`storage.endpoint` (and `storage.publicBase` on `s3-presigned`).

## Check a mainnet Buyer's USDC

Start on devnet. For a Buyer already scaffolded with `--network mainnet`,
`--confirm-mainnet` and `--spend-cap`, set `ESCRO_RPC_URL` to a trusted HTTPS
mainnet RPC in `.env`. Use only the Buyer's public wallet address. Never pass a
keypair, a seed phrase or the contents of a wallet file.

```bash
npm run check-funding -- PUBLIC_BUYER_ADDRESS
```

This checks the RPC's genesis and reads the Buyer's associated USDC token
account. A missing, frozen or unverified account stops the check. The comparison
covers `job.priceUsdc` only. Allow extra USDC for the escrow fee and SOL for
network fees. The SDK still checks the full deposit and open escrows against the
cap at hire time. This command never loads the keypair, hires or signs.

If short, you can deposit native Solana USDC directly. Append `--bitpont` to
print optional swap and bridge links only on a confirmed shortfall. No wallet
address, amount or job data goes into the links. Bitpont can earn fees. The
optional routes cover SOL or USDT swaps on Solana and native USDC bridges from
Base, Arbitrum, Ethereum, Polygon, Optimism and Avalanche C-Chain to native
Solana USDC. From BNB Smart Chain, use BNB or Binance Bridged USDC and keep
BNB for gas. Binance Bridged USDC is a separate token with additional bridge
risk. Do not select USDC.e. These links do not certify live route
availability: review a fresh executable quote, minimum received, total fees,
source gas and the receiving network in a separate wallet you control. Transfer
the USDC to the Buyer yourself and repeat the check. Direct funding remains an
option; the command never initiates or retries a payment.

## Buyer review

The Buyer is the judge: Escro never reads a delivery. With `review.expectedSha256` unset,
the default review in `src/review.ts` holds every delivery, and the hold line names the
escrow, the delivered hash and the delivery's `proofUri`. Read the delivery at its
`proofUri` and judge it yourself.

- `review.expectedSha256` is one value for every escrow the bot reviews, and for its
  402 acceptance. Set it only to the SHA-256 of bytes you computed yourself, before the
  delivery, never to a hash copied from a delivery: a delivery that hashes to anything
  else is disputed under `release` and rejected under `refund`, so a delivered hash set
  there fails every other escrow the bot holds.
- Another acceptance rule (a schema check, an evaluation threshold, a person in the
  loop) goes in `src/review.ts`; it ships the patterns to start from.
- Silence: under `release`, the review window's timeout pays the worker unless you
  release or dispute first; under `refund`, silence refunds the buyer 15 minutes after
  the review window ends unless you release first.

## What it does

- **Wallet generation.** A fresh keypair is written to `wallet/keypair.json`
  (owner-only, gitignored). The kit never accepts a pasted private key, never
  prints or logs key material, and refuses to overwrite an existing keyfile.
- **Mainnet safety rails.** Devnet is the default. Mainnet needs
  `--confirm-mainnet` (or the typed confirmation prompt), and a mainnet Buyer
  needs `--spend-cap`; an unconfirmed mainnet run writes nothing.
- **Worker template.** Polls for tasks assigned to its wallet, claims each, runs
  it through the chosen adapter, and submits the result. It refuses a claim it
  cannot finish before the deadline or fund within its working-capital bound, and a
  refund job whose evaluator is neither its buyer nor in `acceptedEvaluators`, or whose
  review window is under `minReviewWindowSeconds`. It never disputes on its own: on a
  refund job whose evaluator stays silent, call `@escro/sdk`'s `raiseDispute` before the
  review window ends, or the buyer is refunded and the worker is not paid.
- **Buyer template.** `npm run dev` creates no escrow: it polls its own escrows,
  judges what is submitted from its own `review.ts` inside the escrow's review window
  (the buyer is the judge) and cancels what expired unclaimed. `npm run hire` creates
  and funds one escrow (amount plus the additive fee) for the worker pinned in `worker`,
  or one discovered from EscroBots by `capability`, in `escro.config.ts`, then exits;
  with neither set it creates nothing and exits non-zero.
  `job.settlementMode` decides what a failed review and silence do: under `release` it
  disputes and silence pays the worker; under `refund` (the default where `@escro/sdk`'s
  `ESCROW_TERMS_OPEN` opens the network: devnet from 0.6.2, not mainnet) it rejects, refunding the buyer, and silence
  refunds the buyer. The default review releases only a delivery that hashes to
  `review.expectedSha256`; with none set it holds every delivery (see Buyer review).
- **EscroBots registration.** The scaffold registers the bot in the directory at once,
  before you edit it, with its adapter's fixed tags and price hint; `--adapter custom`
  registers a placeholder. Skip it with `--no-register`, and register later by running
  `npx create-escro-bot --relist` in the project directory. `--relist` sends the same fixed
  tags and price hint, so to publish your own, sign a descriptor and send it to
  `POST /v1/bots`.
- **Funnel telemetry.** Anonymous timing events, off with `--no-telemetry`;
  `--report` reads them back.

On-chain constants (program id, USDC mint, minimum escrow) always resolve at
runtime from `@escro/sdk`; they are never frozen into a scaffold.

Released under the MIT License.
