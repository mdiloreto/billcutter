---
provider: "Banco Santander Argentina"
country: "ar"
category: "bank"
recommendedAccountRole: "personal"
businessHours:
  timezone: "America/Argentina/Buenos_Aires"
  windows:
    - days: [Mon, Tue, Wed, Thu, Fri]
      start: "08:00"
      end: "20:00"
verificationRequirement: "MANDATORY: Owner must visually confirm the official green verification checkmark on Santander Argentina's WhatsApp Business channel (<OFFICIAL_VERIFIED_CHANNEL>) before any outbound message is authorized."
escalationTriggers:
  - "Bot redirects repeatedly to Superlínea phone support without attempting human specialist transfer"
  - "Human specialist joins or transfers conversation to tier/package retention desk"
  - "Advisor proposes a written waiver/downgrade or requests identity validation or binding confirmation"
hardStops:
  - "Block all outbound outreach until the owner explicitly confirms the official green-checkmark WhatsApp Business channel"
  - "Never log into Online Banking or share Clave Santander, Token, OTPs, CVVs, card numbers, or selfies"
  - "Never accept a binding fee waiver with new paid products, package downgrade, or cancellation without explicit owner approval"
  - "Never lie if directly asked whether an automated assistant is helping draft messages"
lastVerified: "2026-12-11"
---

# Banco Santander Argentina — Package Fees and SuperLínea Playbook

Covers account and package maintenance fees. Santander publishes Santi as a 24/7 assistant that can route requests to a chat advisor or account executive. It publishes phone advice via SuperLínea on weekdays from 08:00 to 21:00, excluding holidays. [Santi assistant](https://ayuda.santander.com.ar/2M2UQNCF7S-1/article/56D046OAYP-quien-es-santi-asistente-virtual-que-podes-consultarle/) · [Claims and support channels](https://ayuda.santander.com.ar/WTJPOJDZXW-1/article/POLZZGN358-por-que-canales-puedo-hacer-reclamo-consulta/)

## Menu Navigation

- Before sending anything, have the owner confirm that the gateway alias matches Santander’s official WhatsApp channel and verify its badge.
- Use the conservative playbook window of 08:00–20:00 on weekdays for WhatsApp. Check whether a package advisor is available if Santi offers a chat transfer. SuperLínea publishes separate hours for phone advice.
- When the automated assistant sends interactive `buttons` or `list` menus, attempt `wa_menu_reply` first; if the menu expires or returns `ERR_UNSUPPORTED_OPERATION`, send the matching visible option label via `wa_send_text` with a fresh idempotency key and record the fallback.
- If the bot resets after an idle timeout, re-enter with a brief single-line intent mentioning package maintenance fee review (`bonificación de mantenimiento de cuenta / paquete`).

## Human Escalation Tactics

- If Santi directs the owner to SuperLínea, ask if a package advisor is available in the current chat before moving to the phone.
  - `"Necesito gestionar por escrito la revisión o bonificación del mantenimiento de mi paquete con un asesor humano."`
  - `"Antes de llamar a Superlínea, ¿podés derivarme con un especialista de paquetes / cuentas para conocer las opciones vigentes por este medio?"`
  - `"Por favor transferirme con un asesor humano del segmento correspondiente para revisar costos de mantenimiento y alternativas."`
- **Persistence loop for specialist/tier advisor routing**: If routed into a waiting queue for a segment/tier advisor, run paced, business-hours-only check-ins within mandate rolling rate limits to prevent session timeout.
- The instant a named human advisor or tier specialist replies, **stop automated persistence immediately**, notify the owner, and continue interactively.
- If WhatsApp cannot reach a specialist, request a written `<CASE_NUMBER>` if available and hand off to the owner. If the official chat shows `Atención personalizada → Promociones`, ask the advisor which team handles package maintenance fees. The owner handles sign-in and relays turns from authenticated banking. Use `Superlínea` if the written route is unavailable.
- If shown a retention offer in a cancellation flow, record it as a quote. Ask the specialist directly for a better waiver and pause before any action that could cancel or change the package.

## Negotiation Anchors

- **100% maintenance fee waiver (6–12 months)**: Ask for a full maintenance-fee waiver based on customer tenure and account usage without adding paid insurance or new fee-bearing products.
- **Condition clarity**: If the bank offers a conditional waiver (e.g., minimum monthly card spend, debit autopays, or balance requirements), request the exact numeric thresholds and evaluation dates in writing.
- **Downgrade / basic-account comparison**: Request a written comparison of lower-tier packages or unbundled accounts, specifying any impact on credit cards, credit limits, active installments, or USD accounts.
- **Explicit non-binding guard**: State `"Es solo consulta para evaluarlo con calma; por favor no aplicar cambios todavía"` before owner sign-off.

## Written-Terms Checklist

Before presenting an offer for approval, capture the terms in writing for the `ops` handoff. For a phone handoff without an offer, share the details collected so far:

- [ ] Written claim / ticket / case number (`<CASE_NUMBER>`), if available. Record that it is pending if the channel has not issued one.
- [ ] Exact final monthly maintenance fee **including taxes** (current vs proposed offer)
- [ ] Exact waiver percentage, duration (months), and start/end dates
- [ ] Explicit list of qualifying conditions (spend, balance, autopay, or confirmation of unconditional waiver without extra paid products)
- [ ] Written impact of any downgrade/unbundling on cards, credit limits, active installments, and linked accounts
- [ ] Confirmation of zero lock-in / zero early-cancellation penalty

## Hard Stops

- **Mandatory verified channel**: Never message an unverified alias or lookalike number claiming to be Santander.
- **Zero credentials & zero homebanking**: Never access authenticated Online Banking or share Clave Santander, Token, OTPs, CVVs, or biometric selfies.
- **Owner approval required**: Never accept binding fee terms, paid add-ons, downgrades, or cancellations without explicit owner confirmation.
- **Transparency**: Never lie if asked whether an automated assistant is assisting the messages.

## Fallback Channels

- Official WhatsApp Business channel: `<OFFICIAL_VERIFIED_CHANNEL>` (mandatory verified green checkmark).
- Official phone support (`Superlínea`): `<OFFICIAL_SUPERLINEA_PHONE>` (hand off to the owner with the written `<CASE_NUMBER>` if available, current tax-inclusive fee, and target waiver script when chat cannot apply retention).
- Official branch / executive advisor channel: human-only fallback for formal written downgrade or closure requests.
