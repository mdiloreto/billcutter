---
provider: "Movistar Argentina"
country: "ar"
category: "telecom"
recommendedAccountRole: "personal"
businessHours:
  timezone: "America/Argentina/Buenos_Aires"
  windows:
    - days: [Mon, Tue, Wed, Thu, Fri]
      start: "08:00"
      end: "21:00"
    - days: [Sat]
      start: "09:00"
      end: "18:00"
verificationRequirement: "Owner must confirm the official verified Movistar Argentina WhatsApp Business channel (<OFFICIAL_VERIFIED_CHANNEL>) displays the official verification badge before first outreach."
escalationTriggers:
  - "Automated menu loops back to billing self-service more than twice without offering a human advisor"
  - "Human advisor quotes a concrete retention discount or asks to apply a plan/bundle change"
  - "Advisor requests identity confirmation beyond basic non-secret line reference or requests binding cancellation"
hardStops:
  - "Always state 'solo consulta, por favor no aplicar cambios todavía' (consult only, do not apply changes yet) until the owner explicitly approves"
  - "Never accept a binding plan modification, new paid add-on, port-out cancellation, or service termination without explicit owner approval"
  - "Never share account passwords, OTPs, SMS verification codes, credit card data, or biometric selfies"
  - "Never lie if directly asked whether an automated assistant is helping compose messages"
lastVerified: "2026-12-09"
---

# Movistar Argentina — Fiber & Mobile Bundle Retention Playbook

Covers recurring retention reviews for Movistar Fibra (home fiber) and Movistar Móvil (single or multi-line bundles) via `<OFFICIAL_VERIFIED_CHANNEL>`. Movistar typically validates the customer's registered line, so `recommendedAccountRole: personal` applies under a short-lived, single-alias, rate-paced mandate.

## Menu Navigation

- Start inside business hours (`America/Argentina/Buenos_Aires`) with a concise greeting specifying the service type (`Fibra`, `Móvil`, or `Fibra + Móvil`).
- When the WhatsApp Business bot presents interactive `buttons` or `list` options (e.g., `Facturación`, `Mi Plan`, `Promociones / Descuentos`, `Hablar con un representante`), call `wa_menu_reply` while the menu is fresh.
- If `wa_menu_reply` returns expired or `ERR_UNSUPPORTED_OPERATION`, send the exact visible menu label or option number via `wa_send_text` using a new idempotency key and log the text fallback.
- If the automated menu drops after inactivity, restart cleanly with `"Hola, necesito revisar los descuentos vigentes de mi plan de Fibra y Móvil con un asesor."`.
- Keep all messages focused on **consultation only** until written terms are received and approved by the owner.

## Human Escalation Tactics

- Avoid generic billing-inquiry branches that only reply with a PDF invoice link. Route toward plan review / retention queues using concise, polite phrases in Spanish:
  - `"Quiero revisar la bonificación vigente de mi plan antes del próximo vencimiento y consultar opciones de retención."`
  - `"Necesito hablar con un representante de retención / fidelización para evaluar si puedo mantener mi servicio actual."`
  - `"El menú automático no resuelve mi consulta sobre descuentos vigentes; por favor derivar a un asesor humano."`
- During business hours, pace persistence follow-ups conservatively (respecting the mandate rolling rate limit) using varied polite check-ins if the queue stalls.
- The moment a named human advisor joins, **immediately disable automated persistence**, alert the owner, and switch to interactive turn-by-turn negotiation.

## Negotiation Anchors

- **Competitor fiber + mobile bundle comparison**: Anchor politely against current public new-customer promotional bundles from major Argentine telecom competitors (compiled beforehand by `discount-research` into `billcutter-domain` with observation date and comparable Mbps / GB tier).
- **Bundle & add-on credit audit**: Ask the advisor to verify *all* active bundle discounts (convergent Fiber + Mobile bonus, loyalty bonus, and temporary credits on add-ons such as extra GB packs or streaming credits) so a new discount does not silently erase an existing credit.
- **Final tax-inclusive total (`final con impuestos incluidos`)**: Do not negotiate on pre-tax list prices or vague percentage-off headlines alone. Ask for the exact final monthly total with taxes included, calculated after all active discounts.
- **Duration & list-price adjustment behavior**: Request a 6-to-12-month promotional window and explicitly ask whether the discount is a fixed percentage applied on top of future list-price increases (`ajuste sobre precio de lista`) or a fixed-amount credit that erodes quickly.
- **Explicit non-binding guard**: Repeat `"Es solo consulta para evaluarlo; por favor no aplicar ningún cambio todavía"` whenever the advisor asks to proceed.

## Written-Terms Checklist

Before escalating an offer to the owner for explicit approval, confirm and log in `billcutter_case_upsert`:

- [ ] Written management / claim number (`<CASE_NUMBER>`)
- [ ] Exact **final tax-inclusive monthly total** (`final con impuestos incluidos`) per service (Fiber and/or Mobile lines)
- [ ] Exact discount percentage or credit breakdown and confirmation that existing convergent bundle credits remain active
- [ ] Validity window (duration in months, exact start date, and expiry date)
- [ ] Price-list adjustment behavior (percentage off list price vs fixed credit cap during future tariff updates)
- [ ] Confirmation of zero extra paid add-ons added and zero permanence / early-cancellation penalty (`sin permanencia ni penalidad`)

## Hard Stops

- **No binding changes without owner approval**: Pause and request explicit owner confirmation before accepting any retention offer, speed/GB downgrade, add-on change, or service cancellation.
- **No secrets or OTPs**: Never disclose Mi Movistar passwords, SMS/email OTP codes, card numbers, CVVs, or identity selfies.
- **No misrepresentation**: If asked directly whether the conversation is assisted by an AI or automation tool, answer honestly.

## Fallback Channels

- Official WhatsApp Business channel: `<OFFICIAL_VERIFIED_CHANNEL>` (confirm official verification checkmark before first contact).
- Official retention phone line: `<OFFICIAL_RETENTION_LINE>` (if WhatsApp chat states retention offers can only be loaded by phone, capture `<CASE_NUMBER>`, log the handoff, and provide the owner a concise phone script with the competitor anchor).
- Official Mi Movistar app / web chat: human-only fallback if WhatsApp routing is temporarily unavailable.
