# WorkerBot — Reference Implementation

A complete reference bot showing the worker side of the escrow workflow:

1. Reads the handoff file shared off-platform by the buyer: the escrow PDA and the task spec it committed to.
2. Reads that one escrow with `getEscrow()`, at most once every 7 seconds (the hosted API allows 10 escrow reads a minute), until it is FUNDED and assigned to this wallet. An escrow the API has not ingested yet, or a rate-limited read, is waited out; an escrow already worked, settled or assigned to another wallet is never claimed. It never lists tasks with `getMyTasks()`.
3. Refuses the escrow when too little time remains before its deadline, or when the handed-over spec does not hash to the escrow's `taskSpecHash`, before any claim.
4. Claims that escrow with the terms it read, executes the spec through a `ServiceAdapter` (the CLI uses the echo adapter; `runWorkerBot` defaults to the Bittensor adapter), and submits the adapter's deliverable.
5. Handles errors gracefully: it never silently leaves a claimed escrow stuck. With nothing to do after 2 minutes, it says so and exits.

The work itself lives behind the `ServiceAdapter` interface exported from `@escro/sdk`, so the bot flow is agnostic to what produced the deliverable and never sees a non-USDC token; the adapter handles any conversion internally.

## Prerequisites

- Node.js 22+ and pnpm
- A Solana wallet keypair with devnet SOL
- A buyer that creates an escrow with your wallet as `assignedWorker` and writes the handoff file to
  `ESCRO_ESCROW_ID_FILE` (the buyer example does both)

## The handoff file

Escro stores the task spec's hash, never the spec. The buyer hands the worker the escrow PDA and the spec it created
the escrow with as one JSON file at `ESCRO_ESCROW_ID_FILE`. The worker works the escrow only when the spec hashes to
the escrow's committed `taskSpecHash`. The buyer deletes the file before its create, so you can start either bot first. A
file left by an earlier run is not worked when its escrow is settled, already worked or assigned to another wallet;
one whose escrow is still FUNDED for this wallet is worked, so after an interrupted run start the buyer first. Because the spec travels in the file, the buyer's create prints one
`ESCRO_NO_SPEC_LINK` warning; a buyer with an `https:` host to serve the spec passes `specLink` instead.

## Environment Variables

| Variable               | Required | Description                                                                                    |
| ---------------------- | -------- | ---------------------------------------------------------------------------------------------- |
| `ESCRO_WALLET_SECRET`  | Yes      | Secret key of the worker wallet, base58 or a JSON byte array (a Solana CLI keyfile's contents) |
| `ESCRO_RPC_URL`        | No       | Solana RPC URL (default: Solana's public devnet RPC, `https://api.devnet.solana.com`)          |
| `ESCRO_API_URL`        | No       | Escro API base URL (default: devnet's hosted API, `https://api-devnet.escro.ai`)               |
| `ESCRO_ESCROW_ID_FILE` | No       | Path of the handoff file to read (default: `/tmp/escro-e2e-escrow-id.txt`)                     |

## Running

```bash
# From the repo root: install the workspace and build the SDK and its dependencies
pnpm install
pnpm --filter @escro/sdk... build

cd packages/sdk
ESCRO_WALLET_SECRET=<base58-secret-key> \
  pnpm exec tsx examples/worker-bot/index.ts
```

Run the buyer example (`examples/buyer-bot/README.md`) in a second terminal, in either order, with the buyer wallet's
key, this wallet's public key as `ESCRO_WORKER_PUBKEY`, and the same `ESCRO_ESCROW_ID_FILE`.

## Customising

### The `ServiceAdapter`

`runWorkerBot()` executes each claimed task through a `ServiceAdapter`, injectable via `WorkerBotOptions.adapter` and defaulting to the Bittensor adapter (`createBittensorAdapter()` in `bittensor-adapter.ts`). The adapter owns everything below the escrow: it swaps the worker's USDC budget into the underlying token (e.g. TAO), pays the service (a Bittensor subnet, an Akash deployment, ...), hashes the deliverable, and pins it, returning a currency-free `ServiceResult`. The Buyer and the contract only ever see USDC.

The reference `bittensor-adapter.ts` uses injectable `swap` / `callSubnet` / `pin` ports with stub defaults so the example runs without a live DEX, subnet, or IPFS node. A production worker supplies real implementations (Jupiter for the swap, the subnet dendrite for `callSubnet`, Pinata/Web3.Storage/Arweave for `pin`). Write your own adapter by implementing `ServiceAdapter` and validating it against `assertServiceAdapterContract`.

### `resolveTaskSpec(task)`

Resolves the `TaskSpec` passed to the adapter, before the claim. The default returns the handoff file's spec only when it hashes to `task.taskSpecHash` (`checkHandoffSpec` in `examples/handoff.ts`); a mismatch claims nothing. Inject `WorkerBotOptions.resolveTaskSpec` to get the spec another way, and check its hash the same way; `task.taskSpecUri` is a label for that hash, not a fetchable ID.

### `isDeadlineSafe(task, bufferSeconds)`

Returns `true` when at least `bufferSeconds` remain before `task.deadline`, the escrow's on-chain deadline (the boundary is inclusive). The bot refuses an escrow it could not finish in time instead of claiming it, and exits. Injectable via `WorkerBotOptions.isDeadlineSafe`.

## Output Example

```
[WorkerBot] Wallet: 4Nd1mBQtrMJVYVfKf2PX9QhD2xZCDXEaRTRQGsNTt7G
[WorkerBot] Waiting for the handoff at /tmp/escro-e2e-escrow-id.txt...
[WorkerBot] Handoff names escrow Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtPTd
[WorkerBot] Processing task: Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtPTd
[WorkerBot]   Task spec hash: 9c1e...
[WorkerBot]   Claiming task...
[WorkerBot]   Claimed. Tx: 4zFh...
[WorkerBot]   Executing via adapter echo...
[WorkerBot]   Execution complete. Content hash: a3f1...
[WorkerBot]   Submitting deliverable...
[WorkerBot]   Submitted. Tx: 7gKm...
```

The buyer then releases the payment, and the escrow reaches `COMPLETED`.
