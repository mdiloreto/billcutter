import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { addIsoDateDays, computeNextBillingCheckDate, diffIsoDatesDays, formatLocalIsoDate, IsoDateSchema, openBillcutterStore } from './store.js';

const id = z.string().min(1).max(1024);
const Rule = z.strictObject({
  source: z.enum(['gmail', 'microsoft-graph']),
  scopeId: id,
  sender: z.email(),
  service: z.string().trim().min(1).max(256).regex(/^[^\r\n]+$/),
  providerSlug: id,
  profileId: id,
  caseId: id,
  currency: z.enum(['ARS', 'USD']),
  periodStart: IsoDateSchema,
  periodEnd: IsoDateSchema,
  dueDate: IsoDateSchema.optional(),
  confirmedFullCycleWithTaxes: z.literal(true).optional(),
  confirmedUniqueService: z.literal(true).optional(),
});
type Rule = z.infer<typeof Rule>;

const text = z.strictObject({ untrusted: z.literal(true), text: z.string() });
const message = {
  id, receivedDateTime: z.iso.datetime({ offset: true }), sender: text, subject: text.optional(),
  hasAttachments: z.boolean(),
};
const Discovery = z.discriminatedUnion('source', [
  z.strictObject({
    source: z.literal('gmail'), labelId: id, status: z.literal('complete'), matchedMessageCount: z.int(),
    receivedSince: z.iso.datetime(), receivedBefore: z.iso.datetime(),
    messages: z.array(z.strictObject({ ...message, threadId: id, body: text })).max(100),
  }),
  z.strictObject({
    source: z.literal('microsoft-graph'), folderId: id, hasMore: z.literal(false),
    receivedSince: z.iso.datetime(), receivedBefore: z.iso.datetime().optional(),
    messages: z.array(z.strictObject({
      ...message, internetMessageId: text.optional(),
      body: z.strictObject({ contentType: z.literal('text'), content: text }),
    })).max(100),
  }),
]);

class Review extends Error {}

function readJson(path: string, limit: number): unknown {
  const fd = path === '-' ? 0 : openSync(path, 'r');
  try {
    const buffer = Buffer.allocUnsafe(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > limit) throw new Review('input_too_large');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)));
  } finally {
    if (path !== '-') closeSync(fd);
  }
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function amountMinor(amount: string, currency: Rule['currency']): number {
  const local = /^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:\.\d{3})+),\d{2}$/;
  const us = /^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)\.\d{2}$/;
  if (!local.test(amount) && !(currency === 'USD' && us.test(amount))) {
    throw new Review('unsupported_total');
  }
  const minor = amount.replaceAll(/[.,]/g, '');
  if (minor.length > 12) throw new Review('unsupported_total');
  return Number(minor);
}

function normalizeService(value: string): string {
  return value.normalize('NFD').replaceAll(/\p{M}/gu, '').trim().toLowerCase()
    .replaceAll(/\s+/g, ' ').replace(/(\d) gb$/, '$1gb');
}

function noticeTotal(rule: Rule, lines: string[], received: string, dueDate: string): number {
  if (rule.currency !== 'ARS' || !rule.confirmedFullCycleWithTaxes || !rule.confirmedUniqueService ||
      !/^movistar movil \d+gb$/.test(normalizeService(rule.service))) {
    throw new Review('confirm_currency_cycle_and_service');
  }
  const due = lines.filter(line => /^Vencimiento\b/i.test(line));
  const printedDate = lines[lines.indexOf('Vencimiento') + 1];
  const amounts = [];
  let charges = 0;
  for (const [index, line] of lines.entries()) {
    if (!/\btotal\b/i.test(line)) continue;
    if (/^Total (?:servicios|descuentos)$/i.test(line)) continue;
    if (/^Total cargos del per[ií]odo$/i.test(line)) charges++;
    else if (!/^Total a pagar$/i.test(line)) throw new Review('ambiguous_or_partial_invoice');
    const amount = /^\$\s*([\d.,]+)$/.exec(lines[index + 1] ?? '');
    amounts.push(amountMinor(amount?.[1] ?? '', 'ARS'));
  }
  if (due.length !== 1 || due[0] !== 'Vencimiento' || printedDate !== dueDate.split('-').reverse().join('/') ||
      dueDate < received || diffIsoDatesDays(rule.periodEnd, dueDate) > 31 ||
      lines.filter(line => /^movistar movil\b/.test(normalizeService(line))).length !== 1 ||
      lines.some(line => /^(?:Servicio|Per[ií]odo)\b|\bUSD\b/i.test(line))) {
    throw new Review('check_service_and_due_date');
  }
  const [amount] = amounts;
  if (charges !== 1 || amounts.length < 2 || amounts.length > 3 || amount === undefined ||
      amounts.some(other => other !== amount)) {
    throw new Review('ambiguous_or_partial_invoice');
  }
  return amount;
}

