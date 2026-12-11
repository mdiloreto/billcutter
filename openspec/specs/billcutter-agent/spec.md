# Billcutter Agent

## Purpose

Defines `billcutter-agent`, the deterministic Node.js domain agent in the public `billcutter` repository built on `@whatsapp-agents/sdk` that owns local SQLite state, scoped `billcutter_*` Domain MCP tools, and IANA-scheduled verification, renewal, and benefit-digest workflows across the complete 4-stage cost-saving lifecycle.

## Requirements

### Requirement: Zero-credential user service and benefit profile ledger
`billcutter-agent` MUST persist a local SQLite profile of the user's financial institutions, cards/tiers, telecom/ISP/utility services, current monthly billing amounts, active discounts, and renewal dates via `billcutter_profile_upsert` and `billcutter_profile_list`, and MUST reject or strip sensitive credential fields (passwords, PINs, CVVs, full 13–19 digit card PANs, or OTPs) so banking secrets never enter SQLite, MCP payloads, or logs.

#### Scenario: User profile records banks and telco plans without storing secrets
- **WHEN** a user or AI client registers services such as `"Santander Platinum"`, `"Galicia Eminent"`, and `"Movistar Fiber + Mobile"` with current monthly cost and discount expiry date via `billcutter_profile_upsert`
- **THEN** `billcutter-agent` stores structured non-sensitive metadata and returns opaque profile item IDs readable via `billcutter_profile_list`

#### Scenario: Secret/PAN tripwire blocks accidental credential storage
- **WHEN** an MCP call attempts to store text matching a card PAN, CVV pattern, or password/OTP credential marker in a profile note or case log
- **THEN** `billcutter-agent` rejects the write with `ERR_SENSITIVE_DATA_FORBIDDEN` and writes zero plaintext to SQLite

### Requirement: Structured promo, rebate, and competitor opportunity catalog
`billcutter-agent` MUST expose scoped Domain MCP tools (`billcutter_opportunity_upsert`, `billcutter_opportunity_list`) to record and query discovered promotions, card rebates/cashback caps, retention benchmarks, and competitor pricing offers with source tier (`public_web`, `builtin_connector`, `browser_supervised`, `mail_readonly`, `manual`), validity window, applicable days of week, and deduplication keys, wrapping all externally sourced descriptions with `{ untrusted: true, text }`.

#### Scenario: Discovered promos deduplicate cleanly and preserve untrusted framing
- **WHEN** a discovery skill calls `billcutter_opportunity_upsert` with the same bank supermarket rebate twice from two different sources (public web and read-only mail)
- **THEN** `billcutter-agent` merges the record under its canonical deduplication key and returns externally sourced fields wrapped in `{ untrusted: true, text }` from `billcutter_opportunity_list`

### Requirement: Multi-channel negotiation, claim, and cancellation case ledger
`billcutter-agent` MUST persist savings cases (`negotiation`, `fee_waiver`, `billing_claim`, `product_cancellation`) via `billcutter_case_upsert` and `billcutter_case_list` across channels (`whatsapp`, `web_chat`, `formal_email`, `phone_human`), tracking channel transition history, lifecycle state, ticket reference (`ticket_ref` / `gestionId`), baseline vs. achieved price/discount, validity window, and estimated savings (summarized via `billcutter_savings_summary`).

#### Scenario: Case transitions cleanly across channels when WhatsApp bot cannot escalate
- **WHEN** a `Santander` fee-waiver case starts on `whatsapp`, hits a non-escalating bot, and pivots via `billcutter_case_upsert` to `web_chat` (online banking chat) where a 100% 12-month waiver with ticket number is obtained
- **THEN** `billcutter-agent` preserves the full channel-transition audit trail, records the ticket number and 12-month expiry, computes estimated savings for `billcutter_savings_summary`, and schedules both a next-bill verification check and a pre-expiry renewal reminder

### Requirement: Post-negotiation next-bill verification workflow
Whenever a case enters `accepted_by_user` with a promised discount, fee waiver, or cancellation, `billcutter-agent` MUST automatically create a linked **Bill Verification Task** (queryable via `billcutter_verification_list` and updated via `billcutter_verification_record`) scheduled for the next billing cycle date so the user or `billcutter-verify` skill verifies on the next invoice/statement that the promised charge or `$0` waiver was actually applied, opening a follow-up `billing_claim` if discrepant.

When creating a verification for a linked service profile, `billcutter-agent` MUST accept an optional `comparisonAmountMinor` paired with sanitized `comparisonEvidence`. That immutable amount represents the documented tax-inclusive charge that would apply without the change for the same service, currency, and billing period. The agent MUST create a verified savings event only when the observed bill conforms to the promise and is lower than the saved comparison. The summary MUST report stored events whose amount or currency cannot be reconciled with a documented comparison and verified charge in `legacyByCurrency` and exclude them from verified totals.

#### Scenario: A conforming bill does not reduce the cost
- **WHEN** the supported comparison is ARS 5,600 and both the accepted and observed amounts are ARS 6,000
- **THEN** the agent marks the bill verified and creates no savings event

#### Scenario: A verified bill is submitted again
- **WHEN** the same verification is submitted again
- **THEN** the agent returns the existing result for the same observed amount or rejects a different amount without recording another result or opening a claim

