# Billcutter Skills and Playbooks

## Purpose

Defines the portable `SKILL.md` agent workflows and declarative community playbook format in `billcutter` covering 3-tier input discovery, a resilient multi-channel negotiation and claims state machine, post-negotiation bill verification, strict safety hard-stops, and sanitized country/provider starter playbooks.

## Requirements

### Requirement: Portable cross-client Skill Pack covering the 4-stage lifecycle
`billcutter` MUST ship standard `SKILL.md` packages compatible with Claude Desktop, Claude Code, OpenCode Desktop/CLI, Codex CLI, Cursor, Gemini CLI, and Hermes covering: (1) `discount-research` (`skills/discount-research/SKILL.md`, promo, bill, and competitor benchmarking), (2) `billcutter-negotiate` (`skills/billcutter-negotiate/SKILL.md`, resilient multi-channel negotiation, fee-waiver, billing-claim, and cancellation execution), and (3) `billcutter-verify` (`skills/billcutter-verify/SKILL.md`, post-negotiation statement/invoice verification and discrepancy claim initiation).

#### Scenario: Skill pack works without embedding a custom LLM runtime
- **WHEN** a user loads the `billcutter` skills in Claude Desktop or OpenCode connected to `billcutter-agent` and `wa-mcp-gateway` MCP servers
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
`billcutter-negotiate` MUST execute a four-phase workflow—Phase 1 Pre-Briefing (`billcutter_profile_list`, `billcutter_opportunity_list`, `billcutter_case_list`, playbook load, competitor anchor & floor/stretch targets), Phase 2 Resilient WhatsApp Human-Escalation Loop (`wa_mandates_list`, Business Menus via `wa_menu_reply` with `wa_send_text` fallback only on `ERR_UNSUPPORTED_OPERATION`, queue keep-alive replies via `wa_messages_wait`, and bounded re-entry within personal mandate), Phase 3 Multi-Channel Pivot (`web_chat`, `formal_email`, or `phone_human` when WhatsApp bots do not escalate), and Phase 4 Tactical Multi-Round Counter-Offer & Closure recording written terms, `ticket_ref`/`gestionId`, and automatic next-bill verification via `billcutter_case_upsert`.

#### Scenario: WhatsApp persistence loop maintains queue and navigates Business Menus within mandate bounds
- **WHEN** a telecom WhatsApp bot sends an interactive menu and later sends a queue keep-alive message before assigning a human retention advisor
- **THEN** the agent responds using structured `menuOptions` via `wa_menu_reply` (falling back to `wa_send_text` only on `ERR_UNSUPPORTED_OPERATION`), answers the keep-alive prompt to avoid timeout, and halts cleanly if the mandate budget or TTL is reached

#### Scenario: Non-escalating WhatsApp bot triggers clean pivot to web chat or formal email
- **WHEN** a bank's WhatsApp bot refuses human escalation and redirects to online banking or phone support
- **THEN** the skill stops retrying WhatsApp, updates the `billcutter-agent` case channel via `billcutter_case_upsert` to `web_chat`, `formal_email`, or `phone_human`, and presents the prepared negotiation script, BCRA written-claim template, or competitor brief to the user

### Requirement: Non-negotiable security and financial hard-stops during negotiations
Every negotiation skill and playbook MUST enforce mandatory hard-stops: the agent MUST pause and escalate to `awaiting_human` whenever a counterparty requests a password, PIN, banking token/OTP, card CVV, full card PAN, ID photo/biometric verification, or final acceptance of a binding plan change, debit enrollment, or irreversible account/product cancellation, and MUST rely on `wa-mcp-gateway` `pending_approval` and `ERR_SECRET_TRIPWIRE` as technical enforcement backstops.

#### Scenario: Counterparty requests identity token or irreversible cancellation confirmation
- **WHEN** a bank advisor asks for an OTP/token or asks *"¿Confirmás la baja definitiva del servicio?"*
- **THEN** the agent refuses to fabricate or transmit credentials or finalize the irreversible action autonomously, transitions the case to `awaiting_human`, and notifies the user with the exact verbatim offer/terms to confirm manually

### Requirement: Post-negotiation verification skill with ops-profile isolation
`billcutter-verify` MUST run strictly in the `ops` profile (zero WhatsApp send capability), query `billcutter_verification_list` and `billcutter_case_list`, compare the new billing cycle's invoice/statement from Tier 0/1/2 sources against promised terms and `ticket_ref`, persist verification outcomes via `billcutter_verification_record`, and prepare a structured discrepancy `billing_claim` brief via `billcutter_case_upsert` whenever a promised discount, waiver, or cancellation is missing or overcharged.

#### Scenario: Verification flags missing waiver and prepares billing claim without sending messages
- **WHEN** `billcutter-verify` inspects a new bank statement showing a maintenance fee despite an accepted 100% waiver with recorded `ticket_ref`
- **THEN** it records `discrepancy` via `billcutter_verification_record`, creates a `planned` `billing_claim` case via `billcutter_case_upsert`, and presents the discrepancy brief to the owner without invoking any WhatsApp send tool

### Requirement: Declarative community playbook schema and sanitized starter pack
Provider routing MUST live in declarative Markdown files with validated YAML frontmatter under `playbooks/<country>/<provider>.md` decoupled from TypeScript code, and the starter pack MUST ship sanitized Argentina starter playbooks (`movistar`, `galicia`, `santander`, `comafi`, plus additional regional playbooks such as `ar/icbc` and `uy/itau-uy`) validated by automated schema and zero-PII checks in CI.

#### Scenario: Contributor adds or updates a provider playbook without modifying TypeScript
- **WHEN** a community contributor opens a PR adding `playbooks/es/movistar.md` or updating `playbooks/ar/movistar.md`
- **THEN** CI validates the YAML frontmatter schema, required safety hard-stop sections, and zero-PII rules via `npm run lint:playbooks` and `npm run check:pii` without requiring code changes to `billcutter-agent`

#### Scenario: Starter playbooks reflect multi-channel real-world routing without PII
- **WHEN** the Argentina starter playbooks (`movistar`, `galicia`, `santander`, `comafi`) are validated by CI
- **THEN** `movistar` and `galicia` prioritize WhatsApp escalation with Business Menu hints, `santander` documents non-escalating WhatsApp bot redirects and specialist fallback, `comafi` documents web chat plus formal BCRA consumer-regulation email escalation requiring written confirmation and `<CASE_NUMBER>`, and all playbooks pass zero-PII validation
