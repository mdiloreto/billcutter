---
provider: "Banco Comafi"
country: "ar"
category: "bank"
recommendedAccountRole: "personal"
businessHours:
  timezone: "America/Argentina/Buenos_Aires"
  windows:
    - days: [Mon, Tue, Wed, Thu, Fri]
      start: "09:00"
      end: "18:00"
verificationRequirement: "MANDATORY: Owner must visually confirm official Banco Comafi channels (<OFFICIAL_VERIFIED_CHANNEL>, official web chat portal, and official claims email <OFFICIAL_CLAIMS_EMAIL>) before any outreach."
escalationTriggers:
  - "Automated WhatsApp or web chat assistant loops in self-service links without routing to a human advisor"
  - "Human advisor refuses to provide a written claim number (<CASE_NUMBER>) or written fee-waiver/cancellation confirmation"
  - "Advisor proposes a conditional waiver, package downgrade, or cancellation requiring explicit owner approval"
  - "Advisor requests Online Banking authentication, token/OTP validation, or biometric verification"
hardStops:
  - "Never log into Home Banking Comafi or share Clave Comafi, Token, OTPs, CVVs, full card PANs, or biometric selfies"
  - "Never accept a binding fee waiver with new paid products, package downgrade, or irreversible product cancellation without explicit owner approval"
  - "Always demand a written claim number (<CASE_NUMBER>) and written confirmation of any waiver or cancellation"
  - "Never lie if directly asked whether an automated assistant is helping draft messages"
lastVerified: "2026-12-10"
---

# Banco Comafi — Multi-Channel Web Chat & Formal BCRA Written-Claim Playbook

Covers account/package maintenance fee waivers (`bonificación de mantenimiento de cuenta / paquete`), billing discrepancy claims, and formal product cancellations with Banco Comafi (Argentina). Because Comafi's automated messaging channels frequently deflect retention or formal cancellation requests without direct WhatsApp human escalation, this playbook prioritizes a clean multi-channel pivot to supervised **`web_chat`** and **`formal_email`** backed by Banco Central de la República Argentina (BCRA) consumer-protection rules.

## Menu Navigation

- **Pre-flight channel verification**: Confirm official verified badges and official domain/contact addresses (`<OFFICIAL_VERIFIED_CHANNEL>`, official web chat portal, `<OFFICIAL_CLAIMS_EMAIL>`) before initiating contact.
- **Business-hours discipline**: Initiate interactive chat strictly inside `Mon–Fri 09:00–18:00 America/Argentina/Buenos_Aires` when human customer-service advisors are staffed.
- **Automated chat detection**:
  - When interacting via `<OFFICIAL_VERIFIED_CHANNEL>` (if available and authorized under a bounded `personal` mandate), use `wa_menu_reply` on fresh interactive menus and fall back to `wa_send_text` only on `ERR_UNSUPPORTED_OPERATION` or expired menus.
  - If the automated WhatsApp or web assistant repeats FAQ links, redirects to Home Banking login, or fails to route to a human advisor within two turns, **stop retrying the bot** and trigger a clean Multi-Channel Pivot (`billcutter_case_upsert` -> `web_chat` or `formal_email`).
- **Supervised `web_chat` boundary**: When pivoting to Comafi's official web chat, the owner handles any portal access personally; the agent strictly drafts concise written negotiation messages and never enters credentials, tokens, or OTPs.

## Human Escalation Tactics

- **In supervised `web_chat` or WhatsApp chat (during business hours)**: Use concise, polite Spanish requests aimed at written terms and an official ticket reference:
  - `"Hola, necesito gestionar por escrito la bonificación del 100% del mantenimiento de mi paquete/cuenta o conocer alternativas de menor costo con un asesor humano."`
  - `"Por favor indicarme el número de gestión o reclamo por escrito (<CASE_NUMBER>) para dejar constancia de esta consulta."`
  - `"Si este canal no puede emitir confirmación escrita de bonificación o baja, solicito el canal formal de reclamos conforme a la normativa del BCRA."`
- **Immediate auto-stop on human join**: If a named human advisor responds in WhatsApp, immediately stop automated persistence loops, alert the owner, and continue interactively.
- **Formal written email escalation (`formal_email`)**: When chat cannot resolve a fee waiver, billing discrepancy, or product cancellation in writing, pivot the case channel in `billcutter_case_upsert` to `formal_email` and prepare a formal written claim addressed to `<OFFICIAL_CLAIMS_EMAIL>` citing BCRA's **"Protección de los Usuarios de Servicios Financieros"** (Texto Ordenado BCRA):
  - Explicitly request an official **written claim/management number (`<CASE_NUMBER>`)** upon receipt.
  - Explicitly request **written confirmation** of the agreed fee waiver, refund/credit adjustment, or product cancellation (*"constancia escrita de bonificación / baja"* and cessation of future maintenance fees).
  - Keep the draft factual, calm, and free of sensitive credentials (never include passwords, tokens, PINs, CVVs, or full card PANs).
  - Example sanitized Spanish email template (owner reviews and sends manually):