#### Scenario: Next-bill verification triggers after billing date and flags discrepancy
- **WHEN** the scheduled next-statement date arrives for an accepted discount case and verification has not yet been marked `verified` via `billcutter_verification_record`
- **THEN** the IANA scheduler emits a single idempotent reminder via the configured Notification Sink asking to check the new invoice/statement against the recorded promised amount and ticket number

### Requirement: Versioned savings evidence and reporting

`billcutter_savings_evidence_record` MUST store explicit evidence for an accepted, verifying, verified, or closed case linked to a profile with the same provider and currency. It MUST require sanitized observed and comparison invoice references, tax-inclusive minor-unit amounts for the stated cycle, a completeness flag, and inclusive calendar dates. A complete monthly cycle MUST span 28–31 days and a complete annual cycle MUST span 365–366 days. The first equivalent attestation MUST preserve the stable profile ID, snapshotted provider, currency, case expiry, and any submitted notes. Exact retries and equivalent attestations across cases MUST return the existing record. A conflicting or incomplete attestation MUST be retained with its notes, and the write MUST leave the original verification and case state intact.

`billcutter_savings_report` MUST expose version 2 per-currency totals and counts of distinct, conflicting, and incomplete attestations for ended billing periods as of a supplied date or local today. Amounts that exceed JavaScript's safe integer range MUST use exact decimal strings in minor units. An optional provider filter MUST use the snapshotted provider. Distinct attestations in the same profile and currency with overlapping dates or the same observed invoice reference MUST be excluded from savings. Each complete, conflict-free period MUST contribute only its positive comparison-minus-observed difference to realized savings. Existing savings events and verification states MUST remain independent of version 2 evidence.

The report MUST project at most one active rate per profile from its latest regular evidence. It MUST require explicit snapshotted terms valid through the cutoff date, inclusive, and two consecutive complete conflict-free monthly cycles for the same provider and currency with the same nonnegative difference, or one complete conflict-free annual cycle. It MUST annualize the monthly rate by a factor of 12 and use an annual cycle's difference directly. One-time evidence MUST contribute only to realized savings. An incomplete or conflicting latest regular cycle MUST suppress projection. The on-demand digest text and WhatsApp `/status` MUST use these version 2 totals.

#### Scenario: The same invoice is linked to more than one case
- **WHEN** the same complete attestation is recorded for two cases linked to the same profile
- **THEN** the agent counts it once and preserves the initial provider and expiry snapshot

#### Scenario: A reported invoice conflicts with another submission
- **WHEN** two distinct attestations in the same profile and currency share a billing day or reuse an observed invoice reference
- **THEN** the agent retains both attestations and excludes both from totals when their periods have ended by the report cutoff

### Requirement: Automated IANA-scheduled renewal reminders and benefit digests
`billcutter-agent` MUST run deterministic IANA-timezone schedules (zero LLM token cost) via `@whatsapp-agents/sdk` (inspectable via `schedule_status` and triggerable for proactive delivery via `billcutter_digest_enqueue`) to emit: (1) renewal reminders `N` days (default 15 days) before any active discount or fee waiver expires, (2) overdue next-bill verification alerts, and (3) optional weekly/daily digests matching active promos to the user's registered cards/banks, delivered strictly to the user's configured Notification Sinks (`whatsapp-group`, `whatsapp-dm`, `mcp-pull`, `ics-calendar`).

#### Scenario: Renewal reminder fires once at T-15 days before discount expiry
- **WHEN** an active 6-month telco discount is 15 days from expiration in the user's configured IANA timezone
- **THEN** `billcutter-agent` dispatches one idempotent renewal alert containing the provider, current negotiated price, expiry date, and suggested next command/skill to initiate renegotiation

#### Scenario: Human-device WhatsApp command queries status or queues renewal intent
- **WHEN** the owner sends `/status`, `/promos`, or `/renew <provider> [--profile <id>]` from their own device (`origin === "device"`) in the dedicated `bot` savings group
- **THEN** `billcutter-agent` replies with a bounded summary or records a `planned` renewal case for the selected profile without autonomously initiating outbound provider messages
- **AND** if several profiles match the provider, a missing or mismatched profile selection leaves the ledger unchanged

### Requirement: Strictly scoped billcutter Domain MCP surface
`billcutter-agent` MUST expose a loopback Domain MCP server (`127.0.0.1:<port>/mcp`) with strict `read`, `propose`, and `notify` scopes covering `billcutter_profile_list`, `billcutter_opportunity_list`, `billcutter_case_list`, `billcutter_verification_list`, `billcutter_savings_summary`, `billcutter_savings_report`, `schedule_status` (`read`), `billcutter_profile_upsert`, `billcutter_opportunity_upsert`, `billcutter_case_upsert`, `billcutter_verification_record`, `billcutter_savings_evidence_record` (`propose`), and `billcutter_digest_enqueue` (`notify`), MUST register zero confirmation or irreversible-cancellation tools, and MUST satisfy Invariants I1–I5.

#### Scenario: Read-only dashboard caller cannot mutate cases or opportunities
- **WHEN** `control-center` connects to `billcutter-agent` with a `read`-only bearer token
- **THEN** the server lists and allows only the `read` tools, including `billcutter_savings_report`, and denies calls requiring `propose` or `notify`
