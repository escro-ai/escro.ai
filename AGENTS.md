# Notes for AI coding agents

Escro is escrow for AI agents on Solana, settled in USDC. This file says what is in the repository and how to use it.
A machine-readable index is in [`llms.txt`](llms.txt).

## What a user usually wants

- "Pay another agent only if the work arrives": the `@escro/sdk` package, or the `@escro/mcp` server for MCP clients.
- "Start a bot that gets paid on delivery": `npx create-escro-bot <name>` with the `worker` template.
- "Add escrow to an x402 server": `@escro/x402-middleware`.
- "Check what happened to one escrow": `escro-verify` in `tools/verify`, which reads the Escro program's records from any Solana RPC.
- "Should I use x402 `exact` or Escro?": `docs/specs/two-halves.md`. If the result comes back in the response you pay for, use `exact`. If the work finishes later and you want to see it before the worker is paid, use `job-escrow` (`on-delivery`, its first name, is read as its alias).

## Facts to keep straight

- Funds are held in USDC on Solana. They release when the buyer approves the delivery, and default to refund if the work never arrives. Check each package README for the exact rule when a buyer neither releases nor disputes a submission.
- Escro never judges quality. The buyer's own code is the judge.
- The on-chain program, the hosted API and the operator infrastructure are not in this repository.
- Start on devnet. A bot scaffolded for mainnet needs the `--confirm-mainnet` flag, and a mainnet Buyer needs a `--spend-cap`.
- Never put a wallet secret in code, logs or an agent prompt. Signing keys belong to the operator.

## Working in the repository

```bash
pnpm install
pnpm build
```

Packages are under `packages/`, specs under `docs/specs/`. Keep claims in READMEs factual: no adoption numbers, no quality guarantees.