```text
Asunto: Solicitud de bonificación / reclamo formal — <PRODUCT_OR_PACKAGE_TIER> (<BILLING_PERIOD>)

Estimados,

En mi carácter de usuario de servicios financieros y en el marco de las normas sobre
"Protección de los Usuarios de Servicios Financieros" del Banco Central de la República
Argentina (BCRA), solicito formalmente por escrito:

1. La revisión y bonificación del 100% del cargo de mantenimiento correspondiente a
   <PRODUCT_OR_PACKAGE_TIER> para el período <BILLING_PERIOD> (o, en su defecto, el
   detalle escrito de alternativas sin costo adicional ni productos vinculados).
2. La emisión inmediata del número de gestión / reclamo por escrito (<CASE_NUMBER>).
3. La confirmación escrita de las condiciones finales impuestos incluidos (o, en caso de
   solicitar la baja de producto, la constancia escrita de baja definitiva y cese de cargos).

Aclaración: esta comunicación es únicamente para obtener propuesta y constancia por escrito;
no autorizo la contratación de nuevos productos ni cargos adicionales.

Atentamente,
<OWNER_DISPLAY_NAME>
```

## Negotiation Anchors

- **100% maintenance fee waiver (6–12 months)**: Request a full maintenance-fee waiver without enrolling in new paid insurance, investment add-ons, or unrelated products.
- **Billing discrepancy / post-cancellation charge claim**: If a promised waiver was omitted on the next statement or a cancelled product was billed again, reference the prior `<CASE_NUMBER>` and request full reversal/credit of the undue charge plus tax adjustments in writing.
- **Transparent downgrade or cancellation comparison**: Request exact written final tax-inclusive fees for lower-tier packages or standalone basic products, detailing any impact on cards, credit limits, active installments (`cuotas vigentes`), or linked USD/ARS accounts.
- **Non-binding guard**: Always clarify `"Por ahora es solo consulta para evaluar condiciones por escrito; por favor no aplicar cambios todavía"` until the owner explicitly approves.

## Written-Terms Checklist

Before escalating an offer or closing a claim for owner approval, capture in writing and log via `billcutter_case_upsert`:

- [ ] Official written claim, ticket, or management number (`<CASE_NUMBER>`)
- [ ] Exact final monthly/annual fee **including VAT and all taxes** (current vs. proposed waived/downgraded fee)
- [ ] Exact waiver percentage (e.g., 100%), duration in months, and start/end validity dates (or written cancellation effective date)
- [ ] Qualifying conditions (spend/balance/autopay thresholds, or explicit confirmation of unconditional waiver with zero extra paid products)
- [ ] Written impact of any downgrade/cancellation on linked credit cards, credit limits, active installments, and ARS/USD accounts
- [ ] Explicit written confirmation of zero lock-in, zero early-cancellation penalty, and cessation of disputed charges

## Hard Stops

- **Zero Home Banking & Zero Credentials**: Never log into authenticated Home Banking Comafi or share Clave Comafi, Token, OTPs, CVVs, full card PANs, or biometric selfies.
- **Owner approval required**: Never accept binding fee terms, paid add-ons, package downgrades, or irreversible product cancellations without explicit owner confirmation.
- **Written proof mandatory**: Never treat a verbal or unnumbered chat assurance as closed—always require `<CASE_NUMBER>` and written confirmation, and schedule next-bill verification via `billcutter-verify`.
- **Honesty about automation**: Never lie if directly asked whether an automated assistant is helping draft messages.

## Fallback Channels

- Official automated/supervised web chat portal: `<OFFICIAL_WEB_CHAT_PORTAL>` (primary interactive pivot when WhatsApp does not escalate to humans; owner logs in personally).
- Official formal claims email: `<OFFICIAL_CLAIMS_EMAIL>` (primary written escalation channel citing BCRA *"Protección de los Usuarios de Servicios Financieros"* for written `<CASE_NUMBER>` and waiver/cancellation confirmation).
- Official WhatsApp Business channel: `<OFFICIAL_VERIFIED_CHANNEL>` (verified badge mandatory before any outreach).
- Official customer support / retention phone line: `<OFFICIAL_SUPPORT_PHONE>` (human-only phone fallback with prepared script and `<CASE_NUMBER>`).
- Official branch / formal BCRA consumer-protection filing: human-only escalation if written bank response exceeds statutory BCRA deadlines or remains unresolved.
