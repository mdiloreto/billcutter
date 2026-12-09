# Contributing Community Playbooks to `billcutter`

`billcutter` decouples volatile provider menus and negotiation tactics from TypeScript code. Anyone can add or update a provider playbook by editing a single Markdown file with YAML frontmatter—**zero TypeScript changes required**.

## Playbook Location & Naming

Place each playbook at:

```text
playbooks/<iso-country>/<provider>.md
```

- `<iso-country>`: 2-letter lowercase ISO 3166-1 alpha-2 country code (e.g., `ar`, `uy`, `mx`, `es`, `us`).
- `<provider>`: lowercase kebab-case slug matching `^[a-z0-9-]+$` (e.g., `movistar`, `galicia`, `itau-uy`).

Start by copying `playbooks/TEMPLATE.md` to `playbooks/<cc>/<provider>.md`.

## Required YAML Frontmatter

Every playbook MUST begin with valid YAML frontmatter declaring all of the following fields:

| Field | Type / Constraint | Example |
| --- | --- | --- |
| `provider` | Non-empty string | `Movistar Argentina` |
| `country` | 2-letter lowercase ISO code matching parent folder | `ar` |
| `category` | One of `telecom`, `bank`, `utility`, `insurance`, `subscription` | `telecom` |
| `recommendedAccountRole` | `personal` or `bot` | `personal` |
| `businessHours.timezone` | Valid IANA timezone | `America/Argentina/Buenos_Aires` |
| `businessHours.windows` | Non-empty array of `{ days, start, end }` (`Mon..Sun`, `HH:MM`) | `[{ days: [Mon, Tue, Wed, Thu, Fri], start: "08:00", end: "20:00" }]` |
| `verificationRequirement` | Non-empty string describing official channel verification | `"Confirm verified WhatsApp Business checkmark..."` |
| `escalationTriggers` | Non-empty array of strings | `["Bot loops twice", ...]` |
| `hardStops` | Non-empty array of strings | `["Never accept binding changes without owner approval", ...]` |
| `lastVerified` | Real calendar date in `YYYY-MM-DD` format | `"2026-12-09"` |

## Required Markdown Sections

Every playbook MUST include all six exact `##` headings:

1. `## Menu Navigation`
2. `## Human Escalation Tactics`
3. `## Negotiation Anchors`
4. `## Written-Terms Checklist`
5. `## Hard Stops`
6. `## Fallback Channels`

## Zero-PII & Placeholder Policy (Strictly Enforced in CI)

Pull requests are automatically rejected if any personal or sensitive data appears in a playbook:

- **No real phone numbers** (including personal mobile numbers or regional toll-free numbers). Use explicit placeholders such as `<OFFICIAL_VERIFIED_CHANNEL>`, `<OFFICIAL_SUPPORT_PHONE>`, `<OFFICIAL_RETENTION_LINE>`, or `<REGISTERED_PHONE>`.
- **No raw WhatsApp JIDs** (`@s.whatsapp.net`, `@g.us`, `@lid`).
- **No personal names, national IDs (DNI/CUIT/CUIL/CI), emails, account numbers, CBU/CVU/IBANs, card numbers, or real personal balances**.
- **No home directory paths** or credentials/tokens.

## Local Validation Before Opening a PR

Run both automated gates from the repository root:

```bash
npm run lint:playbooks
npm run check:pii
```

If you also updated scheduled-task templates, run:

```bash
npm run lint:schedules
```

All CI checks (`check:pii`, `lint:playbooks`, `lint:schedules`, `build`, `typecheck`, `lint`, `test`) must pass before merge.
