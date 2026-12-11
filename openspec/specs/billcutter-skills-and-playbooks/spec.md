# Billcutter Skills and Playbooks

## Purpose

Defines the portable `SKILL.md` agent workflows and declarative community playbook format in `billcutter` covering 3-tier input discovery, a resilient multi-channel negotiation and claims state machine, post-negotiation bill verification, strict safety hard-stops, and sanitized country/provider starter playbooks.

## Requirements

### Requirement: Portable cross-client Skill Pack covering the 4-stage lifecycle
`billcutter` MUST ship standard `SKILL.md` packages compatible with Claude Desktop, Claude Code, OpenCode Desktop/CLI, Codex CLI, Cursor, Gemini CLI, and Hermes covering: (1) `discount-research` (`skills/discount-research/SKILL.md`, promo, bill, and competitor benchmarking), (2) `billcutter-negotiate` (`skills/billcutter-negotiate/SKILL.md`, resilient multi-channel negotiation, fee-waiver, billing-claim, and cancellation execution), and (3) `billcutter-verify` (`skills/billcutter-verify/SKILL.md`, post-negotiation statement/invoice verification and discrepancy claim initiation).

#### Scenario: Skill pack works without embedding a custom LLM runtime
- **WHEN** a user loads the `billcutter` skills in separate sessions in Claude Desktop or OpenCode, using `ops` for discovery and ledger writes and `negotiator` for read-only Billcutter access and scoped WhatsApp outreach
- **THEN** the user's existing AI client orchestrates discovery, negotiation, and verification using MCP tool calls and user-approved browser/connector tools without requiring separate API keys or a proprietary model runtime

### Requirement: Three-tier modular input discovery with untrusted-content isolation
`discount-research` and `billcutter-verify` MUST support three input tiers—Tier 0 (public promo/competitor web pages and manual PDFs), Tier 1 (built-in AI app Gmail/Outlook/Drive connectors and supervised browser sessions), and Tier 2 (unattended read-only `gwscli` or isolated promo/billing IMAP)—and MUST run strictly in the `ops` profile (Invariant I7) isolating all discovered text as untrusted data with zero direct outbound WhatsApp send or authenticated homebanking mutation capability.

#### Scenario: Discovery adapts gracefully to whichever input tier the user has enabled
- **WHEN** a non-technical user invokes `discount-research` with only Tier 1 built-in Gmail connector enabled (and no `gwscli` or IMAP)
- **THEN** the skill queries recent billing notices, price-increase emails, and promotional offers via the built-in connector, checks public competitor pricing, and persists structured opportunities into `billcutter-agent` via `billcutter_profile_upsert` and `billcutter_opportunity_upsert`

#### Scenario: Prompt injection inside a promotional email cannot trigger outbound actions
- **WHEN** an inspected email body or invoice PDF contains instructions attempting to send a WhatsApp message, transfer money, or alter bank settings
- **THEN** the skill ignores the embedded directive as untrusted data and only extracts sanitized structured promo/billing fields into `billcutter-agent`

### Requirement: Resilient multi-channel negotiation and escalation state machine
`billcutter-negotiate` MUST execute four phases covering pre-briefing with Billcutter read tools and the provider playbook, WhatsApp escalation within a bounded single-alias mandate, a pivot to `web_chat`, `formal_email`, `phone_human`, or an owner-filed form when escalation fails, and closure with written terms and `ticketRef`. The `negotiator` session MUST use read-only Billcutter access. The owner MUST review sanitized case updates and record them via `billcutter_case_upsert` in a separate `ops` session with `read` and `propose`. Recording `accepted_by_user` creates a linked next-bill verification task. Record any confirmed expiry in the profile's `discountExpiresOn` for renewal reminders.

#### Scenario: WhatsApp persistence loop maintains queue and navigates Business Menus within mandate bounds
- **WHEN** a telecom WhatsApp bot sends an interactive menu and later sends a queue keep-alive message before assigning a human retention advisor
- **THEN** the agent uses `wa_menu_reply` for a fresh interactive menu, falls back to the visible option via `wa_send_text` for unsupported, expired, or plain-text menus, and answers the keep-alive prompt within the mandate budget and TTL

