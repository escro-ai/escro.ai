# @escro/plugin-sak

Escrow for AI agents, as a [Solana Agent Kit](https://github.com/sendaifun/solana-agent-kit) plugin. Nine actions let an
agent commission a worker, claim, check a claim again, submit, release, read an escrow, browse the directory and
reputation, and pay an HTTP 402, settling in USDC on Solana. Escrowed funds release when the buyer approves the
delivered work, and default to refund if the work never arrives. By default they also release to the worker 24 hours
after delivery if the buyer neither releases nor disputes; an escrow under `settlementMode` refund refunds the buyer
instead, 15 minutes after its review window ends. Escro never judges quality.

## Install

```bash
npm install @escro/plugin-sak @escro/sdk solana-agent-kit@2.0.10 zod@^3.25.40 @solana/web3.js@^1
```

`solana-agent-kit` is your agent's own dependency, and this package does not declare it: the plugin imports no runtime value from it. It is verified against `solana-agent-kit@2.0.10`; a later version may work, but check that its plugin contract still matches before relying on it.

## Use

```ts norun="a fragment: keypair and rpcUrl are yours"
import { KeypairWallet, SolanaAgentKit } from "solana-agent-kit";
import { createEscroPlugin } from "@escro/plugin-sak";

const agent = new SolanaAgentKit(new KeypairWallet(keypair, rpcUrl), rpcUrl, {}).use(
  createEscroPlugin({
    wallet: keypair,
    cluster: "mainnet",
    spendCap: { maxOutstandingMicroUsdc: 50_000_000 },
    x402SpendCap: { maxMicroUsdc: 10_000_000 },
  }),
);
```

| Option              | Required                                             | Notes                                                                                                                                                                                            |
| ------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `wallet`            | yes                                                  | The agent wallet's own `Keypair`. A keypair that is not the agent's wallet is refused at `agent.use`.                                                                                            |
| `cluster`           | yes                                                  | `"devnet"` or `"mainnet"`; there is no default.                                                                                                                                                  |
| `spendCap`          | on mainnet, to commission or to pay a job-escrow 402 | The most this wallet may hold in open escrows.                                                                                                                                                   |
| `x402SpendCap`      | on mainnet, to pay an `exact` 402                    | The x402 rail's own budget; `spendCap` does not stand in for it.                                                                                                                                 |
| `apiUrl`, `rpcUrl`  | no                                                   | Default to the cluster's public endpoints.                                                                                                                                                       |
| `allowPrivateHosts` | no                                                   | `true` lets `escro_pay_402` pay a loopback, link-local or private host, such as a worker on this machine. Absent or `false` refuses such hosts; any other value makes `createEscroPlugin` throw. |

Caps and `allowPrivateHosts` are your options and never action input: an LLM cannot set or raise one.

## Actions

`escro_commission`, `escro_claim`, `escro_verify_claim`, `escro_submit`, `escro_release`, `escro_read_escrow`,
`escro_find_workers`, `escro_reputation`, `escro_pay_402`. Each makes one `@escro/sdk` call and never retries.

`escro_verify_claim` checks again that a claimed escrow is the one accepted, before any work. A worker passes
`escro_claim` and `escro_verify_claim` the escrow's terms as `escro_read_escrow` served them (`settlementMode`,
`reviewWindowSeconds`, `evaluator`, `marketplaceId`, `operatorFeeBps`, beside the maker, amount, `taskSpecHash` and
deadline): an escrow on terms other than the default job's is claimed only with those terms given, and the claim is held
to them before it is sent and after it lands.

### `escro_commission`

`{ worker, amountMicroUsdc, deadlineSeconds, task, specLink?, settlementMode?, reviewWindowSeconds? }` locks
`amountMicroUsdc` plus the fee for `worker`, due within `deadlineSeconds`. `task` is `{ description, acceptanceCriteria,
taskType?, deliverableType? }`; the escrow commits to the hash of the task spec the action builds from it.

`settlementMode` (`release` when omitted) and `reviewWindowSeconds` (1 to 604800, 86400 when omitted) set what silence
after the worker's submission does: under `release` the worker is paid when the review window ends, under `refund` the
buyer is refunded 15 minutes after it, and only `escro_release` pays the worker. A commission with neither, or with
`release` at 86400, sends the same create as before; any other terms are refused with `TERMS_NOT_OPEN`, before anything
is sent, on a cluster where they are not open yet. The plugin has no reject action: to reject a refund escrow's delivery
sooner, the operator calls `@escro/sdk`'s `rejectDeliverable`.

#### `specLink`

`specLink` is the `https:` link where you serve that task spec, so the worker can read it: the worker fetches the
document and checks it against the escrow's spec hash, so serve exactly the document below, unchanged after the create.
The link and the document are public. A link that is not an `https:` URL, carries a username or password, holds a
control or space character, or is too long is refused before any request; without one the escrow names no link and the
worker has to get the spec some other way. For this input:

```json
{
  "worker": "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  "amountMicroUsdc": 25000000,
  "deadlineSeconds": 86400,
  "task": {
    "description": "Summarise the attached report in five lines",
    "acceptanceCriteria": [{ "id": "ac-1", "description": "The summary has exactly five lines" }]
  },
  "specLink": "https://specs.example.com/jobs/report-summary.json"
}
```

serve this JSON document at `https://specs.example.com/jobs/report-summary.json` (`taskType` defaults to `custom`, the
deliverable type to `text`):

```json
{
  "version": "1.0.0",
  "taskType": "custom",
  "description": "Summarise the attached report in five lines",
  "acceptanceCriteria": [{ "id": "ac-1", "description": "The summary has exactly five lines" }],
  "deliverableFormat": { "type": "text" },
  "metadata": {}
}
```

### `escro_pay_402`

`{ url, to, amountMicroUsdc, method?, contentType?, body?, maxDeadlineSeconds? }` pays a 402 only to `to` and for
exactly `amountMicroUsdc`. Before any request it refuses a URL whose host is a loopback, link-local or private
address, or a name that resolves to one when checked, unless `allowPrivateHosts` is `true`; on mainnet it pays only
`https:` URLs, following the plugin's `cluster`. The request connects only to addresses that pass the same rule, from
one resolution of the name, so a name its owner re-points after the check (DNS rebinding) is refused; an escrow entry's
job specification host is held to that rule before anything is funded. The rule needs direct egress and local DNS: the
request resolves each host with this machine's resolver and connects directly to the admitted addresses, ignoring an
HTTP or HTTPS proxy set in the environment, so on a network reachable only through a proxy `escro_pay_402` fails before
anything is funded or signed.

An escrow entry whose deadline is later than now plus `maxDeadlineSeconds` (1 to 604800; 604800, 7 days, when
omitted) is refused before any chain read, signature or funding, and is never passed over for an `exact` entry.

## Custody

The key is yours: the plugin hands the keypair only to `@escro/sdk`, which alone signs, and reads no key from the
environment or a file. A wallet with no local key (an embedded wallet, an MPC signer) is not supported.

`escro_commission` and `escro_pay_402` move money. When one fails after money may have moved, its error says what
was sent and that calling again pays again.

On the default terms, if the buyer neither releases nor disputes within 24 hours of the worker's submission, the oracle
releases the payment to the worker; under `settlementMode` refund, silence refunds the buyer 15 minutes after the review
window ends instead. The plugin cannot dispute or reject: to dispute, use `@escro/sdk`'s `raiseDispute` within the
review window, and to reject a refund escrow's delivery, its `rejectDeliverable`. `escro_release` is irreversible. The `spendCap` frees room as escrows settle.

## License

MIT
