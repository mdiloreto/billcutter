---
provider: "<Provider Display Name>"
country: "<cc>"
category: "telecom" # telecom | bank | utility | insurance | subscription
recommendedAccountRole: "personal" # personal (when provider verifies registered phone) | bot
businessHours:
  timezone: "UTC" # Valid IANA timezone, e.g. America/Argentina/Buenos_Aires
  windows:
    - days: [Mon, Tue, Wed, Thu, Fri]
      start: "09:00"
      end: "18:00"
verificationRequirement: "Owner must confirm the official verified WhatsApp Business channel (<OFFICIAL_VERIFIED_CHANNEL>) before sending the first message."
escalationTriggers:
  - "Bot repeats the same automated menu twice without routing to a human advisor"
  - "Human advisor requests identity validation, binding plan acceptance, downgrade, or cancellation"
hardStops:
  - "Never accept a binding offer, downgrade, or cancellation without explicit owner approval"
  - "Never share passwords, PINs, OTPs, security tokens, CVVs, or biometric selfies"
  - "Never lie if directly asked whether the message is assisted by an automated tool"
lastVerified: "2026-12-09"
---

# <Provider Display Name> Playbook

Short overview of the service type, official channel verification note (`<OFFICIAL_VERIFIED_CHANNEL>`), and typical retention cycle.

## Menu Navigation

- Describe expected initial WhatsApp Business interactive menu (`buttons`, `list`, `native_flow`) and exact text-fallback options if `wa_menu_reply` returns expired or `ERR_UNSUPPORTED_OPERATION`.
- Note how to re-enter the menu if the automated session times out during silence.

## Human Escalation Tactics

- List concise, polite phrases in the local language that route past self-service loops to a human retention/billing advisor.
- Specify business-hours pacing guidance and immediate auto-stop once a named human advisor joins.

## Negotiation Anchors

- List public, verifiable retention levers (competitor comparable bundles, tenure, fee-waiver tiers, unbundling/downgrade quotes).
- Always state `"consult only, do not apply changes yet"` until the owner approves the written offer.

## Written-Terms Checklist

Before escalating an offer to the owner for approval, collect in writing:

- [ ] Written claim, ticket, or case number (`<CASE_NUMBER>`)
- [ ] Exact final monthly/annual amount **including all taxes**
- [ ] Promotional duration and exact start/end validity dates
- [ ] Conditions (e.g., whether discount tracks future list-price increases, spend/balance thresholds, or product dependencies)
- [ ] Downgrade/unbundling impact on linked services, cards, limits, or active installments
- [ ] Explicit confirmation of zero lock-in / zero early-cancellation penalty

## Hard Stops

- Stop and escalate to the owner before accepting any binding offer, downgrade, add-on, or cancellation.
- Never log into authenticated homebanking or share passwords, OTPs, tokens, CVVs, or selfies.
- Never misrepresent identity if directly asked about automation.

## Fallback Channels

- Official WhatsApp Business channel: `<OFFICIAL_VERIFIED_CHANNEL>` (verify official green checkmark before outreach).
- Official retention / support phone line: `<OFFICIAL_RETENTION_LINE>` (hand off to owner with collected `<CASE_NUMBER>` and concise call script if chat cannot process retention).
- Official app / branch channel: human-only fallback when written chat retention is unavailable.
