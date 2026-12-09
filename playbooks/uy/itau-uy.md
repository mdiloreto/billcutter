---
provider: "Itaú Uruguay"
country: "uy"
category: "bank"
recommendedAccountRole: "personal"
businessHours:
  timezone: "America/Montevideo"
  windows:
    - days: [Mon, Tue, Wed, Thu, Fri]
      start: "09:00"
      end: "18:00"
verificationRequirement: "MANDATORY: Owner must confirm the official verified Itaú Uruguay WhatsApp Business channel (<OFFICIAL_VERIFIED_CHANNEL>) displays the official verification checkmark before first outreach."
escalationTriggers:
  - "Automated menu cannot route account maintenance fee questions to a human advisor"
  - "Human advisor quotes a fee waiver, minimum-balance condition, or lower-tier plan requiring binding confirmation"
  - "Advisor requests authenticated online banking login, token/OTP validation, or cross-border documentation"
hardStops:
  - "Block all outreach until the owner verifies the official green-checkmark WhatsApp Business channel"
  - "Never log into authenticated online banking or share passwords, tokens, OTPs, CVVs, card numbers, or selfies"
  - "Never accept a binding plan change, fee condition, or account closure without explicit owner approval"
  - "Never lie if directly asked whether an automated assistant is helping draft messages"
lastVerified: "2026-12-09"
---

# Itaú Uruguay — Cross-Border USD & Local Account Fee Review Playbook

Covers maintenance-fee (`comisión / mantenimiento de cuenta`) reviews for USD and local-currency (UYU) accounts or card bundles with Itaú Uruguay via `<OFFICIAL_VERIFIED_CHANNEL>`. Uses `recommendedAccountRole: personal` under a short-lived, single-alias, rate-paced mandate because bank support correlates with the customer's registered phone.

## Menu Navigation

- Verify the official green checkmark for `<OFFICIAL_VERIFIED_CHANNEL>` before initiating outreach.
- Contact inside weekday business hours (`Mon–Fri 09:00–18:00 America/Montevideo`) so a human account advisor is available.
- When interactive WhatsApp menus (`buttons` or `list`) appear, attempt `wa_menu_reply` while fresh; if expired or `ERR_UNSUPPORTED_OPERATION`, send the matching option text or number via `wa_send_text` with a fresh idempotency key and record the fallback.
- If the automated flow resets after idle timeout, re-enter cleanly stating you want to review maintenance fees for your USD/UYU account plan with a human advisor.

## Human Escalation Tactics

- Use concise, polite Spanish phrases aimed at account maintenance / commercial review:
  - `"Hola, quiero consultar por escrito las comisiones actuales de mantenimiento de mi cuenta en USD/UYU y las opciones de exoneración o plan más económico."`
  - `"Necesito hablar con un asesor humano para confirmar condiciones exactas de bonificación o cambio de plan antes de tomar una decisión."`
- Maintain conservative pacing during `America/Montevideo` business hours if queued, and immediately disable automated persistence the moment a named human advisor joins.

## Negotiation Anchors

- **Written fee-waiver review (USD & UYU)**: Ask whether an existing tenure, relationship, or average-balance waiver can reduce or eliminate monthly/annual maintenance charges across both USD and UYU accounts without adding paid products.
- **Exact qualifying conditions**: If fee exemption depends on average monthly balance, card spend, or digital-product usage, request the exact currency-denominated thresholds and evaluation period in writing.
- **Lower-tier plan quote**: Request a written comparison against the bank's lowest-cost account tier suitable for cross-border or low-activity USD/UYU holding, explicitly detailing any impact on debit/credit cards, transfer fees, or ATM allowances.
- **Non-binding guard**: Always state `"Es solo consulta para evaluar las condiciones; por favor no aplicar cambios todavía"` before owner sign-off.

## Written-Terms Checklist

Before escalating an offer to the owner for explicit approval, capture in writing and record via `billcutter_case_upsert`:

- [ ] Written case / management reference number (`<CASE_NUMBER>`)
- [ ] Exact **tax-inclusive monthly or annual fee** in exact currency (USD and/or UYU) for current vs proposed tier
- [ ] Exact fee-waiver percentage, duration, and start/end validity dates
- [ ] Exact qualifying conditions (minimum average balance, debit/credit spend, or confirmation of zero extra paid products)
- [ ] Written impact of any plan downgrade on linked USD/UYU accounts, debit/credit cards, and transfer/wire allowances
- [ ] Explicit confirmation of zero lock-in / zero early-cancellation penalty

## Hard Stops

- **Mandatory verified channel**: Never message an unverified channel claiming to represent Itaú Uruguay.
- **Zero credentials & zero homebanking**: Never access authenticated online banking or share PINs, passwords, tokens, OTPs, CVVs, or biometric selfies.
- **Explicit owner approval**: Never confirm binding plan modifications, fee acceptances, or account closures without owner authorization.
- **Honesty about automation**: Never lie if directly asked whether an automated assistant is assisting the chat.

## Fallback Channels

- Official WhatsApp Business channel: `<OFFICIAL_VERIFIED_CHANNEL>` (mandatory verified checkmark).
- Official customer support phone line: `<OFFICIAL_SUPPORT_PHONE>` (hand off to owner with `<CASE_NUMBER>` and collected fee/tier questions if chat cannot process the waiver).
- Official branch / relationship executive channel: human-only fallback for formal cross-border account tier changes or closures.