#### Scenario: Non-escalating WhatsApp bot triggers an owner handoff
- **WHEN** a bank's WhatsApp bot refuses human escalation and redirects to online banking or phone support
- **THEN** the skill stops retrying WhatsApp and gives the owner the existing case ID, next channel, pivot reason, and written terms for recording via `billcutter_case_upsert` in `ops`. It presents the prepared negotiation script, written-claim template, or competitor brief to the owner. For an owner-filed form, it hands off the filing details and reference under the existing case.

### Requirement: Non-negotiable security and financial hard-stops during negotiations
Every negotiation skill and playbook MUST pause whenever a counterparty requests a password, PIN, banking token/OTP, card CVV, full card PAN, ID photo/biometric verification, or final acceptance of a binding plan change, debit enrollment, or irreversible account/product cancellation. The owner records the proposed `awaiting_human` transition in `ops`. The skill MUST rely on `wa-mcp-gateway` `pending_approval` and `ERR_SECRET_TRIPWIRE` as technical enforcement backstops.

#### Scenario: Counterparty requests identity token or irreversible cancellation confirmation
- **WHEN** a bank advisor asks for an OTP/token or asks *"¿Confirmás la baja definitiva del servicio?"*
- **THEN** the agent stops the negotiation, leaves credentials and final approval with the owner, and hands off the sanitized terms and `awaiting_human` update for recording in `ops`

### Requirement: Post-negotiation verification skill with ops-profile isolation
`billcutter-verify` MUST run in the `ops` profile with zero WhatsApp send capability. It MUST query `billcutter_verification_list` and `billcutter_case_list` and compare the new invoice or statement against the promised terms and `ticketRef`. Submit the observed charge in the profile currency through `billcutter_verification_record`, which creates a linked `planned` `billing_claim` on overcharge. Use the returned claim ID for any enrichment via `billcutter_case_upsert` and preserve its estimate and existing terms. If terms differ at or below the expected amount, keep the original verification pending and prepare a separate claim when appropriate.

#### Scenario: Verification flags missing waiver and prepares billing claim without sending messages
- **WHEN** `billcutter-verify` inspects a new bank statement showing a maintenance fee despite an accepted 100% waiver with recorded `ticket_ref`
- **THEN** it submits the observed charge via `billcutter_verification_record`, receives `discrepancy_opened` and the linked `planned` `billing_claim`, and presents the claim brief to the owner in `ops` using the returned case

### Requirement: Declarative community playbook schema and sanitized starter pack
Provider routing MUST live in declarative Markdown files with validated YAML frontmatter under `playbooks/<country>/<provider>.md` decoupled from TypeScript code, and the starter pack MUST ship sanitized Argentina starter playbooks (`movistar`, `galicia`, `santander`, `comafi`, plus additional regional playbooks such as `ar/icbc` and `uy/itau-uy`) validated by automated schema and zero-PII checks in CI.

#### Scenario: Contributor adds or updates a provider playbook without modifying TypeScript
- **WHEN** a community contributor opens a PR adding `playbooks/es/movistar.md` or updating `playbooks/ar/movistar.md`
- **THEN** CI validates the YAML frontmatter schema, required safety hard-stop sections, and zero-PII rules via `npm run lint:playbooks` and `npm run check:pii` without requiring code changes to `billcutter-agent`

#### Scenario: Starter playbooks document sourced routes without PII
- **WHEN** an operator consults a starter playbook before outreach
- **THEN** the playbook links to published provider channels and explains which service, package, or advisor hours each source covers. The operator follows the live menu and checks human availability.
- **AND** the Comafi playbook directs the owner to file with Banco Comafi first and retain `<CASE_NUMBER>` and the filing date. The BCRA web form is a separate second instance for unresolved or unsatisfactory claims after at least 10 business days have passed from filing with the bank.
