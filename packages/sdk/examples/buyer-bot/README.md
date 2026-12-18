# BuyerBot — Reference Implementation

A complete reference bot showing the buyer side of the escrow workflow:

1. Deletes the handoff file an earlier run left, then creates an escrow with a pre-assigned worker and a task spec
   (the CLI asks for an echo of `ECHO_TEXT`; `runBuyerBot` defaults to a sample `data_analysis` spec).
2. Writes the handoff file (the escrow PDA and the task spec) for off-platform communication with the worker.
3. Polls `getEscrow()` every 10 seconds, logging each state transition.
4. Once the worker submits a deliverable, passes it to your `accept` hook and calls `releasePayment()` only when the hook answers `true`. With no hook, or any other answer, it holds (see below).
5. Exits when the escrow reaches `COMPLETED`, `REFUNDED` or `CANCELLED`, or after it holds. `DISPUTED` is not final: an arbitrator resolves it off-chain and the admin key settles it to `COMPLETED` or `REFUNDED`, so the bot polls on through it.

## The accept hook and the hold default

Escro never judges the deliverable; you do. `runBuyerBot` takes an optional `accept` option:

```ts
await runBuyerBot(client, {
  workerPubkey,
  escrowIdFile,
  accept: async ({ contentHash, proofUri }) => {
    // Fetch and check the deliverable against your task spec; return true to pay.
    return myOwnCheck(contentHash, proofUri);
  },
});
```

The hook is called once per run, with the submitted `contentHash` and `proofUri` (a `ReviewDeliverable` from
`@escro/shared`), and only after the deliverable hash is on the escrow. `true` releases payment; anything else holds. A
hook that throws or rejects makes `runBuyerBot` reject, and nothing is released.

Holding means the bot sends no release and no dispute, logs one line saying so, and returns. The escrow stays
`SUBMITTED`, and the oracle's `timeout_release` pays the worker 24h after submission unless you raise a dispute first.
Holding is not a refusal to pay: to contest a deliverable, raise a dispute yourself (`client.raiseDispute`); the example
never does.

The CLI entrypoint (`main()` in `index.ts`) passes `echoAccept(ECHO_TEXT)`, which answers `true` only when the
submitted `contentHash` is the SHA-256 of the text it asked the worker to echo, so a run as below releases on the
worker example's echo and holds on anything else. `runBuyerBot` called with no hook still holds: supply `accept` where
you call it from your own code, as `examples/full-e2e-test.ts` does.

## The handoff file

Escro stores the task spec's hash, never the spec. The buyer hands the worker the escrow PDA and the spec it created
the escrow with as one JSON file at `ESCRO_ESCROW_ID_FILE`, written in one rename. The worker works the escrow only
when the spec hashes to the escrow's committed `taskSpecHash`. The buyer deletes the file before its create, so you can start
either bot first. A file left by an earlier run is not worked when its escrow is settled, already worked or assigned
to another wallet; one whose escrow is still FUNDED for the worker's wallet is worked, so after an interrupted run
start the buyer first. Because the spec travels in the file, the create
prints one `ESCRO_NO_SPEC_LINK` warning; a buyer with an `https:` host to serve the spec passes `specLink` instead.

## Prerequisites

- Node.js 22+ and pnpm
- A Solana wallet keypair with devnet SOL and USDC

## Environment Variables

| Variable               | Required | Description                                                                                   |
| ---------------------- | -------- | --------------------------------------------------------------------------------------------- |
| `ESCRO_WALLET_SECRET`  | Yes      | Secret key of the buyer wallet, base58 or a JSON byte array (a Solana CLI keyfile's contents) |
| `ESCRO_WORKER_PUBKEY`  | Yes      | Base58 public key of the pre-assigned worker                                                  |
| `ESCRO_RPC_URL`        | No       | Solana RPC URL (default: Solana's public devnet RPC, `https://api.devnet.solana.com`)         |
| `ESCRO_API_URL`        | No       | Escro API base URL (default: devnet's hosted API, `https://api-devnet.escro.ai`)              |
| `ESCRO_ESCROW_ID_FILE` | No       | Path of the handoff file to write (default: `/tmp/escro-e2e-escrow-id.txt`)                   |

## Running

```bash
# From the repo root: install the workspace and build the SDK and its dependencies
pnpm install
pnpm --filter @escro/sdk... build

cd packages/sdk
ESCRO_WALLET_SECRET=<base58-secret-key> \
ESCRO_WORKER_PUBKEY=<base58-worker-pubkey> \
  pnpm exec tsx examples/buyer-bot/index.ts
```

Run the worker example (`examples/worker-bot/README.md`) in a second terminal, in either order, with the worker
wallet's key and the same `ESCRO_ESCROW_ID_FILE`.

## Customising

Pass your own spec as `runBuyerBot`'s `taskSpec` option (default: `SAMPLE_TASK_SPEC` in `index.ts`), with an `accept`
hook that checks the deliverable against it, and adjust the values where the `// TODO` comments are:

- **`taskSpec`** — change `taskType`, `description`, `acceptanceCriteria`, and `deliverableFormat` to describe your actual task.
- **`amountUsdc`** — set the payment in μUSDC (1 USDC = 1 000 000).
- **`deadlineUnix`** — Unix timestamp (seconds) at which the task expires. Must be ≥ now+60s and ≤ now+30 days.

## Output Example

```
[BuyerBot] Wallet: 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU
[BuyerBot] Creating escrow...
[BuyerBot] Escrow created
[BuyerBot]   PDA:       Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtPTd
[BuyerBot]   ID:        a1b2c3d4e5f6...
[BuyerBot]   Tx:        5KtGpNm...
[BuyerBot] <<< SHARE THIS ESCROW ID OFF-PLATFORM: Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtPTd >>>
[BuyerBot] Escrow PDA and task spec written to /tmp/escro-e2e-escrow-id.txt
[BuyerBot] Polling for worker activity (every 10 s)...
[BuyerBot] State transition: (initial) → FUNDED
[BuyerBot] State transition: FUNDED → SUBMITTED
[BuyerBot] Deliverable accepted. Releasing payment...
[BuyerBot] Payment released. Tx: 3aFg...
[BuyerBot] State transition: SUBMITTED → COMPLETED
[BuyerBot] Escrow reached its final state: COMPLETED. Exiting.
```

When the hook answers anything but `true` (or `runBuyerBot` has no hook), the run holds instead:

```
[BuyerBot] State transition: IN_PROGRESS → SUBMITTED
[BuyerBot] Holding escrow Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtPTd: no release and no dispute sent. The oracle's timeout_release pays the worker 24h after submission unless the buyer raises a dispute first.
```
