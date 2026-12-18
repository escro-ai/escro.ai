# Changelog

## 0.3.0 (2026-12-17)

### Changed

- `createX402Menu` refuses at build a route whose terms are not the default job's (`refund`, or
  `release` at a window other than 86400) on a cluster whose `ESCROW_TERMS_OPEN` entry is false,
  naming the route and the cluster: no buyer funds such a route there. A new optional `termsOpen`
  table (its type exported as `MenuTermsOpen`; default the SDK's `ESCROW_TERMS_OPEN`) lets a worker on a local validator serve one; it
  narrows what the menu advertises and opens nothing for buyers.

## 0.2.0 (2026-12-06)

### Added

- A route takes `settlementMode`, `reviewWindowSeconds` and `evaluators` (profile `job-escrow-svm-2`),
  validated at `createX402Menu`: a `refund` window from `MIN_REVIEW_WINDOW_SECONDS` to
  `MAX_REVIEW_WINDOW_SECONDS`, a `release` window from 86400; 1 to 3 distinct evaluators, never
  `payTo`, and under `release` only `["client"]`. Every escrow entry the route's 402 carries them,
  its `fund` step names `create_escrow_with_terms` for any route but `release` at 86400, and a
  `refund` claim's `PAYMENT-RESPONSE` adds the judge's `reject_deliverable` step. A paid request is
  verified against the route's terms, and the read after the claim checks the route's mode and
  window and the evaluator the verifier accepted. A route with none of the three answers as before.

### Changed

- Every 402 lists the escrow entry twice: the `job-escrow` entry first and, directly after it, the
  same entry written `on-delivery`, differing in `scheme` alone, so a buyer that reads only
  `on-delivery` entries (every published `create-escro-bot` buyer) still hires. The `exact` entries
  follow as before. The copy goes when the alias retires, in a later minor release.
- A payment under `job-escrow` or `on-delivery` is the menu's own: verified against the entry the
  menu rebuilds and claimed once per escrow, whichever name presents it. 0.1.x answered a
  `job-escrow` payment 402 with no verify and no claim. Neither name is passed on to the next
  handler, even where a route's `exact` configuration holds an entry of that scheme; an undecodable
  header passes on only where the route configures an entry of another scheme.
- The menu's reasons are named `invalid_job_escrow_svm_*`, as `@escro/sdk` 0.6.0 names them: the
  402's `invalid_job_escrow_svm_deadline`, the 409's `invalid_job_escrow_svm_claim_failed` and
  `invalid_job_escrow_svm_escrow_changed`, the poll's 403 `invalid_job_escrow_svm_payload`,
  `invalid_job_escrow_svm_escrow_address_mismatch` and `invalid_job_escrow_svm_buyer_mismatch`. They
  were `invalid_on_delivery_svm_deadline`, `invalid_on_delivery_svm_claim_failed`,
  `invalid_on_delivery_svm_escrow_changed`, `invalid_on_delivery_svm_payload`,
  `invalid_on_delivery_svm_escrow_address_mismatch`, `invalid_on_delivery_svm_buyer_mismatch`.
- The 402 grows by about 0.8 KB: about 2.3 KB for a default route, 2.7 KB with `settleExact`, 3.5 KB
  for the kit's discovery example and 6.7 KB with every discovery field at its cap. The paid request
  does not grow. Behind nginx with a 4 KB `proxy_buffer_size`, a discovery route whose origin is
  some 70 characters longer than the README's example needs `proxy_buffer_size 8k`.
- Released as 0.2.0 with `@escro/sdk` 0.6.0, never as a 0.1.x, and the two move together: SDK 0.6.0
  beneath middleware 0.1.x invites a payment it refuses (the 402 offers `job-escrow`, which 0.1.x's
  router answers 402 with no verify and no claim), and pnpm only warns on the peer mismatch.

## 0.1.1

### Security

- The menu starts work only on the escrow it verified. Until now a buyer could cancel a FUNDED
  escrow and create another at the same address, on other terms, between the menu's check of the
  paid request and its claim landing: the claim then landed on the new escrow and the menu handed
  that job off to be worked. On every route to the hand-off (the default claim, a custom `claim`
  hook, a claim that threw and is found landed later) the menu now reads the claimed account with
  `@escro/sdk`'s `verifyClaimedEscrow` before it asks the API to record the claim: it must be
  IN_PROGRESS, assigned to `payTo`, and hold the paying buyer, the route's price, the entry's spec
  hash and a deadline inside the route's window (reckoned from when the menu decided to claim), on
  the default job's terms.
- 0.1.0 starts work on a claimed escrow without re-reading its terms; upgrade to 0.1.1, and its
  peer `@escro/sdk` with it: 0.5.3 and earlier start work on a claimed escrow without re-reading
  its terms; upgrade to 0.5.4.

### Added

- A definitive refusal records the job `failed` with the refused field as `JobRecord.refused`, and
  every presentation of it is answered 409 `invalid_on_delivery_svm_escrow_changed`. When the
  claimed account cannot be read the buyer gets a 503 (`claim_unavailable`) and the claim is checked
  again on its next presentation. `onClaimed` never runs for a refused claim.
- `onClaimRefused({ escrow, definitive, field })`: called once for each refusal the menu's own
  check makes after a claim resolved (never for a `ClaimBindingError` the claim threw, the default
  `claimTask` included, which is answered the same way); a throw is logged and changes no answer.
- `ClaimHookJob.accepted`: the menu's decision (the paying buyer, the route's price, the entry's spec
  hash and the deadline window). The default claim is `escro.claimTask(escrow, { accepted })`.

### Changed

- Peer-depends on `@escro/sdk ^0.5.4`, the release that exports `verifyClaimedEscrow` and
  `ClaimBindingError`.

## 0.1.0

### Added

- The 402 menu: `createX402Menu`, the `./express` handler and the `./fastify` plugin.
- `bazaar` on a route and `service` (`serviceName`, `tags`, `iconUrl`) on the menu: every 402 of
  the route carries the declaration as `extensions.bazaar` beside `extensions.escro`, and its
  `resource` the service metadata; a paid `exact` request forwards the menu's own declaration and
  resource to the facilitator, so a discovery catalog can list the route. `createX402Menu` refuses
  a declaration over 1 024 bytes and service metadata a catalog would drop, naming the field. A
  route without `bazaar` carries no `extensions.bazaar`, and on a menu without `service` its
  `resource` names no service metadata. See the README's Discovery.
- `settleExact` on a route and `facilitator` (with `facilitatorCacheMs`) on the menu: the menu
  offers an `exact` entry it builds itself beside `on-delivery`, settles a payment of it through the
  facilitator, and answers the paid request with your `serve`'s answer and the settlement's
  `PAYMENT-RESPONSE`. A route without `settleExact` offers no `exact` entry the menu builds: its
  402 lists the `on-delivery` entry and any `exact` entries the route declares itself. See the
  README's `exact` entries.
- `createX402Menu` refuses a route `description` that is empty, over 500 UTF-8 bytes, or holds a
  control character or a lone surrogate, naming the field.
- The 402's `extensions.escro.schema` is a reference to the published schema,
  `{"$ref": "https://escro.ai/schemas/escro-extension/0.4.json"}`. A default route's 402 is about
  1.5 KB and the buyer's echoing paid request about 2.0 KB, under the nginx and Apache default line
  limits. A paid request is claimed whatever `schema` it echoes. See the README's header sizes
  behind a proxy.
