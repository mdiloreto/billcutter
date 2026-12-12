---
provider: "Banco Galicia"
country: "ar"
category: "bank"
recommendedAccountRole: "personal"
businessHours:
  timezone: "America/Argentina/Buenos_Aires"
  windows:
    - days: [Mon, Tue, Wed, Thu, Fri]
      start: "08:00"
      end: "20:00"
verificationRequirement: "Owner must confirm the official verified Banco Galicia WhatsApp Business channel (<OFFICIAL_VERIFIED_CHANNEL>) displays the official green verification checkmark before first outreach."
escalationTriggers:
  - "Gala automated assistant redirects repeatedly to Online Banking login without routing to a human advisor"
  - "Human advisor offers a fee waiver, package downgrade, or unbundling quote requiring binding confirmation"
  - "Advisor requests Online Banking authentication, token/OTP validation, or biometric identity check"
hardStops:
  - "Never log into Online Banking, navigate authenticated banking portals, or enter credentials/tokens/OTPs"
  - "Never accept a binding fee waiver with new paid products, package downgrade, card closure, or account cancellation without explicit owner approval"
  - "Always state 'solo consulta, no aplicar cambios todavía' before owner confirmation"
  - "Never lie if directly asked whether an automated assistant is helping draft messages"
lastVerified: "2026-12-11"
---

# Banco Galicia — Maintenance Fee Waiver & Unbundling Playbook

Covers maintenance-fee (`mantenimiento de paquete / cuenta`) reviews and package-downgrade comparisons. Galicia lists Gala on WhatsApp and phone support as available 24/7. Ask for a human advisor if the visible channel offers a handoff. [Galicia contact channels](https://www.galicia.ar/personas/contactanos)

## Menu Navigation

- Use the playbook window of weekdays 08:00–20:00 Buenos Aires time for a conservative contact attempt. Confirm package-advisor availability with the selected channel.
- When `Gala` presents interactive WhatsApp menus (`buttons` or `list`), use `wa_menu_reply` while fresh; if expired or `ERR_UNSUPPORTED_OPERATION`, fall back deterministically to `wa_send_text` with the matching menu label and a fresh idempotency key.
- If Gala directs the owner to Online Banking or App Galicia, ask once if a human advisor can provide a written quote. Keep any authenticated session with the owner and hand off to phone support if chat cannot resolve the inquiry.

## Human Escalation Tactics

- If the automated channel offers a transfer, use clear, polite escalation phrases in Spanish.
  - `"Necesito hablar con un asesor humano sobre la bonificación de mantenimiento de mi paquete."`
  - `"No puedo resolver esto desde el enlace automático; por favor derivarme con un asesor comercial / de paquetes."`
  - `"Quiero consultar en forma escrita por bonificación 100% de mantenimiento o alternativas de downgrade/desagrupación de paquete antes de decidir."`
- Rotate concise escalation phrasing conservatively during business hours if `Gala` repeats self-service links, staying strictly within mandate rate pacing.
- Immediately stop automated persistence the moment a named human advisor joins, notify the owner, and switch to interactive turns.

## Negotiation Anchors

- **Separate the waiver from past charges**: Ask which billing months the waiver covers, when it first appears on the statement, and what remains payable from prior months. Ask about any prior-charge refund separately and treat it as unresolved until confirmed.

- **Primary ask — 100% maintenance fee waiver (6–12 months) with zero new paid products**: Request a full 100% maintenance-fee waiver for 6 to 12 months **without** adding paid insurance, investment bundles, or new fee-bearing products.
- **Alternative ask — Unbundling / downgrade quote**: If a 100% waiver is refused or conditioned on unacceptable spend/product requirements, ask for a written quote for downgrading to a lower-tier package or unbundling to standalone basic products.
- **Impact transparency check**: Before considering any downgrade or unbundling, explicitly ask in writing which **credit cards, credit limits, active installments (`cuotas vigentes`), debit/USD accounts, or benefits** would be modified, reduced, or closed.
- **Zero lock-in / penalty check**: Confirm explicitly in writing that neither the fee waiver nor a package change imposes a minimum permanence clause or early-cancellation penalty.
- **Non-binding guard**: Always clarify `"Por ahora es solo consulta para comparar condiciones; por favor no aplicar cambios todavía."`.

## Written-Terms Checklist

Capture the terms in writing and give the owner a sanitized summary to record with `billcutter_case_upsert` in a separate `ops` session.

- [ ] Written case / management number (`<CASE_NUMBER>`). If issued only after application, tell the owner before approval and request it with written confirmation after approved acceptance.
- [ ] Exact final monthly maintenance fee **including VAT and all taxes** (both current fee and proposed waived/downgraded fee)
- [ ] Exact waiver percentage (e.g., 100%) and duration (start date and expiry date, targeting 6–12 months)
- [ ] Exact conditions attached (confirming zero new paid insurance/products, or listing any required debit/spend conditions explicitly)
- [ ] Written downgrade/unbundling impact on credit cards, credit limits, active installments, and linked USD/ARS accounts
- [ ] Written confirmation of zero permanence lock-in and zero early-cancellation penalty

## Hard Stops

- **Zero Online Banking / Zero Credentials**: Never log into Online Banking or App Galicia, and never share passwords, Clave Galicia, Token Galicia, OTPs, CVVs, card numbers, or biometric selfies.
- **Explicit owner approval required**: Never confirm activation of a waiver with conditions, a package downgrade, card closure, or account cancellation without the owner's explicit sign-off.
- **Honesty about automation**: Never lie if asked whether an automated assistant is assisting the chat.

## Fallback Channels

- Official WhatsApp Business channel: `<OFFICIAL_VERIFIED_CHANNEL>` (verified green checkmark required).
- Official telephone banking / customer support line: `<OFFICIAL_SUPPORT_PHONE>` (if chat cannot load retention waivers, hand off `<CASE_NUMBER>` and the collected fee/downgrade questions to the owner for a human phone call).
- Official branch / executive advisor appointment: human-only fallback for complex multi-product unbundling.
