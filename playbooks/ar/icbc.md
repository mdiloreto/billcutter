---
provider: "ICBC Argentina"
country: "ar"
category: "bank"
recommendedAccountRole: "personal"
businessHours:
  timezone: "America/Argentina/Buenos_Aires"
  windows:
    - days: [Mon, Tue, Wed, Thu, Fri]
      start: "08:00"
      end: "20:00"
verificationRequirement: "Owner must confirm the official verified ICBC Argentina WhatsApp Business channel (<OFFICIAL_VERIFIED_CHANNEL>) displays the official verification badge before first outreach."
escalationTriggers:
  - "Bot requests national ID step during menu navigation (requires explicit owner authorization before proceeding)"
  - "Automated letter-menu resets twice during silence or inactivity"
  - "Human advisor redirects retention/fee-waiver requests exclusively to the retention phone channel"
  - "Advisor presents a concrete written fee waiver or downgrade offer requiring owner approval"
hardStops:
  - "Never transmit personal identification numbers unless explicitly authorized by the owner for the current session; never share passwords, Clave ICBC, tokens, OTPs, CVVs, or selfies"
  - "Never send automated persistence messages outside Mon–Fri 08:00–20:00 America/Argentina/Buenos_Aires"
  - "Never accept a binding fee waiver with conditions, package downgrade, or cancellation without explicit owner approval"
  - "Never lie if directly asked whether an automated assistant is helping compose messages"
lastVerified: "2026-12-09"
---

# ICBC Argentina — Business-Hours Letter-Menu & Retention Redirect Playbook

Covers package/card maintenance fee reviews with ICBC Argentina via `<OFFICIAL_VERIFIED_CHANNEL>`. ICBC's WhatsApp assistant relies heavily on business-hours-gated letter menus (`A`, `B`, `C`, ...) and frequently routes formal retention waivers to a dedicated retention phone desk.

## Menu Navigation

- **Strict business-hours window**: Start and maintain sessions strictly inside `Mon–Fri 08:00–20:00 America/Argentina/Buenos_Aires` so the `"Hablar con un asesor"` branch is available.
- **Letter-menu navigation pattern**:
  1. Start with a concise greeting to trigger the root menu.
  2. Follow the **Cards / Packages** branch (e.g., `Tarjetas` or `Paquetes / Cuentas`) using `wa_menu_reply` if interactive buttons/lists are present, or deterministically sending the matching letter/option label via `wa_send_text` with a new idempotency key when text menus are shown or an interactive menu expires.
  3. **User-authorized ID step**: If the bot asks for a basic document number to look up the queue, pause and confirm with the owner if not explicitly pre-authorized for this session; **never** provide passwords, PINs, tokens, or OTPs.
  4. Select the **"Hablar con un asesor"** (Talk to Advisor) option once unlocked in the submenu.
- **Bot timeout & reset recovery**: If the bot resets to the main menu during silence or queue waiting, detect the reset prompt cleanly and re-enter the letter-menu path from step 1 rather than sending out-of-context free text into a menu state.

## Human Escalation Tactics

- Keep menu replies strictly matched to the active letter/option until a human advisor queue is reached.
- Once connected or prompted for the inquiry reason, state clearly in Spanish:
  - `"Hola, quiero consultar por la bonificación 100% del mantenimiento de mi paquete/tarjetas o conocer las alternativas de plan más económico, por escrito."`
- Disable automated persistence immediately the moment a named human advisor joins, alert the owner, and switch to interactive turns.
- **Clean phone-retention redirect detection**: If the human advisor confirms that WhatsApp chat cannot process fee waivers or retention discounts and directs the customer to the dedicated retention phone channel, do **not** loop or argue fruitlessly. Request a written `<CASE_NUMBER>`, confirm current tax-inclusive fee and active conditions in writing, close politely, and hand off a concise phone script to the owner.

## Negotiation Anchors

- **100% maintenance fee waiver (6–12 months)**: Ask whether an unconditional or existing-usage fee waiver can be applied without enrolling in new paid insurance or fee-bearing products.
- **Written downgrade comparison**: Ask for the exact tax-inclusive monthly fee of lower-tier packages or standalone card options, plus which cards, credit limits, active installments (`cuotas`), or loyalty points would be affected.
- **Non-binding consultation**: Explicitly state `"Por ahora es solo consulta para evaluarlo; por favor no aplicar cambios todavía"` until owner confirmation.

## Written-Terms Checklist

Before escalating an offer or phone-retention handoff to the owner, capture in writing and log via `billcutter_case_upsert`:

- [ ] Written case / management number (`<CASE_NUMBER>`)
- [ ] Current and proposed **final tax-inclusive monthly fee**
- [ ] Exact waiver percentage and validity window (start and end dates)
- [ ] Any qualifying conditions (spend, payroll/autopay, balance) or confirmation that no new paid products are added
- [ ] Written downgrade/unbundling impact on credit cards, limits, active installments, and points/benefits
- [ ] Explicit confirmation of zero lock-in / zero early-cancellation penalty (or explicit note that retention requires phone channel handoff)

## Hard Stops

- **Business-hours discipline**: Never run persistence loops outside `Mon–Fri 08:00–20:00 America/Argentina/Buenos_Aires`.
- **Zero credentials & zero homebanking**: Never log into Access Banking / ICBC Mobile or share passwords, tokens, OTPs, CVVs, or biometric selfies. Only proceed through basic non-secret ID lookup steps when explicitly authorized by the owner.
- **Explicit owner approval**: Never approve binding changes, downgrades, or cancellations without owner sign-off.
- **Honesty about automation**: Never lie if asked directly whether an automated assistant is assisting the chat.

## Fallback Channels

- Official WhatsApp Business channel: `<OFFICIAL_VERIFIED_CHANNEL>` (verified badge required).
- Official retention phone line: `<OFFICIAL_RETENTION_LINE>` (primary fallback when WhatsApp advisor states retention waivers are phone-only; provide owner with `<CASE_NUMBER>` and pre-briefed script).
- Official branch / executive advisor channel: human-only fallback for written package changes.