function invoiceTotal(rule: Rule, lines: string[], received: string, subject: string): number {
  const partial = /\b(?:parcial(?:es)?|partial|prorrat\w*|pro[- ]?rat\w*|subtotal|anticipo|estimad[oa]s?|estimated?)\b/i;
  if (received < rule.periodEnd || diffIsoDatesDays(rule.periodEnd, received) > 31 ||
      partial.test(subject) || lines.some(line => partial.test(line))) {
    throw new Review('ambiguous_or_partial_invoice');
  }
  if (rule.dueDate) return noticeTotal(rule, lines, received, rule.dueDate);

  const periods = lines.filter(line => /^Per[ií]odo\b/i.test(line));
  const totals = lines.filter(line => /\btotal\b/i.test(line));
  if (lines.filter(line => /^Servicio\b/i.test(line)).length !== 1 || periods.length !== 1 || totals.length !== 1) {
    throw new Review('ambiguous_or_partial_invoice');
  }
  const period = /^Per[ií]odo: (\d{4}-\d{2}-\d{2}) al (\d{4}-\d{2}-\d{2})$/i.exec(periods[0] ?? '');
  if (period?.[1] !== rule.periodStart || period[2] !== rule.periodEnd) throw new Review('period_mismatch');
  const total = /^Total(?: a pagar)? \(impuestos incluidos\): (ARS|USD) (\S+)$/i.exec(totals[0] ?? '');
  if (total?.[1] !== rule.currency) throw new Review('unsupported_total');
  return amountMinor(total[2] ?? '', rule.currency);
}

function matchInvoice(rule: Rule, input: unknown, now: number, timezone: string) {
  const result = Discovery.safeParse(input);
  if (!result.success) throw new Review('incomplete_or_invalid_discovery');
  const mail = result.data;
  if (mail.source !== rule.source || (mail.source === 'gmail'
    ? mail.labelId !== rule.scopeId || mail.matchedMessageCount !== mail.messages.length
    : mail.folderId !== rule.scopeId)) {
    throw new Review('scope_or_count_mismatch');
  }
  const invoices = [];
  const ids = new Set<string>();
  const marker = normalizeService(rule.dueDate ? rule.service : `Servicio: ${rule.service}`);
  for (const item of mail.messages) {
    const received = Date.parse(item.receivedDateTime);
    if (ids.has(item.id) || received > now || received < Date.parse(mail.receivedSince) ||
        (mail.receivedBefore !== undefined && received >= Date.parse(mail.receivedBefore))) {
      throw new Review('duplicate_or_out_of_window');
    }
    ids.add(item.id);
    if (item.hasAttachments) throw new Review('check_attachments');
    const address = /^[^<>@\r\n]*<([^<>]+)>$/.exec(item.sender.text)?.[1] ?? item.sender.text;
    if (address !== rule.sender) continue;

    const body = 'content' in item.body ? item.body.content.text : item.body.text;
    const lines = body.split(/\r?\n/).map(line => line.trim().replaceAll(/\s+/g, ' ')).filter(Boolean);
    if (!lines.some(line => normalizeService(line) === marker)) continue;
    invoices.push({
      observedAmountMinor: invoiceTotal(rule, lines, formatLocalIsoDate(received, timezone), item.subject?.text ?? ''),
      observedInvoiceRef: `mail-${hash([mail.source, item.id])}`,
      fingerprint: hash(item),
    });
  }
  const [invoice] = invoices;
  if (!invoice || invoices.length !== 1) throw new Review('no_unique_match');
  return invoice;
}

const Verification = z.object({
  id, expected: z.int().nonnegative(), comparison: z.int().positive(), reference: z.string().trim().min(1),
  checkDate: IsoDateSchema, validUntil: IsoDateSchema.nullable(), status: z.string(),
  caseStatus: z.string(), observed: z.int().nullable(), planLabel: z.string(), category: z.string(),
});

