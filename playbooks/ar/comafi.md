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
verificationRequirement: "Owner must confirm the official Banco Comafi channel before outreach and visually verify the badge for <OFFICIAL_VERIFIED_CHANNEL> when using WhatsApp."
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
lastVerified: "2026-12-11"
---

# Banco Comafi — Package Fees and Financial Claims Playbook

Covers maintenance-fee reviews, billing discrepancies, and requests for written cancellation terms. Banco Comafi publishes its virtual assistant Sofía on WhatsApp and phone support from 08:00 to 20:00 on business days. The playbook uses 09:00–18:00 on weekdays as a conservative WhatsApp contact window. Confirm human availability in the selected channel. [Banco Comafi contact channels](https://www.comafi.com.ar/Como-consulto-el-saldo-de-mis-cuentas-y-productos-1148.note.aspx)

## Menu Navigation

- Ask the owner to verify the selected channel against the bank's official site before outreach. For WhatsApp, verify the alias and badge.
- Use `wa_menu_reply` on a fresh interactive menu when the options shown match the inquiry. For an expired menu or `ERR_UNSUPPORTED_OPERATION`, use the visible option label and a fresh idempotency key if a text reply is appropriate.
- If Sofía repeats self-service links or cannot hand off to a person within two turns, stop retrying and give the owner the summary for phone or a bank claim. The owner handles any authenticated session.

## Human Escalation Tactics

- If a human advisor is available, ask for written terms and an official reference using wording like this.
  - `"Hola, necesito gestionar por escrito la bonificación del 100% del mantenimiento de mi paquete/cuenta o conocer alternativas de menor costo con un asesor humano."`
  - `"Por favor indicarme el número de gestión o reclamo por escrito (<CASE_NUMBER>) para dejar constancia de esta consulta."`
  - `"Si este canal no puede emitir confirmación escrita de bonificación o baja, solicito el canal formal de reclamos conforme a la normativa del BCRA."`
- **Immediate auto-stop on human join**: If a named human advisor responds in WhatsApp, immediately stop automated persistence loops, alert the owner, and continue interactively.
- For a billing dispute or confirmation that the chat cannot resolve, give the owner a sanitized draft and the known case reference. The owner presents the claim through a channel listed by Banco Comafi, such as the contact form, phone, or a written submission at a branch. Ask for the claim number and retain the filing date. The owner relays the filing method, date, and any claim number to a separate `ops` session for the case record. [Banco Comafi financial-user service](https://www.comafi.com.ar/usuario-fiduciario/)

Example draft for a written submission to Banco Comafi.

```text
Asunto: Solicitud de bonificación / reclamo formal — <PRODUCT_OR_PACKAGE_TIER> (<BILLING_PERIOD>)

Estimados,

En mi carácter de usuario de servicios financieros y en el marco de las normas sobre
"Protección de los Usuarios de Servicios Financieros" del Banco Central de la República
Argentina (BCRA), solicito formalmente por escrito:

1. La revisión y bonificación del 100% del cargo de mantenimiento correspondiente a
   <PRODUCT_OR_PACKAGE_TIER> para el período <BILLING_PERIOD> (o, en su defecto, el
   detalle escrito de alternativas sin costo adicional ni productos vinculados).
2. El número de gestión o reclamo por escrito (<CASE_NUMBER>).
3. La confirmación escrita de las condiciones finales impuestos incluidos (o, en caso de
   solicitar la baja de producto, la constancia escrita de baja definitiva y cese de cargos).

Solicito una propuesta y constancia por escrito. No autorizo la contratación de nuevos
productos ni cargos adicionales.

Atentamente,
<OWNER_DISPLAY_NAME>
```

## Negotiation Anchors

- **100% maintenance fee waiver (6–12 months)**: Request a full maintenance-fee waiver without enrolling in new paid insurance, investment add-ons, or unrelated products.
- **Billing discrepancy / post-cancellation charge claim**: If a promised waiver was omitted on the next statement or a cancelled product was billed again, reference the prior `<CASE_NUMBER>` and request full reversal/credit of the undue charge plus tax adjustments in writing.
- **Transparent downgrade or cancellation comparison**: Request exact written final tax-inclusive fees for lower-tier packages or standalone basic products, detailing any impact on cards, credit limits, active installments (`cuotas vigentes`), or linked USD/ARS accounts.
- **Non-binding guard**: Always clarify `"Por ahora es solo consulta para evaluar condiciones por escrito; por favor no aplicar cambios todavía"` until the owner explicitly approves.

## Written-Terms Checklist

Capture the terms in writing and give the owner a sanitized summary to record with `billcutter_case_upsert` in a separate `ops` session.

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

- Use Sofía for inquiries on the verified WhatsApp channel. Hand off to the owner for bank phone support when a human advisor is needed. [Banco Comafi contact channels](https://www.comafi.com.ar/Como-consulto-el-saldo-de-mis-cuentas-y-productos-1148.note.aspx)
- For a formal claim, the owner can use the bank's listed contact form, phone, or branch. Keep the claim number and filing date. [Banco Comafi financial-user service](https://www.comafi.com.ar/usuario-fiduciario/)
- For an unresolved financial claim or an unsatisfactory response, the owner can use the BCRA's second-instance web form once at least 10 business days have passed from filing with Banco Comafi. Keep the bank claim number and response, if any. [BCRA financial product and service claims](https://www.bcra.gob.ar/reclamo-productos-servicios-financieros/)
