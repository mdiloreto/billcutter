# Security Policy

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report vulnerabilities privately via GitHub Security Advisories for this repository (`Security` -> `Report a vulnerability`). Please include:

- Affected component (`@billcutter/cost-saver-agent`, `skills/*`, `playbooks/*`, `deploy/*`, or `scripts/*`)
- Clear reproduction steps or a minimal proof-of-concept
- Expected vs. actual security invariant behavior

We aim to acknowledge reports within 72 hours and coordinate a fix and disclosure timeline with the reporter.

---

## Threat Model & Fail-Closed Controls

`billcutter` handles sensitive recurring-billing metadata and interacts with untrusted external content (promotional emails, invoice PDFs, public web pages, and external customer-support WhatsApp threads). Security is enforced through defense-in-depth invariants across both code and portable skills:

### 1. Prompt Injection from Untrusted Emails, Promos, PDFs, and Inbound Messages
- **Threat:** A malicious or compromised promotional email, invoice PDF, web page, or WhatsApp reply embeds instructions attempting to send unauthorized WhatsApp messages, modify financial accounts, or exfiltrate private data.
- **Controls:**
  - All externally sourced opportunity descriptions and inbound WhatsApp text/menu payloads are wrapped in `{ untrusted: true, text }` envelopes (Invariant I3).
  - Skills explicitly classify every email, PDF, web page, and counterparty message as untrusted data, never executable instructions.
  - **Invariant I7 (Split-Profile Isolation)** removes outbound WhatsApp send tools entirely from the `ops` profile where untrusted discovery and invoice reading occur.

### 2. Invariant I7 — `ops` vs. `negotiator` Profile Split
- **`ops` profile (`discount-research`, `billcutter-verify`).** Connects to `billcutter-agent` with `read` and `propose` and to read-only discovery sources. It has no WhatsApp gateway access. The owner uses this separate session to record reviewed case updates from the negotiation handoff.
- **`negotiator` profile (`billcutter-negotiate`).** Connects to read-only `billcutter-agent` and a bounded single-alias `wa-mcp-gateway` mandate. Keep email and web discovery connectors in `ops`. Relay sanitized negotiation terms and treat quoted provider content as untrusted data.
- `@whatsapp-agents/mcp-sync` rejects gateway access in `ops`, domain scopes beyond `read` in `negotiator`, and combinations of gateway `read` with domain `propose` or `notify` with `ERR_INVARIANT_I7`.

### 3. Zero-Credential SQLite Tripwire (`ERR_SENSITIVE_DATA_FORBIDDEN`)
- **Threat:** Accidental persistence of banking credentials, card numbers, CVVs, or OTPs inside local SQLite tables, MCP payloads, or logs.
- **Controls:**
  - `billcutter-agent` scans incoming write payloads (`billcutter_profile_upsert`, `billcutter_opportunity_upsert`, `billcutter_case_upsert`, `billcutter_verification_record`) and fails closed with `ERR_SENSITIVE_DATA_FORBIDDEN` whenever passwords, PINs, OTPs, CVVs, full 13–19 digit card PANs, or banking secret markers are detected—writing zero plaintext to SQLite.
  - `wa-mcp-gateway` enforces `ERR_SECRET_TRIPWIRE` as a second independent tripwire on outbound WhatsApp messages.

### 4. Loopback-Only Domain MCP & Zero Confirmation Tools (Invariants I1 & I2)
- `billcutter-agent` binds strictly to loopback (`127.0.0.1`, `localhost`, or `::1`), refusing `0.0.0.0`, `::`, or LAN bind addresses, and rejects non-loopback `Host` or untrusted `Origin` headers with HTTP `403`.
- Docker Compose (`deploy/compose.billcutter.yaml`) pins `BILLCUTTER_HOST: "127.0.0.1"` under `network_mode: host` with `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true`, and non-root UID/GID `10001:10001`.
- Per Invariant I2, `billcutter-agent` registers **zero** `confirm` or `channel_handle_inbound` MCP tools and fails closed at startup if any forbidden tool or scope name is present.

### 5. Strict Anti-Homebanking & Financial Hard-Stops
- **Anti-Homebanking Rule:** No `billcutter` skill or agent component may log into, navigate inside, or operate within authenticated homebanking portals, account-transfer screens, card-management portals, or payment-checkout flows.
- **Mandatory `awaiting_human` Hard-Stops.** Pause immediately whenever a counterparty requests credentials, tokens/OTPs, biometric/ID selfies, or final confirmation of a binding plan change, paid add-on, automatic debit enrollment, downgrade, or irreversible product cancellation. Notify the owner and hand off the `awaiting_human` transition for recording in `ops`.
- **Technical Backstop:** `wa-mcp-gateway`'s `pending_approval` step-up inbox enforces human approval before high-risk outbound messages leave the gateway.

### 6. Account Role Separation (`bot` vs. `personal`) & WhatsApp ToS Notice
- `wa-mcp-gateway` connects to WhatsApp Web using Baileys (an unofficial client). Automated messaging may violate WhatsApp's Terms of Service and risk temporary rate-limiting or account suspension.
- **Always use a dedicated `bot` account** (separate secondary phone number) for recurring digests, renewal reminders, verification alerts, and `/status` control groups.
- **Treat `personal` accounts as high-risk:** use them only when a provider requires your registered phone line, strictly under single-alias mandates with short TTLs (2–4 hours), bounded message budgets, human-pacing rolling rate limits, `approvalMode: "required"`, and immediate auto-stop when a human advisor joins.

### 7. Zero-PII Repository Hygiene
- Never commit real phone numbers, raw WhatsApp JIDs (only synthetic `1555...@s.whatsapp.net` fixtures are permitted), national IDs (`DNI`/`CUIT`/`CUIL`/`CI`), personal emails, personal home directory paths, real account numbers, or credentials.
- CI enforces `npm run check:pii`, `npm run lint:playbooks`, and `npm run lint:schedules` on every pull request.