function inspect(db: DatabaseSync, rule: Rule, invoice: ReturnType<typeof matchInvoice>) {
  const { caseId, profileId, providerSlug, currency, periodStart, periodEnd } = rule;
  const rows = db.prepare(`
    SELECT v.id, v.expected_check_date AS checkDate, v.expected_amount_minor AS expected,
           v.comparison_amount_minor AS comparison, v.comparison_evidence_untrusted AS reference,
           v.status, v.observed_amount_minor AS observed, c.status AS caseStatus, c.valid_until AS validUntil,
           c.terms_untrusted, c.kind, c.ticket_ref, c.achieved_monthly_minor, c.achieved_pct,
           p.plan_label AS planLabel, p.category, p.updated_at
      FROM bill_verifications v JOIN cases c ON c.id = v.case_id
      JOIN service_profiles p ON p.id = c.profile_id AND p.provider_slug = c.provider_slug
     WHERE c.id = ? AND p.id = ? AND p.provider_slug = ? AND p.currency = ?
       AND v.followup_case_id IS NULL
       AND (c.achieved_monthly_minor IS NULL OR c.achieved_monthly_minor = v.expected_amount_minor)
     LIMIT 2`).all(caseId, profileId, providerSlug, currency);
  const result = Verification.safeParse(rows[0]);
  if (!result.success || rows.length !== 1) throw new Review('check_case_and_comparison');
  const service = normalizeService(rule.service);
  if (normalizeService(result.data.planLabel) !== service ||
      (rule.dueDate && (result.data.category !== 'telco' ||
        !['movistar', 'movistar-ar', 'movistar-argentina'].includes(providerSlug)))) {
    throw new Review('check_service_profile');
  }
  const otherProfiles = db.prepare(`
    SELECT plan_label FROM service_profiles WHERE provider_slug = ? AND currency = ? AND id <> ?
  `);
  for (const other of otherProfiles.iterate(providerSlug, currency, profileId)) {
    if (typeof other.plan_label !== 'string' || normalizeService(other.plan_label) === service) {
      throw new Review('ambiguous_service_profile');
    }
  }
  const { id, expected, comparison, reference, checkDate, validUntil, status, caseStatus, observed } = result.data;
  if (![0, 1].includes(diffIsoDatesDays(periodEnd, checkDate)) || (validUntil && periodEnd > validUntil)) {
    throw new Review('check_billing_cycle');
  }
  const { observedAmountMinor, observedInvoiceRef } = invoice;
  if (observedAmountMinor > expected) throw new Review('overcharge');
  const evidence = {
    caseId, currency, periodStart, periodEnd, cadence: 'monthly', complete: true,
    observedAmountMinor, observedInvoiceRef, comparisonAmountMinor: comparison,
    comparisonInvoiceRef: `comparison-${hash(reference)}`,
  } as const;
  const conflicts = db.prepare(`
    SELECT * FROM savings_evidence WHERE observed_invoice_ref = ?
       OR (profile_id = ? AND currency = ? AND period_start <= ? AND period_end >= ?) LIMIT 2
  `).all(observedInvoiceRef, profileId, currency, periodEnd, periodStart);
  const [prior] = conflicts;
  const recorded = conflicts.length === 1 && prior?.case_id === caseId &&
    prior.profile_id === profileId && prior.provider_slug === providerSlug && prior.currency === currency &&
    prior.period_start === periodStart && prior.period_end === periodEnd && prior.complete === 1 &&
    prior.cadence === 'monthly' && prior.observed_invoice_ref === observedInvoiceRef &&
    prior.comparison_invoice_ref === evidence.comparisonInvoiceRef && prior.observed_amount_minor === observedAmountMinor &&
    prior.comparison_amount_minor === comparison && status === 'verified' && caseStatus === 'verified' &&
    observed === observedAmountMinor;
  if (!recorded && (prior || status !== 'pending' || observed !== null ||
      !['accepted_by_user', 'verifying_bill'].includes(caseStatus))) {
    throw new Review('conflicting_or_closed');
  }
  // A successful application changes these three fields. Validate them separately for safe replay.
  const digest = hash([rule, invoice, { ...rows[0], status: null, caseStatus: null, observed: null }]);
  return {
    verificationId: id, evidence, recorded,
    preview: {
      currency, periodStart, periodEnd, observedAmountMinor, expectedAmountMinor: expected,
      comparisonAmountMinor: comparison, savingsMinor: Math.max(0, comparison - observedAmountMinor), digest,
    },
  };
}

type Reconciliation =
  | ({ status: 'preview' | 'recorded' | 'already_recorded'; reason?: never } & ReturnType<typeof inspect>['preview'])
  | { status: 'review'; reason: string; digest?: never };

export function reconcile(
  options: { rule: string; mail: string; apply?: string }, dbPath: string, timezone: string,
): Reconciliation {
  try {
    const rule = Rule.parse(readJson(options.rule, 16_384));
    const now = Date.now();
    const nextCycle = computeNextBillingCheckDate(rule.periodStart, Number(rule.periodStart.slice(-2)));
    if (addIsoDateDays(rule.periodEnd, 1) !== nextCycle || rule.periodEnd > formatLocalIsoDate(now, timezone)) {
      throw new Review('check_billing_cycle');
    }
    const invoice = matchInvoice(rule, readJson(options.mail, 8 * 1024 * 1024), now, timezone);
    const inspectCurrent = (db: DatabaseSync) => {
      const match = inspect(db, rule, invoice);
      if (options.apply !== undefined && options.apply !== match.preview.digest) throw new Review('stale_preview');
      return match;
    };
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const match = inspectCurrent(db);
      if (match.recorded) return { status: 'already_recorded', ...match.preview };
      if (options.apply === undefined) return { status: 'preview', ...match.preview };
    } finally {
      db.close();
    }
    const store = openBillcutterStore({ dbPath, timezone });
    try {
      return store.agentStore.inTransaction<Reconciliation>(() => {
        const { verificationId, evidence, recorded, preview } = inspectCurrent(store.db);
        if (recorded) return { status: 'already_recorded', ...preview };
        const result = store.recordBillVerification({
          verificationId, caseId: rule.caseId, currency: rule.currency, observedAmountMinor: invoice.observedAmountMinor,
        });
        if (result.verification.status !== 'verified' || store.recordSavingsEvidence(evidence).conflict) {
          throw new Review('conflicting_or_closed');
        }
        return { status: 'recorded', ...preview };
      });
    } finally {
      store.close();
    }
  } catch (error) {
    return { status: 'review', reason: error instanceof Review ? error.message : 'check_files_rule_and_ledger' };
  }
}
