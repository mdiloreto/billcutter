# billcutter

[Español (Latinoamérica)](README.es.md)

Open-source recurring-bill negotiation, fee-waiver, billing-claim, and promotion-discovery agent built on [`@whatsapp-agents/sdk`](https://github.com/mdiloreto/whatsapp-agents) and [`wa-mcp-gateway`](https://github.com/mdiloreto/wa-mcp-gateway) V1.2.

`billcutter` combines a deterministic, zero-LLM-token local Node.js domain agent (`@billcutter/cost-saver-agent`), a portable cross-client `SKILL.md` pack (for Claude Desktop, Claude Code, OpenCode, Codex CLI, Cursor, Gemini CLI, and Hermes), and declarative zero-PII community playbooks so you can cut recurring telecom, bank, utility, insurance, and subscription bills using your existing AI subscription—with zero custom LLM API keys and strict fail-closed security guardrails.

---

## Ecosystem Architecture (Layer 3 of 3)

The open-source ecosystem is organized into three independent MIT-licensed repositories with strictly acyclic one-way dependencies:

```text
Layer 1: wa-mcp-gateway        (Domain-agnostic WhatsApp MCP infrastructure & Owner HTTP Bridge)
            ▲
            │ MCP V1.2 + Opt-In Owner HTTP Bridge (127.0.0.1:8790)
            │
Layer 2: whatsapp-agents       (@whatsapp-agents/sdk, mcp-sync, create-wa-agent, Control Center)
            ▲
            │ @whatsapp-agents/sdk + @whatsapp-agents/mcp-sync
            │
Layer 3: billcutter            (This repo: cost-saver-agent, portable SKILL.md pack, playbooks)
```

---

## 4-Stage Cost-Saving Lifecycle

`billcutter` closes the full accountability loop across recurring bills and promotions:

1. **Discover (`discount-research` — `ops` profile):** Progressive 3-tier discovery (Tier 0 manual bills/public web, Tier 1 built-in AI app connectors/supervised read-only browser, Tier 2 local Gmail or Outlook CLI, or scoped read-only IMAP) collects recurring costs, fee increases, bank/card promos, and competitor retention anchors into `billcutter-agent`.
2. **Negotiate / Pivot (`billcutter-negotiate` — `negotiator` profile):** Navigate WhatsApp Business Menus, answer queue keep-alives within a bounded mandate, and pivot to `web_chat`, `formal_email`, or `phone_human` if the bot cannot escalate. Capture the written terms and `<CASE_NUMBER>` and hand sanitized case updates to the owner for recording in a separate `ops` session.
3. **Verify Next Bill (`billcutter-verify` — `ops` profile):** Compare the next invoice with the promised tax-inclusive amount and written terms. Recording an overcharge opens a linked `planned` `billing_claim`. For a terms mismatch without an overcharge, the verification stays pending for review in `ops`.
4. **Renew T-15d (`billcutter-agent` IANA Scheduler — zero LLM tokens):** The local SQLite scheduler reads the profile's `discountExpiresOn` and sends idempotent renewal alerts using the configured lead time (15 days by default). It also sends overdue next-bill verification alerts and optional weekly card/bank benefit digests to your configured Notification Sinks (`whatsapp-group`, `whatsapp-dm`, `mcp-pull`, `ics-calendar`).

The savings evidence report totals documented billing periods once per service.
It shows realized savings and active projections by currency in the on-demand
digest and WhatsApp `/status`. [Recording and reporting savings evidence](#savings-evidence)

---

## Architecture & Security Boundaries

All components inherit the fail-closed security invariants (I1–I9) from `@whatsapp-agents/sdk` and `wa-mcp-gateway`:

- **Invariant I7 — `ops` and `negotiator` Profile Isolation.** Discovery, verification, and owner-reviewed ledger updates use Billcutter's `read` and `propose` scopes in `ops`, which has no WhatsApp access. Outbound provider outreach uses the separate `negotiator` profile with read-only Billcutter access and a WhatsApp mandate scoped to a single verified provider alias. Keep email, invoice, and web discovery tools in `ops`.
- **Zero-Credential Tripwire (`ERR_SENSITIVE_DATA_FORBIDDEN`) & Strict Anti-Homebanking Rule:** `billcutter-agent` inspects every write and rejects passwords, PINs, OTPs, CVVs, full 13–19 digit card PANs, or banking secrets with `ERR_SENSITIVE_DATA_FORBIDDEN` before touching SQLite (`wa-mcp-gateway` enforces `ERR_SECRET_TRIPWIRE` on outbound messages). Skills strictly forbid logging into authenticated homebanking portals or touching payment/transfer screens.
- **Account Role Separation (`bot` vs `personal`, Invariant I8):** Recurring digests, renewal reminders, and `/status` control groups use a dedicated `bot` account by default. Provider negotiations that require your registered line use a `personal` account only under short-lived, single-alias, human-paced mandates with explicit risk warnings.
- **Human-Approval Hard-Stops (`awaiting_human` and Zero `confirm` Tools, Invariant I2).** Pause before any binding plan change, paid add-on, debit enrollment, or service cancellation and hand the owner the `awaiting_human` update for `ops`. Billcutter exposes zero confirmation or irreversible-cancellation tools. WhatsApp step-up approvals run through the gateway's `pending_approval` inbox.
- **Loopback-Only Domain MCP (Invariant I1):** `billcutter-agent` binds strictly to `127.0.0.1:8796` (exposing `/mcp` and `/healthz`), rejecting non-loopback `Host` and untrusted `Origin` headers with HTTP `403`.

See [`SECURITY.md`](SECURITY.md) for the full threat model, vulnerability reporting process, and WhatsApp Terms of Service notice.

---

## Quickstart

Before starting the agent with either option, run `export BILLCUTTER_READ_TOKEN="$(openssl rand -hex 32)"` in the same shell to generate a local read-only MCP token. Configure the required scope tokens before connecting MCP clients.

For CLI deployments that set `WA_GATEWAY_URL`, use a reactive gateway token with an explicit read alias scope. When you set `BILLCUTTER_PULL_ALIAS_IDS`, the token's read aliases must match that comma-separated set exactly. The CLI checks the scope before serving MCP or starting gateway loops.

### Option A — Desktop Tier 1 via Control Center & `mcp-sync`

1. Start `wa-mcp-gateway` V1.2 (with Owner HTTP Bridge on `127.0.0.1:8790`) and `@whatsapp-agents/control-center` (`http://127.0.0.1:8795`) from [`whatsapp-agents`](https://github.com/mdiloreto/whatsapp-agents).
2. Build and start `billcutter-agent` on loopback `127.0.0.1:8796`:

```bash
npm ci --ignore-scripts
npm run build
BILLCUTTER_HOST=127.0.0.1 BILLCUTTER_PORT=8796 \
  npx --workspace @billcutter/cost-saver-agent billcutter-cli serve
```

3. Prepare separate `mcp-sync` config files for `ops` and `negotiator`. Point both Billcutter entries at `http://127.0.0.1:8796/mcp`. Give `ops-servers.json` the `read` and `propose` scopes with a proposal token. Give `negotiator-servers.json` the `read` scope with a read-only token, and configure the gateway mandate token for one verified provider alias. Build the linked `whatsapp-agents` checkout with `npm ci --ignore-scripts` and `npm run build`. Set `WA_AGENTS_DIR` to that checkout to preview each profile and its skills from the Billcutter directory.

```bash
# Separate ops session for discovery, verification, and ledger writes
node "$WA_AGENTS_DIR/packages/mcp-sync/dist/cli.js" --profile ops --config ./ops-servers.json \
  --client claude-desktop,opencode --with-skills ./skills \
  --skill discount-research --skill billcutter-verify --dry-run

# Separate negotiator session with a single approved provider alias
node "$WA_AGENTS_DIR/packages/mcp-sync/dist/cli.js" --profile negotiator --config ./negotiator-servers.json \
  --alias-scope "$BILLCUTTER_PROVIDER_ALIAS" --client claude-desktop,opencode \
  --with-skills ./skills --skill billcutter-negotiate --dry-run
```

After checking the preview, replace `--dry-run` with `--mode apply --out-dir <empty-directory>`.
Use a separate output directory for each role. This writes the MCP configuration and skill
files to that directory. Load each set in its own client profile.

When applying to existing files, `mcp-sync` preserves MCP entries it does not manage.
Check the client's active MCP servers before opening billing sources or starting outreach.
Keep WhatsApp tools out of `ops` and billing sources out of `negotiator`.

4. Register `http://127.0.0.1:8796/mcp` (read-only token) in Control Center to monitor tracked services, active cases, pending verifications, and verified savings alongside your WhatsApp mandates and approvals inbox.

### Option B — Local CLI (`billcutter-cli serve`)

```bash
npm ci --ignore-scripts
npm run build

# Start loopback Domain MCP server (127.0.0.1:8796/mcp + /healthz) & IANA scheduler
BILLCUTTER_HOST=127.0.0.1 \
BILLCUTTER_PORT=8796 \
BILLCUTTER_DB_PATH=/home/user/.local/share/billcutter/billcutter.sqlite \
TZ=America/Argentina/Buenos_Aires \
  node apps/cost-saver-agent/dist/cli.js serve
```

Verify liveness on loopback from another terminal:

```bash
curl -fsS http://127.0.0.1:8796/healthz
```

### Read a dedicated Gmail billing label locally

On Linux, create a user label such as `Billing Receipts` in Gmail and apply it to the messages you want to read. Billcutter uses an installed Google Workspace CLI and a dedicated configuration directory outside your regular `~/.config` or `$XDG_CONFIG_HOME`. The command has been tested against the output format of `gwscli` 1.0.6. [Google Workspace CLI setup guide](https://developers.google.com/workspace/guides/workspace-cli)

Set up the separate profile interactively. Use the absolute path of your installed `gwscli`. For an empty profile, enable `gmail.googleapis.com` and `gmailmcp.googleapis.com` in your Google Cloud project and download an OAuth Desktop app client with **Use this client for an AI-powered agent** selected. Register it in the dedicated directory, then approve only the read scopes requested by the four Gmail commands. [Google Workspace CLI manual setup](https://developers.google.com/workspace/guides/workspace-cli#manual-setup)

```bash
export BILLCUTTER_GWSCLI_BIN=/absolute/path/to/gwscli
export BILLCUTTER_GWSCLI_CONFIG_HOME="$HOME/.local/state/billcutter/gwscli-config"
install -d -m 700 "$BILLCUTTER_GWSCLI_CONFIG_HOME"

XDG_CONFIG_HOME="$BILLCUTTER_GWSCLI_CONFIG_HOME" \
  "$BILLCUTTER_GWSCLI_BIN" auth setup --oauth_client_file=/path/to/downloaded-desktop-client.json

XDG_CONFIG_HOME="$BILLCUTTER_GWSCLI_CONFIG_HOME" \
  "$BILLCUTTER_GWSCLI_BIN" auth login \
    "gmail list_labels" "gmail search_threads" "gmail get_thread" "gmail get_message"

XDG_CONFIG_HOME="$BILLCUTTER_GWSCLI_CONFIG_HOME" \
  "$BILLCUTTER_GWSCLI_BIN" auth status
```

The profile must report `gmail.labels.readonly` and `gmail.messages.readonly`. Billcutter also allows `userinfo.email` and `userinfo.profile` and rejects any other grants before reading Gmail. Use supervised discovery if the dedicated OAuth client receives additional grants. Google's read grants cover the mailbox. Google supplies routing metadata for other messages in matching conversations. Billcutter discards messages outside the requested label and date window, and fetches individual bodies only after verifying membership. [Google Workspace CLI authorization](https://developers.google.com/workspace/guides/workspace-cli#sign-in-to-services) · [Gmail thread metadata](https://developers.google.com/workspace/gmail/api/reference/mcp/tools_list/get_thread)

During a read, `gwscli` may refresh tokens in the dedicated profile's cache. Set up credentials and sign in interactively using the commands above. Billcutter checks the granted scopes before reading Gmail and again before printing results. Its reads use the dedicated profile exclusively. [Google Workspace CLI token refresh](https://developers.google.com/workspace/guides/workspace-cli#sign-in-to-services)

After building the CLI, pass the exact, case-sensitive label name as shown in Gmail.

```bash
node apps/cost-saver-agent/dist/cli.js gmail \
  --label 'Billing Receipts' --since 2026-12-01 --limit 25
```

The window starts at midnight UTC on `--since` and ends just before the run began, at whole-second precision. Billcutter verifies message metadata and sorts newest first, with the message ID breaking ties. It returns up to 25 messages by default (maximum 100). Add `--bodies` to fetch plain text, subject and attachment presence for the selected messages. Sender, subject and body are wrapped as untrusted text. A field marked `truncated` reached the local text cap. Keep saved output private and outside the checkout.

The numeric `matchedMessageCount` counts every eligible message found in Google's results before applying the output limit. JSON status `complete` includes all of those messages. `limited` means the output cap excluded some eligible messages. Gmail search excludes drafts and normally excludes trash. Google may also filter messages, including spam or confidential content, without counting them in the response. Mailbox changes during pagination can affect the results. Reported omissions, incomplete metadata or a search that exceeds its work budget cause a nonzero exit with no partial JSON. [Gmail search coverage](https://developers.google.com/workspace/gmail/api/reference/mcp/tools_list/search_threads)

### Read a dedicated Outlook billing folder locally

Use an access token from a Microsoft Graph application you authorize for the mailbox with delegated [`Mail.Read`](https://learn.microsoft.com/en-us/graph/permissions-reference#mailread). The application must support personal Microsoft accounts for Outlook.com or Hotmail. Token acquisition and renewal happen in that application. The CLI limits reads to the selected folder, while the Graph grant covers the mailbox.

Use [`GET /me/mailFolders?$select=id,displayName`](https://learn.microsoft.com/en-us/graph/api/user-list-mailfolders?view=graph-rest-1.0) to find top-level folder IDs in the same account. For a nested billing folder, use [`GET /me/mailFolders/{parent-id}/childFolders?$select=id,displayName`](https://learn.microsoft.com/graph/api/mailfolder-list-childfolders). After building the CLI, point it at an owner-only file containing the access token and pass the folder ID.

```bash
BILLCUTTER_OUTLOOK_TOKEN_FILE="$HOME/.config/billcutter/outlook-token" \
  node apps/cost-saver-agent/dist/cli.js outlook \
    --folder "$OUTLOOK_BILLING_FOLDER_ID" --since 2026-12-01 --until 2026-12-08T03:00:00Z --limit 25
```

The command prints JSON with up to 25 messages by default (maximum 100), ordered by receipt date. `--since` is inclusive. The optional `--until` is exclusive and must be later than `--since`. Both accept `YYYY-MM-DD` for midnight UTC or `YYYY-MM-DDTHH:MM:SSZ` for an exact UTC timestamp. The response reports `receivedSince` and includes `receivedBefore` when an upper bound is set.

The command reads the selected folder without recursing into subfolders. Additions and moves can change the results between pages. `hasMore: true` means there may be more messages in the requested interval. A failed request or a message outside the requested folder or interval exits with an error and emits no partial JSON. `BILLCUTTER_OUTLOOK_TOKEN` is also accepted in a trusted process environment. The token file takes precedence.

Message bodies may contain inert HTML and private data. Keep any saved output in a private directory outside the checkout. Use the records as untrusted evidence in the `ops` discovery workflow. The command leaves attachments and ledger updates to that workflow. Graph's [`hasAttachments`](https://learn.microsoft.com/en-us/graph/api/resources/message?view=graph-rest-1.0#properties) flag covers regular attachments only.

### Match the next monthly invoice locally

In a private `ops` session, select one accepted case with a pending verification,
a documented tax-inclusive `comparisonAmountMinor` and `comparisonEvidence`.
Use the same service and currency for both bills. Check the original invoice,
sender authenticity and written terms yourself. A From address can be spoofed.
Create an owner-only JSON rule outside the checkout using your local IDs.

```json
{
  "source": "gmail", "scopeId": "Label_1", "sender": "billing@example.invalid",
  "providerSlug": "example-isp", "profileId": "profile-example", "caseId": "case-example",
  "service": "Fibra 300", "currency": "ARS",
  "periodStart": "2026-06-01", "periodEnd": "2026-06-30"
}
```

Use Gmail's `labelId` for `scopeId`, or use `"source": "microsoft-graph"` and
Outlook's `folderId`. Supply complete discovery JSON from the commands above.
Pipe directly with `--mail -` to avoid retaining mail. For a repeatable file
preview, set `umask 077` before saving the output in a private directory.

```bash
cli=apps/cost-saver-agent/dist/cli.js
node "$cli" reconcile --rule "$rule" --mail "$mail"
# Only after checking the preview against the original invoice and accepted terms
node "$cli" reconcile --rule "$rule" --mail "$mail" --apply "$reviewed_digest"
```

Preview opens the existing `BILLCUTTER_DB_PATH` read-only. Amounts are minor
units. Supply the exact preview digest manually after review. Apply needs
exclusive access to the ledger. It rechecks the match and records verification
and [savings evidence](#savings-evidence) in one transaction with hashed references.
Repeating it returns `already_recorded`. No provider contact or notification
is sent. Remove private mail exports once reviewed.

The rule's `service` must match the stored plan label and the invoice, allowing
case, accent and spacing differences. If multiple profiles for the same
provider and currency match that label, use manual review even when a
profile ID is selected. The plain text must have standalone lines like `Servicio: Fibra 300`,
`Período: 2026-06-01 al 2026-06-30` and
`Total (impuestos incluidos): ARS 4.500,00` (also `USD 4,500.00`).
The full month must end on or one day before the scheduled billing check.
The message must arrive from period end through the following 31 days
in the billing timezone (`TZ`, default UTC). Select just one cycle per run.
For later months on a verified case, use `billcutter_savings_evidence_record`
with a documented comparison for each cycle.

For a Movistar mobile notice with a standalone plan like `Movistar Movil 25GB`,
use a `telco` profile with provider slug `movistar`, `movistar-ar` or
`movistar-argentina`. A label like `Movistar Móvil` lacks the required data
allowance. Once verified, update the existing profile by ID in `ops` with
`billcutter_profile_upsert` to include the exact GB allowance before matching.
Set `service` to that plan line. Add `"dueDate": "2026-07-12"`,
`"confirmedFullCycleWithTaxes": true` and `"confirmedUniqueService": true`
only after independently checking ARS, the inclusive dates, taxes and the
unique account. The notice must have that exact Vencimiento and matching
Total a pagar and Total cargos del período amounts. Never derive a billing
range from a due date. Any message flagged with attachments sends the export
to manual review because the CLI cannot inspect the files, even when the
plain text includes a total. Use manual review for shared plans, other layouts,
partial or estimated bills (including subject warnings), overcharges,
incomplete exports or conflicts.
A `review` result exits nonzero without recording savings.

---

## Domain MCP Tools & Scopes

`billcutter-agent` exposes 13 scoped tools on `http://127.0.0.1:8796/mcp`.
The CLI's read token lists seven tools. The proposal token adds five tools to
the read set, and the notification token adds one to the read set.
Per Invariant I2, **zero** `confirm` or irreversible-cancellation tools exist.

| Scope | Tool Name | Purpose |
| --- | --- | --- |
| `read` | `billcutter_profile_list` | List tracked banks, cards/tiers, telecom/ISP/utility plans, monthly tax-inclusive costs, active discounts, and renewal dates. |
| `read` | `billcutter_opportunity_list` | Query discovered promotions, card rebates, retention benchmarks, and competitor pricing offers (externally sourced text wrapped in `{ untrusted: true, text }`). |
| `read` | `billcutter_case_list` | List open and historical `negotiation`, `fee_waiver`, `billing_claim`, and `product_cancellation` cases with channel transition history and `ticket_ref`. |
| `read` | `billcutter_verification_list` | List pending, due, overdue, or completed post-negotiation next-bill verification tasks. |
| `read` | `billcutter_savings_summary` | Return verified monthly savings, 12-month run rates, and estimated open savings by currency. |
| `read` | `billcutter_savings_report` | Return version 2 realized and projected savings by currency from documented billing periods. |
| `read` | `schedule_status` | Inspect IANA-timezone schedule health, the next slot, and the last recorded run status. |
| `propose` | `billcutter_profile_upsert` | Create or update normalized zero-credential recurring service profiles (`ERR_SENSITIVE_DATA_FORBIDDEN` enforced). |
| `propose` | `billcutter_opportunity_upsert` | Upsert deduplicated promotions, fee increases, and competitor anchors by source tier (`public_web`, `builtin_connector`, `browser_supervised`, `mail_readonly`, `manual`). |
| `propose` | `billcutter_case_upsert` | Create or update savings cases and preserve channel history. Recording `accepted_by_user` creates a next-bill verification task if one does not exist. Renewal reminders read the profile's `discountExpiresOn`. |
| `propose` | `billcutter_verification_record` | Record the observed tax-inclusive charge in the profile currency. The result is `verified` or `discrepancy_opened`, with a linked `planned` `billing_claim` on overcharge. |
| `propose` | `billcutter_savings_evidence_record` | Record a billing period, sanitized invoice references, and the tax-inclusive amounts for the same tracked service and currency. |
| `notify` | `billcutter_digest_enqueue` | Enqueue an idempotent renewal reminder, verification alert, or benefit digest to the configured Notification Sink. |

`activeOpportunityCount` counts discovered and active offers whose inclusive validity
window covers today in Billcutter's configured timezone. Use `activeOnly: true` to
list those offers, and supply `asOfDate` for a different day. An explicit `status`
takes precedence over `activeOnly` and uses a date filter only when `asOfDate` is
supplied. Check the supplier's terms, including redemption weekdays and caps, before
using a listed offer. A refresh preserves omitted dates, weekdays, cap, and status.
Use `null` to clear a date or cap and `[]` to clear weekdays.

When accepting a case, optionally supply `comparisonAmountMinor` and
`comparisonEvidence` together. Use a documented charge that would apply without the
change, with taxes included, for the same service, currency, and full billing period.
The verification stores this comparison once. A conforming bill creates a savings
event only if the observed amount is below the stored comparison. Without a
comparison, the bill can still be verified. Repeating a verified charge returns the
existing result. A different amount for that verification returns `ERR_VALIDATION`.

Use `byCurrency` to compare amounts in the same currency. The summary returns zero for
top-level amounts when the breakdown is empty and numeric totals for a single currency.
With multiple currencies, all three top-level amounts and the digest's top-level
`verifiedMonthlySavingsMinor` are `null`. The original summary groups savings by
case, so the same invoice can count twice. Its annualized fields project the
verified monthly rate over 12 months, including savings from expired offers.
A profile with bill verifications keeps its currency. Existing verification rows
use the currency of their linked profile. The summary reports historical amounts
that lack a matching comparison and verified charge under `legacyByCurrency`,
outside the verified totals.

### Savings evidence

Record explicit evidence with `billcutter_savings_evidence_record`. Supply the
`caseId` of a tracked `accepted_by_user`, `verifying_bill`, `verified`, or
`closed` case, its profile's `currency`, and inclusive `periodStart` and
`periodEnd` calendar dates in `YYYY-MM-DD` format. The case and profile must
have the same provider. Choose `monthly`, `annual`, or `one_time` for
`cadence`. Supply sanitized `observedInvoiceRef` and `comparisonInvoiceRef`,
tax-inclusive integer `observedAmountMinor` and `comparisonAmountMinor` for
the full cycle or documented portion, and a `complete` flag. You may add
sanitized `notes`. A complete monthly cycle covers 28 to 31 days and a complete
annual cycle covers 365 or 366 days. For example, the annual amounts 12,000 and
7,200 minor units represent a difference of 4,800 for the year.

`billcutter_savings_report` uses `asOfDate` (the local date by default) and an
optional `providerSlug`. It considers billing periods ending on or before
that date and preserves the recorded provider if the profile is renamed.
Equivalent evidence counts once across cases. Distinct attestations for the
same profile and currency conflict when their periods share any date or they
reuse the observed invoice reference. The report counts both conflicting and
incomplete entries for review. Each complete, conflict-free period adds the
positive comparison-minus-observed difference to realized savings.
Totals above JavaScript's safe integer limit are returned as exact decimal strings in minor units.

An active projection needs the latest regular evidence and an explicit case
expiry snapshotted at recording. The expiry day is included. Monthly projections
require two consecutive complete, conflict-free cycles for the same service,
provider and currency, with the same nonnegative savings. The annualized amount
uses that monthly savings times 12. One complete annual cycle can project its
yearly difference directly. The annualized projection reflects the rate at the
cutoff date. Actual savings over the next 12 months can be lower if the offer
expires sooner. Newer incomplete or conflicting regular evidence
blocks a projection. One-time evidence contributes only to realized savings.
[Savings evidence rules](openspec/specs/billcutter-agent/spec.md#requirement-versioned-savings-evidence-and-reporting)

Existing verification and case records remain available through the original
tools. They contribute to version 2 only after explicit billing evidence is
recorded. The on-demand digest retains the original `verifiedMonthlySavingsMinor`
delivery metadata for compatibility. Its text uses version 2.

---

## Portable Skills (`skills/`)

Standard `SKILL.md` packages compatible with Claude Desktop, Claude Code, OpenCode, Codex CLI, Cursor, Gemini CLI, and Hermes:

| Skill | Path | Required Profile (I7) | Role |
| --- | --- | --- | --- |
| `discount-research` | [`skills/discount-research/SKILL.md`](skills/discount-research/SKILL.md) | `ops` (zero WhatsApp send) | 3-tier progressive discovery of recurring bills, fee increases, bank/card promos, and competitor pricing anchors. |
| `billcutter-negotiate` | [`skills/billcutter-negotiate/SKILL.md`](skills/billcutter-negotiate/SKILL.md) | `negotiator` (Billcutter read-only and single-alias mandate) | WhatsApp escalation, multi-channel pivot, counter-offer, and written terms. The owner records case updates in `ops`. |
| `billcutter-verify` | [`skills/billcutter-verify/SKILL.md`](skills/billcutter-verify/SKILL.md) | `ops` (zero WhatsApp send) | Post-negotiation next-bill verification comparing new invoices/statements against promised terms and opening discrepancy `billing_claim` briefs. |

---

## Community Playbooks (`playbooks/`)

The Markdown playbooks link to public sources for contact channels and include suggested escalation scripts. In these guides, `lastVerified` dates the public-source review. Follow the options shown in the live menu and confirm availability for the service or package before outreach. If a provider uses a claim form, the owner files it and passes the filing details and reference to the separate `ops` session.

| Country | Provider | Playbook | Primary Routing |
| --- | --- | --- | --- |
| `ar` | Movistar Argentina | [`playbooks/ar/movistar.md`](playbooks/ar/movistar.md) | WhatsApp sales and plan changes, Mi Movistar or phone for support |
| `ar` | Banco Galicia | [`playbooks/ar/galicia.md`](playbooks/ar/galicia.md) | Gala on WhatsApp and phone support |
| `ar` | Banco Santander Argentina | [`playbooks/ar/santander.md`](playbooks/ar/santander.md) | Santi on WhatsApp and SuperLínea phone support |
| `ar` | Banco Comafi | [`playbooks/ar/comafi.md`](playbooks/ar/comafi.md) | Sofía on WhatsApp, bank claim channels, BCRA second-instance form |
| `ar` | ICBC Argentina | [`playbooks/ar/icbc.md`](playbooks/ar/icbc.md) | ICBC Hola WhatsApp advisors and phone support |
| `uy` | Banco Itaú Uruguay | [`playbooks/uy/itau-uy.md`](playbooks/uy/itau-uy.md) | Paquete Full WhatsApp team, general phone and claim form |

Want to add a provider in your country? Copy [`playbooks/TEMPLATE.md`](playbooks/TEMPLATE.md) and follow [`CONTRIBUTING.md`](CONTRIBUTING.md)—zero TypeScript edits required.

---

## Deployment & Scheduling Options

- **Hardened Docker Compose (`deploy/compose.billcutter.yaml`).** The agent runs as `10001:10001` with a read-only root filesystem, all capabilities dropped, and `no-new-privileges`. It binds to loopback on the host network and persists SQLite in the `billcutter-data` volume. A one-shot initializer prepares the volume directory before the agent starts.
- **Hardened Linux `systemd` service (`deploy/systemd/billcutter-agent.service`):** Dedicated `billcutter` user, `ProtectSystem=strict`, `NoNewPrivileges=yes`, `CapabilityBoundingSet=`, `UMask=0077`, and loopback-only binding.
- **OS & AI-Client Schedule Templates (`templates/schedules/`):** Zero-token Linux `systemd` timers, macOS `launchd` plists, Windows Task Scheduler XML, plus isolated `ops`-profile weekly discovery templates for Claude Desktop and OpenCode. See [`templates/schedules/README.md`](templates/schedules/README.md).

### Calendar exports and schedule status

Set `BILLCUTTER_ICS_PATH` to write a local iCalendar file. At the configured lead time, the scheduler exports an all-day event dated on the discount expiry. Import the file and set an alarm in your calendar app for your preferred review date.

`schedule_status` reports schedule slots and whether a run queued a WhatsApp message. A run that delivers exclusively to local sinks can appear as `skipped`. Check the MCP pull feed, dashboard, or calendar file to confirm local delivery.

### Start with Docker Compose on Linux

From a checkout whose built files and dependencies are readable by UID `10001`, run the following commands.

```bash
npm ci --ignore-scripts
npm run build
export BILLCUTTER_READ_TOKEN="$(openssl rand -hex 32)"
docker compose -f deploy/compose.billcutter.yaml up -d --wait billcutter-agent
curl -fsS http://127.0.0.1:8796/healthz
```

Keep the token for your local MCP client and reuse it when recreating the container. Set distinct `BILLCUTTER_PROPOSE_TOKEN` or `BILLCUTTER_NOTIFY_TOKEN` values when those scopes are needed. Docker operators can inspect the container environment, including these tokens. In existing volumes, the agent's UID needs write access to the SQLite files. The initializer changes ownership and permissions on the volume directory itself.

---

## Development & Verification

```bash
npm ci --ignore-scripts
npm run check:pii
npm run lint:playbooks
npm run lint:schedules
npm run build
npm run typecheck
npm run lint
npm test
```

---

## Community & License

- Code of Conduct: [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)
- Contributing Playbooks: [`CONTRIBUTING.md`](CONTRIBUTING.md)
- Security Policy: [`SECURITY.md`](SECURITY.md)
- License: MIT — see [`LICENSE`](LICENSE).
