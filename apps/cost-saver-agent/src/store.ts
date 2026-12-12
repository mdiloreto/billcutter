import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import {
  AgentSdkError,
  openAgentStore,
  UntrustedTextSchema,
  WEEKDAYS,
  wrapUntrustedText,
  type AgentStore,
  type OpenAgentStoreOptions,
  type UntrustedText,
  type Weekday,
} from '@whatsapp-agents/sdk';
import { z } from 'zod';
import { assertNoSensitiveData } from './sensitive-data-guard.js';

// ============================================================================
// Domain Enums & Zod Schemas
// ============================================================================

export const SERVICE_CATEGORIES = [
  'bank',
  'card',
  'telco',
  'isp',
  'utility',
  'insurance',
  'subscription',
] as const;
export const ServiceCategorySchema = z.enum(SERVICE_CATEGORIES);
export type ServiceCategory = z.infer<typeof ServiceCategorySchema>;

export const BENEFIT_TYPES = [
  'rebate',
  'discount_pct',
  'fee_waiver',
  'competitor_quote',
] as const;
export const BenefitTypeSchema = z.enum(BENEFIT_TYPES);
export type BenefitType = z.infer<typeof BenefitTypeSchema>;

export const SOURCE_TIERS = [
  'public_web',
  'builtin_connector',
  'browser_supervised',
  'mail_readonly',
  'manual',
] as const;
export const SourceTierSchema = z.enum(SOURCE_TIERS);
export type SourceTier = z.infer<typeof SourceTierSchema>;

export const OPPORTUNITY_STATUSES = [
  'discovered',
  'active',
  'expired',
  'dismissed',
] as const;
export const OpportunityStatusSchema = z.enum(OPPORTUNITY_STATUSES);
export type OpportunityStatus = z.infer<typeof OpportunityStatusSchema>;

export const CASE_KINDS = [
  'negotiation',
  'fee_waiver',
  'billing_claim',
  'product_cancellation',
] as const;
export const CaseKindSchema = z.enum(CASE_KINDS);
export type CaseKind = z.infer<typeof CaseKindSchema>;

export const CASE_CHANNELS = [
  'whatsapp',
  'web_chat',
  'formal_email',
  'phone_human',
] as const;
export const CaseChannelSchema = z.enum(CASE_CHANNELS);
export type CaseChannel = z.infer<typeof CaseChannelSchema>;

export const CASE_STATUSES = [
  'planned',
  'in_progress',
  'awaiting_human',
  'offer_received',
  'accepted_by_user',
  'verifying_bill',
  'verified',
  'disputed',
  'closed',
] as const;
export const CaseStatusSchema = z.enum(CASE_STATUSES);
export type CaseStatus = z.infer<typeof CaseStatusSchema>;

export const OPEN_CASE_STATUSES: ReadonlySet<CaseStatus> = new Set<CaseStatus>([
  'planned',
  'in_progress',
  'awaiting_human',
  'offer_received',
  'accepted_by_user',
  'verifying_bill',
  'disputed',
]);

export const VERIFICATION_STATUSES = [
  'pending',
  'verified',
  'discrepancy_opened',
] as const;
export const VerificationStatusSchema = z.enum(VERIFICATION_STATUSES);
export type VerificationStatus = z.infer<typeof VerificationStatusSchema>;

export const WeekdaySchema = z.enum(WEEKDAYS);

const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_REGEX.exec(value);
  if (match === null) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() + 1 === month &&
    probe.getUTCDate() === day
  );
}

export const IsoDateSchema = z
  .string()
  .regex(ISO_DATE_REGEX, 'Expected calendar date in YYYY-MM-DD format')
  .refine(isValidIsoDate, 'Invalid calendar date');

export const ChannelHistoryEntrySchema = z.strictObject({
  channel: CaseChannelSchema,
  switchedAt: z.string().min(1),
  reason: z.string().min(1).max(256).optional(),
});
export type ChannelHistoryEntry = z.infer<typeof ChannelHistoryEntrySchema>;

// ============================================================================
// Read Record Schemas (Untrusted Text Wrapped!)
// ============================================================================

export const ServiceProfileSchema = z.strictObject({
  id: z.string().min(1),
  providerSlug: z.string().min(1),
  country: z.string().min(2).max(8),
  category: ServiceCategorySchema,
  planLabel: z.string().min(1),
  currency: z.string().min(3).max(8),
  baselineMonthlyMinor: z.number().int().min(0),
  currentMonthlyMinor: z.number().int().min(0),
  activeDiscountPct: z.number().min(0).max(100),
  discountExpiresOn: IsoDateSchema.nullable(),
  billingDayOfMonth: z.number().int().min(1).max(31).nullable(),
  notes: UntrustedTextSchema,
  updatedAt: z.string().min(1),
});
export type ServiceProfile = z.infer<typeof ServiceProfileSchema>;

export const OpportunitySchema = z.strictObject({
  id: z.string().min(1),
  dedupKey: z.string().min(1),
  providerSlug: z.string().min(1),
  title: UntrustedTextSchema,
  details: UntrustedTextSchema,
  benefitType: BenefitTypeSchema,
  sourceTier: SourceTierSchema,
  validFrom: IsoDateSchema.nullable(),
  validUntil: IsoDateSchema.nullable(),
  applicableDays: z.array(WeekdaySchema),
  capMinor: z.number().int().min(0).nullable(),
  status: OpportunityStatusSchema,
  updatedAt: z.string().min(1),
});
export type Opportunity = z.infer<typeof OpportunitySchema>;

export const SavingsCaseSchema = z.strictObject({
  id: z.string().min(1),
  profileId: z.string().min(1).nullable(),
  kind: CaseKindSchema,
  providerSlug: z.string().min(1),
  channel: CaseChannelSchema,
  channelHistory: z.array(ChannelHistoryEntrySchema),
  status: CaseStatusSchema,
  ticketRef: z.string().min(1).nullable(),
  targetMinPct: z.number().min(0).max(100).nullable(),
  achievedPct: z.number().min(0).max(100).nullable(),
  achievedMonthlyMinor: z.number().int().min(0).nullable(),
  estimatedMonthlySavingsMinor: z.number().int().min(0),
  validUntil: IsoDateSchema.nullable(),
  terms: UntrustedTextSchema,
  updatedAt: z.string().min(1),
});
export type SavingsCase = z.infer<typeof SavingsCaseSchema>;

export const BillVerificationSchema = z.strictObject({
  id: z.string().min(1),
  caseId: z.string().min(1),
  expectedCheckDate: IsoDateSchema,
  expectedAmountMinor: z.number().int().min(0),
  comparisonAmountMinor: z.number().int().min(0).nullable(),
  comparisonEvidence: UntrustedTextSchema.nullable(),
  observedAmountMinor: z.number().int().min(0).nullable(),
  status: VerificationStatusSchema,
  followupCaseId: z.string().min(1).nullable(),
  checkedAt: z.string().min(1).nullable(),
});
export type BillVerification = z.infer<typeof BillVerificationSchema>;

export const SavingsEventSchema = z.strictObject({
  id: z.string().min(1),
  caseId: z.string().min(1),
  providerSlug: z.string().min(1),
  currency: z.string().min(3).max(8),
  monthlySavingsMinor: z.number().int().min(0),
  recordedAt: z.string().min(1),
});
export type SavingsEvent = z.infer<typeof SavingsEventSchema>;

export const CurrencySavingsBreakdownSchema = z.strictObject({
  currency: z.string().min(3).max(8),
  verifiedMonthlySavingsMinor: z.number().int().min(0),
  verifiedAnnualizedSavingsMinor: z.number().int().min(0),
  estimatedOpenMonthlySavingsMinor: z.number().int().min(0),
  eventCount: z.number().int().min(0),
});
export type CurrencySavingsBreakdown = z.infer<typeof CurrencySavingsBreakdownSchema>;

export const SavingsSummarySchema = z.strictObject({
  verifiedMonthlySavingsMinor: z.number().int().min(0).nullable(),
  verifiedAnnualizedSavingsMinor: z.number().int().min(0).nullable(),
  estimatedOpenMonthlySavingsMinor: z.number().int().min(0).nullable(),
  profileCount: z.number().int().min(0),
  activeOpportunityCount: z.number().int().min(0),
  openCaseCount: z.number().int().min(0),
  verifiedCaseCount: z.number().int().min(0),
  pendingVerificationCount: z.number().int().min(0),
  discrepancyCount: z.number().int().min(0),
  byCurrency: z.array(CurrencySavingsBreakdownSchema),
  legacyByCurrency: z.array(z.strictObject({
    currency: z.string().min(3).max(8),
    monthlySavingsMinor: z.number().int().min(0),
    eventCount: z.number().int().min(0),
  })),
});
export type SavingsSummary = z.infer<typeof SavingsSummarySchema>;

const EvidenceCurrencySchema = z.string().trim().min(3).max(8).toUpperCase();
const EvidenceAmountSchema = z.int().nonnegative();
const SavingsReportAmountSchema = z.union([EvidenceAmountSchema, z.string().regex(/^[1-9]\d*$/)]);
export type SavingsReportAmount = z.infer<typeof SavingsReportAmountSchema>;
const InvoiceRefSchema = z.string().trim().min(1).max(256);
const savingsEvidenceFields = {
  caseId: z.string().min(1).max(128),
  currency: EvidenceCurrencySchema,
  periodStart: IsoDateSchema,
  periodEnd: IsoDateSchema,
  cadence: z.enum(['monthly', 'annual', 'one_time']),
  observedInvoiceRef: InvoiceRefSchema,
  comparisonInvoiceRef: InvoiceRefSchema,
  observedAmountMinor: EvidenceAmountSchema,
  comparisonAmountMinor: EvidenceAmountSchema,
  complete: z.boolean(),
};

export const SavingsEvidenceRecordInputSchema = z.strictObject({
  ...savingsEvidenceFields,
  notes: z.string().max(4000).optional(),
}).refine((input) => input.periodStart <= input.periodEnd, {
  path: ['periodEnd'],
  error: 'Billing period must end on or after its start',
});
export type SavingsEvidenceRecordInput = z.infer<typeof SavingsEvidenceRecordInputSchema>;

export const SavingsEvidenceRecordOutputSchema = z.strictObject({
  evidence: z.strictObject({
    ...savingsEvidenceFields,
    id: z.string().min(1),
    profileId: z.string().min(1),
    providerSlug: z.string().min(1),
    validUntil: IsoDateSchema.nullable(),
    notes: UntrustedTextSchema,
    recordedAt: z.string().min(1),
  }),
  created: z.boolean(),
  conflict: z.boolean(),
});
export type SavingsEvidenceRecord = z.infer<typeof SavingsEvidenceRecordOutputSchema>;

export const SavingsReportInputSchema = z.strictObject({
  providerSlug: z.string().min(1).max(128).optional(),
  asOfDate: IsoDateSchema.optional(),
});
export type SavingsReportInput = z.infer<typeof SavingsReportInputSchema>;

const evidenceCountFields = {
  evidenceCount: z.int().nonnegative(),
  conflictCount: z.int().nonnegative(),
  incompleteCount: z.int().nonnegative(),
};

const CurrencySavingsReportSchema = z.strictObject({
  currency: EvidenceCurrencySchema,
  ...evidenceCountFields,
  realizedSavingsMinor: SavingsReportAmountSchema,
  projectedMonthlySavingsMinor: SavingsReportAmountSchema,
  projectedAnnualizedSavingsMinor: SavingsReportAmountSchema,
});
type CurrencySavingsTotals = Pick<z.infer<typeof CurrencySavingsReportSchema>, 'currency' | keyof typeof evidenceCountFields> & {
  realizedSavingsMinor: bigint;
  projectedMonthlySavingsMinor: bigint;
  projectedAnnualizedSavingsMinor: bigint;
};

export const SavingsReportSchema = z.strictObject({
  version: z.literal(2),
  providerSlug: z.string().min(1).nullable(),
  asOfDate: IsoDateSchema,
  ...evidenceCountFields,
  byCurrency: z.array(CurrencySavingsReportSchema),
});
export type SavingsReport = z.infer<typeof SavingsReportSchema>;

// ============================================================================
// Write Input Contracts
// ============================================================================

export interface UpsertProfileInput {
  readonly id?: string;
  readonly providerSlug: string;
  readonly country: string;
  readonly category: ServiceCategory;
  readonly planLabel: string;
  readonly currency: string;
  readonly baselineMonthlyMinor: number;
  readonly currentMonthlyMinor: number;
  readonly activeDiscountPct?: number;
  readonly discountExpiresOn?: string | null;
  readonly billingDayOfMonth?: number | null;
  readonly notes?: string;
}

export interface ListProfilesFilter {
  readonly providerSlug?: string;
  readonly country?: string;
  readonly category?: ServiceCategory;
  readonly limit?: number;
}

export interface UpsertOpportunityInput {
  readonly dedupKey: string;
  readonly providerSlug: string;
  readonly title: string;
  readonly details: string;
  readonly benefitType: BenefitType;
  readonly sourceTier: SourceTier;
  readonly validFrom?: string | null;
  readonly validUntil?: string | null;
  readonly applicableDays?: readonly Weekday[];
  readonly capMinor?: number | null;
  readonly status?: OpportunityStatus;
}

export interface ListOpportunitiesFilter {
  readonly providerSlug?: string;
  readonly benefitType?: BenefitType;
  readonly sourceTier?: SourceTier;
  readonly status?: OpportunityStatus;
  readonly activeOnly?: boolean;
  readonly asOfDate?: string;
  readonly limit?: number;
}

export interface UpsertCaseInput {
  readonly id?: string;
  readonly profileId?: string | null;
  readonly kind: CaseKind;
  readonly providerSlug: string;
  readonly channel: CaseChannel;
  readonly channelSwitchReason?: string;
  readonly status?: CaseStatus;
  readonly ticketRef?: string | null;
  readonly targetMinPct?: number | null;
  readonly achievedPct?: number | null;
  readonly achievedMonthlyMinor?: number | null;
  readonly estimatedMonthlySavingsMinor?: number;
  readonly comparisonAmountMinor?: number;
  readonly comparisonEvidence?: string;
  readonly validUntil?: string | null;
  readonly terms?: string;
  readonly expectedCheckDate?: string;
}

export interface ListCasesFilter {
  readonly profileId?: string;
  readonly providerSlug?: string;
  readonly kind?: CaseKind;
  readonly channel?: CaseChannel;
  readonly status?: CaseStatus;
  readonly openOnly?: boolean;
  readonly limit?: number;
}

export interface ListVerificationsFilter {
  readonly caseId?: string;
  readonly status?: VerificationStatus;
  readonly dueOnOrBefore?: string;
  readonly limit?: number;
}

export const SettledClaimSchema = z.strictObject({
  claimId: z.string().min(1).max(128),
  note: z.string().trim().min(1).max(4000),
});

export interface RecordBillVerificationInput {
  readonly verificationId?: string;
  readonly caseId?: string;
  readonly observedAmountMinor: number;
  readonly currency?: string;
  readonly notes?: string;
  readonly settledClaim?: z.input<typeof SettledClaimSchema>;
}

export interface RecordBillVerificationResult {
  readonly verification: BillVerification;
  readonly parentCase: SavingsCase;
  readonly followupCase: SavingsCase | null;
  readonly savingsEvent: SavingsEvent | null;
}

// ============================================================================
// Pure Date & Normalization Helpers
// ============================================================================

export function normalizeProviderSlug(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (normalized.length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'providerSlug must contain alphanumeric characters');
  }
  return normalized;
}

export function formatUtcIsoDate(epochMs: number): string {
  const d = new Date(epochMs);
  const year = String(d.getUTCFullYear()).padStart(4, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatLocalIsoDate(epochMs: number, tz: string): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(new Date(epochMs));
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year}-${month}-${day}`;
}

export function diffIsoDatesDays(fromIsoDate: string, toIsoDate: string): number {
  const fromMatch = ISO_DATE_REGEX.exec(fromIsoDate);
  const toMatch = ISO_DATE_REGEX.exec(toIsoDate);
  if (fromMatch === null || toMatch === null) {
    throw new AgentSdkError('ERR_VALIDATION', 'Expected YYYY-MM-DD ISO dates');
  }
  const fromMs = Date.UTC(Number(fromMatch[1]), Number(fromMatch[2]) - 1, Number(fromMatch[3]));
  const toMs = Date.UTC(Number(toMatch[1]), Number(toMatch[2]) - 1, Number(toMatch[3]));
  return Math.round((toMs - fromMs) / 86_400_000);
}

export function addIsoDateDays(isoDate: string, deltaDays: number): string {
  const match = ISO_DATE_REGEX.exec(isoDate);
  if (match === null) {
    throw new AgentSdkError('ERR_VALIDATION', `Invalid ISO date '${isoDate}'`);
  }
  const next = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + deltaDays),
  );
  return formatUtcIsoDate(next.getTime());
}

function daysInMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

/**
 * Computes the next billing cycle date strictly after `fromIsoDate`.
 * If `billingDayOfMonth` is null, schedules 30 calendar days after `fromIsoDate`.
 */
export function computeNextBillingCheckDate(
  fromIsoDate: string,
  billingDayOfMonth: number | null,
): string {
  if (billingDayOfMonth === null) {
    return addIsoDateDays(fromIsoDate, 30);
  }
  const match = ISO_DATE_REGEX.exec(fromIsoDate);
  if (match === null) {
    throw new AgentSdkError('ERR_VALIDATION', `Invalid ISO date '${fromIsoDate}'`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const clampedThisMonth = Math.min(billingDayOfMonth, daysInMonth(year, month));
  if (clampedThisMonth > day) {
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(clampedThisMonth).padStart(2, '0')}`;
  }

  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  const clampedNextMonth = Math.min(billingDayOfMonth, daysInMonth(nextYear, nextMonth));
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-${String(clampedNextMonth).padStart(2, '0')}`;
}

// ============================================================================
// SQLite Schema Migrations (Idempotent)
// ============================================================================

const ACTIVE_OPPORTUNITY_STATUS_SQL = "status IN ('discovered', 'active')";
const OPPORTUNITY_DATE_SCOPE_SQL =
  '(valid_from IS NULL OR valid_from <= ?) AND (valid_until IS NULL OR valid_until >= ?)';

const SAVINGS_EVIDENCE_ATTESTATION_COLUMNS = `
  profile_id, currency, period_start, period_end, observed_invoice_ref,
  comparison_invoice_ref, observed_amount_minor, comparison_amount_minor, cadence, complete
`;

const BILLCUTTER_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS service_profiles (
  id TEXT PRIMARY KEY,
  provider_slug TEXT NOT NULL,
  country TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('bank','card','telco','isp','utility','insurance','subscription')),
  plan_label TEXT NOT NULL,
  currency TEXT NOT NULL,
  baseline_monthly_minor INTEGER NOT NULL CHECK (baseline_monthly_minor >= 0),
  current_monthly_minor INTEGER NOT NULL CHECK (current_monthly_minor >= 0),
  active_discount_pct REAL NOT NULL DEFAULT 0 CHECK (active_discount_pct >= 0 AND active_discount_pct <= 100),
  discount_expires_on TEXT,
  billing_day_of_month INTEGER CHECK (billing_day_of_month IS NULL OR (billing_day_of_month >= 1 AND billing_day_of_month <= 31)),
  notes_untrusted TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_service_profiles_provider
  ON service_profiles (provider_slug);

CREATE INDEX IF NOT EXISTS idx_service_profiles_expires
  ON service_profiles (discount_expires_on);

CREATE TABLE IF NOT EXISTS opportunities (
  id TEXT PRIMARY KEY,
  dedup_key TEXT NOT NULL UNIQUE,
  provider_slug TEXT NOT NULL,
  title_untrusted TEXT NOT NULL,
  details_untrusted TEXT NOT NULL,
  benefit_type TEXT NOT NULL CHECK (benefit_type IN ('rebate','discount_pct','fee_waiver','competitor_quote')),
  source_tier TEXT NOT NULL CHECK (source_tier IN ('public_web','builtin_connector','browser_supervised','mail_readonly','manual')),
  valid_from TEXT,
  valid_until TEXT,
  applicable_days_json TEXT NOT NULL DEFAULT '[]',
  cap_minor INTEGER CHECK (cap_minor IS NULL OR cap_minor >= 0),
  status TEXT NOT NULL DEFAULT 'discovered' CHECK (status IN ('discovered','active','expired','dismissed')),
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_opportunities_provider_status
  ON opportunities (provider_slug, status);

CREATE TABLE IF NOT EXISTS cases (
  id TEXT PRIMARY KEY,
  profile_id TEXT REFERENCES service_profiles(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('negotiation','fee_waiver','billing_claim','product_cancellation')),
  provider_slug TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','web_chat','formal_email','phone_human')),
  channel_history_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_progress','awaiting_human','offer_received','accepted_by_user','verifying_bill','verified','disputed','closed')),
  ticket_ref TEXT,
  target_min_pct REAL CHECK (target_min_pct IS NULL OR (target_min_pct >= 0 AND target_min_pct <= 100)),
  achieved_pct REAL CHECK (achieved_pct IS NULL OR (achieved_pct >= 0 AND achieved_pct <= 100)),
  achieved_monthly_minor INTEGER CHECK (achieved_monthly_minor IS NULL OR achieved_monthly_minor >= 0),
  estimated_monthly_savings_minor INTEGER NOT NULL DEFAULT 0 CHECK (estimated_monthly_savings_minor >= 0),
  valid_until TEXT,
  terms_untrusted TEXT NOT NULL DEFAULT '',
  attribution_locked INTEGER NOT NULL DEFAULT 0 CHECK (attribution_locked IN (0, 1)),
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_cases_provider_status
  ON cases (provider_slug, status);

CREATE INDEX IF NOT EXISTS idx_cases_profile_id
  ON cases (profile_id);

CREATE TABLE IF NOT EXISTS bill_verifications (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  expected_check_date TEXT NOT NULL,
  expected_amount_minor INTEGER NOT NULL CHECK (expected_amount_minor >= 0),
  comparison_amount_minor INTEGER CHECK (comparison_amount_minor >= 0),
  comparison_evidence_untrusted TEXT,
  observed_amount_minor INTEGER CHECK (observed_amount_minor IS NULL OR observed_amount_minor >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','discrepancy_opened')),
  followup_case_id TEXT REFERENCES cases(id) ON DELETE SET NULL,
  checked_at TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS idx_bill_verifications_status_date
  ON bill_verifications (status, expected_check_date);

CREATE INDEX IF NOT EXISTS idx_bill_verifications_case
  ON bill_verifications (case_id);

CREATE TABLE IF NOT EXISTS bill_claim_settlements (
  verification_id TEXT NOT NULL REFERENCES bill_verifications(id) ON DELETE CASCADE,
  claim_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  note_untrusted TEXT NOT NULL,
  PRIMARY KEY (verification_id, claim_id)
) STRICT;

CREATE TABLE IF NOT EXISTS savings_events (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  provider_slug TEXT NOT NULL,
  currency TEXT NOT NULL,
  monthly_savings_minor INTEGER NOT NULL CHECK (monthly_savings_minor >= 0),
  recorded_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_savings_events_case
  ON savings_events (case_id);

CREATE TABLE IF NOT EXISTS savings_evidence (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id),
  profile_id TEXT NOT NULL REFERENCES service_profiles(id),
  provider_slug TEXT NOT NULL,
  currency TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL CHECK (period_end >= period_start),
  cadence TEXT NOT NULL CHECK (cadence IN ('monthly','annual','one_time')),
  observed_invoice_ref TEXT NOT NULL,
  comparison_invoice_ref TEXT NOT NULL,
  observed_amount_minor INTEGER NOT NULL CHECK (observed_amount_minor >= 0),
  comparison_amount_minor INTEGER NOT NULL CHECK (comparison_amount_minor >= 0),
  complete INTEGER NOT NULL CHECK (complete IN (0,1)),
  valid_until TEXT,
  notes_untrusted TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  UNIQUE (${SAVINGS_EVIDENCE_ATTESTATION_COLUMNS})
) STRICT;

CREATE INDEX IF NOT EXISTS idx_savings_evidence_period_end ON savings_evidence (period_end);
`;

export function migrateBillcutterSchema(db: DatabaseSync): void {
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = FULL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(BILLCUTTER_SCHEMA_SQL);
    const hasColumn = db.prepare("SELECT 1 FROM pragma_table_info('bill_verifications') WHERE name = ?");
    if (hasColumn.get('comparison_amount_minor') === undefined) {
      db.exec('ALTER TABLE bill_verifications ADD COLUMN comparison_amount_minor INTEGER CHECK (comparison_amount_minor >= 0)');
    }
    if (hasColumn.get('comparison_evidence_untrusted') === undefined) {
      db.exec('ALTER TABLE bill_verifications ADD COLUMN comparison_evidence_untrusted TEXT');
    }
    if (db.prepare("SELECT 1 FROM pragma_table_info('cases') WHERE name = 'attribution_locked'").get() === undefined) {
      db.exec('ALTER TABLE cases ADD COLUMN attribution_locked INTEGER NOT NULL DEFAULT 0 CHECK (attribution_locked IN (0, 1))');
      const placeholders = [...ATTRIBUTION_LOCKED_STATUSES].map(() => '?').join(', ');
      db.prepare(`UPDATE cases SET attribution_locked = 1 WHERE status IN (${placeholders})`)
        .run(...ATTRIBUTION_LOCKED_STATUSES);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// ============================================================================
// Row Mappers
// ============================================================================

function asString(value: unknown, col: string): string {
  if (typeof value !== 'string') {
    throw new AgentSdkError('ERR_INTERNAL', `Expected TEXT column '${col}', got ${typeof value}`);
  }
  return value;
}

function asNullableString(value: unknown, col: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return asString(value, col);
}

function asNumber(value: unknown, col: string): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  throw new AgentSdkError('ERR_INTERNAL', `Expected numeric column '${col}', got ${typeof value}`);
}

function asNullableNumber(value: unknown, col: string): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return asNumber(value, col);
}

function mapProfileRow(raw: Record<string, unknown>): ServiceProfile {
  const notes: UntrustedText = wrapUntrustedText(asString(raw.notes_untrusted, 'notes_untrusted'));
  return {
    id: asString(raw.id, 'id'),
    providerSlug: asString(raw.provider_slug, 'provider_slug'),
    country: asString(raw.country, 'country'),
    category: asString(raw.category, 'category') as ServiceCategory,
    planLabel: asString(raw.plan_label, 'plan_label'),
    currency: asString(raw.currency, 'currency'),
    baselineMonthlyMinor: asNumber(raw.baseline_monthly_minor, 'baseline_monthly_minor'),
    currentMonthlyMinor: asNumber(raw.current_monthly_minor, 'current_monthly_minor'),
    activeDiscountPct: asNumber(raw.active_discount_pct, 'active_discount_pct'),
    discountExpiresOn: asNullableString(raw.discount_expires_on, 'discount_expires_on'),
    billingDayOfMonth: asNullableNumber(raw.billing_day_of_month, 'billing_day_of_month'),
    notes,
    updatedAt: asString(raw.updated_at, 'updated_at'),
  };
}

function mapOpportunityRow(raw: Record<string, unknown>): Opportunity {
  const rawDays: unknown = JSON.parse(asString(raw.applicable_days_json, 'applicable_days_json'));
  const parsedDays = z.array(WeekdaySchema).parse(rawDays);
  return {
    id: asString(raw.id, 'id'),
    dedupKey: asString(raw.dedup_key, 'dedup_key'),
    providerSlug: asString(raw.provider_slug, 'provider_slug'),
    title: wrapUntrustedText(asString(raw.title_untrusted, 'title_untrusted')),
    details: wrapUntrustedText(asString(raw.details_untrusted, 'details_untrusted')),
    benefitType: asString(raw.benefit_type, 'benefit_type') as BenefitType,
    sourceTier: asString(raw.source_tier, 'source_tier') as SourceTier,
    validFrom: asNullableString(raw.valid_from, 'valid_from'),
    validUntil: asNullableString(raw.valid_until, 'valid_until'),
    applicableDays: parsedDays,
    capMinor: asNullableNumber(raw.cap_minor, 'cap_minor'),
    status: asString(raw.status, 'status') as OpportunityStatus,
    updatedAt: asString(raw.updated_at, 'updated_at'),
  };
}

function mapCaseRow(raw: Record<string, unknown>): SavingsCase {
  const rawHistory: unknown = JSON.parse(asString(raw.channel_history_json, 'channel_history_json'));
  const parsedHistory = z.array(ChannelHistoryEntrySchema).parse(rawHistory);
  return {
    id: asString(raw.id, 'id'),
    profileId: asNullableString(raw.profile_id, 'profile_id'),
    kind: asString(raw.kind, 'kind') as CaseKind,
    providerSlug: asString(raw.provider_slug, 'provider_slug'),
    channel: asString(raw.channel, 'channel') as CaseChannel,
    channelHistory: parsedHistory,
    status: asString(raw.status, 'status') as CaseStatus,
    ticketRef: asNullableString(raw.ticket_ref, 'ticket_ref'),
    targetMinPct: asNullableNumber(raw.target_min_pct, 'target_min_pct'),
    achievedPct: asNullableNumber(raw.achieved_pct, 'achieved_pct'),
    achievedMonthlyMinor: asNullableNumber(raw.achieved_monthly_minor, 'achieved_monthly_minor'),
    estimatedMonthlySavingsMinor: asNumber(
      raw.estimated_monthly_savings_minor,
      'estimated_monthly_savings_minor',
    ),
    validUntil: asNullableString(raw.valid_until, 'valid_until'),
    terms: wrapUntrustedText(asString(raw.terms_untrusted, 'terms_untrusted')),
    updatedAt: asString(raw.updated_at, 'updated_at'),
  };
}

function mapVerificationRow(raw: Record<string, unknown>): BillVerification {
  const comparisonEvidence = asNullableString(raw.comparison_evidence_untrusted, 'comparison_evidence_untrusted');
  return {
    id: asString(raw.id, 'id'),
    caseId: asString(raw.case_id, 'case_id'),
    expectedCheckDate: asString(raw.expected_check_date, 'expected_check_date'),
    expectedAmountMinor: asNumber(raw.expected_amount_minor, 'expected_amount_minor'),
    comparisonAmountMinor: asNullableNumber(raw.comparison_amount_minor, 'comparison_amount_minor'),
    comparisonEvidence: comparisonEvidence === null ? null : wrapUntrustedText(comparisonEvidence),
    observedAmountMinor: asNullableNumber(raw.observed_amount_minor, 'observed_amount_minor'),
    status: asString(raw.status, 'status') as VerificationStatus,
    followupCaseId: asNullableString(raw.followup_case_id, 'followup_case_id'),
    checkedAt: asNullableString(raw.checked_at, 'checked_at'),
  };
}

function mapSavingsEventRow(raw: Record<string, unknown>): SavingsEvent {
  return {
    id: asString(raw.id, 'id'),
    caseId: asString(raw.case_id, 'case_id'),
    providerSlug: asString(raw.provider_slug, 'provider_slug'),
    currency: asString(raw.currency, 'currency'),
    monthlySavingsMinor: asNumber(raw.monthly_savings_minor, 'monthly_savings_minor'),
    recordedAt: asString(raw.recorded_at, 'recorded_at'),
  };
}

function mapSavingsEvidence(raw: Record<string, unknown>): SavingsEvidenceRecord['evidence'] {
  return SavingsEvidenceRecordOutputSchema.shape.evidence.parse({
    id: raw.id,
    caseId: raw.case_id,
    profileId: raw.profile_id,
    providerSlug: raw.provider_slug,
    currency: raw.currency,
    periodStart: raw.period_start,
    periodEnd: raw.period_end,
    cadence: raw.cadence,
    observedInvoiceRef: raw.observed_invoice_ref,
    comparisonInvoiceRef: raw.comparison_invoice_ref,
    observedAmountMinor: raw.observed_amount_minor,
    comparisonAmountMinor: raw.comparison_amount_minor,
    complete: raw.complete === 1,
    validUntil: raw.valid_until,
    notes: wrapUntrustedText(asString(raw.notes_untrusted, 'notes_untrusted')),
    recordedAt: raw.recorded_at,
  });
}

type ReportEvidence = SavingsEvidenceRecord['evidence'] & { readonly conflict: boolean };

const EVIDENCE_CASE_STATUSES = new Set<CaseStatus>([
  'accepted_by_user', 'verifying_bill', 'verified', 'closed',
]);

function observedSavings(evidence: ReportEvidence): number {
  return evidence.comparisonAmountMinor - evidence.observedAmountMinor;
}

const MAX_SAFE_REPORT_AMOUNT = BigInt(Number.MAX_SAFE_INTEGER);

function serializeReportAmount(amount: bigint): SavingsReportAmount {
  return amount <= MAX_SAFE_REPORT_AMOUNT ? Number(amount) : amount.toString();
}

function canProjectSavings(
  latest: ReportEvidence,
  earlier: readonly ReportEvidence[],
  asOfDate: string,
): boolean {
  if (
    latest.conflict || !latest.complete || latest.validUntil === null ||
    latest.validUntil < asOfDate || observedSavings(latest) < 0 ||
    earlier[0]?.periodEnd === latest.periodEnd
  ) {
    return false;
  }
  return latest.cadence === 'annual' || earlier.some((prior) =>
    prior.cadence === 'monthly' && prior.complete && !prior.conflict &&
    prior.currency === latest.currency && prior.providerSlug === latest.providerSlug &&
    observedSavings(prior) === observedSavings(latest) &&
    diffIsoDatesDays(prior.periodEnd, latest.periodStart) === 1,
  );
}

// ============================================================================
// Billcutter Domain Store Interface & Implementation
// ============================================================================

export interface BillcutterStoreOptions {
  readonly nowMs?: () => number;
  readonly timezone?: string;
}

export interface BillcutterStore {
  readonly agentStore: AgentStore;
  readonly db: DatabaseSync;
  close(): void;

  // Service profiles
  upsertProfile(input: UpsertProfileInput, source?: 'mcp'): {
    readonly profile: ServiceProfile;
    readonly created: boolean;
  };
  getProfileById(id: string): ServiceProfile | null;
  listProfiles(filter?: ListProfilesFilter): ServiceProfile[];

  // Opportunities
  upsertOpportunity(input: UpsertOpportunityInput): {
    readonly opportunity: Opportunity;
    readonly created: boolean;
  };
  getOpportunityById(id: string): Opportunity | null;
  listOpportunities(filter?: ListOpportunitiesFilter): Opportunity[];

  // Cases
  upsertCase(input: UpsertCaseInput, source?: 'mcp'): {
    readonly savingsCase: SavingsCase;
    readonly created: boolean;
    readonly verification: BillVerification | null;
  };
  getCaseById(id: string): SavingsCase | null;
  listCases(filter?: ListCasesFilter): SavingsCase[];

  // Bill verifications
  getVerificationById(id: string): BillVerification | null;
  listVerifications(filter?: ListVerificationsFilter): BillVerification[];
  recordBillVerification(input: RecordBillVerificationInput, source?: 'mcp'): RecordBillVerificationResult;

  // Savings events & summaries
  listSavingsEvents(limit?: number): SavingsEvent[];
  getSavingsSummary(): SavingsSummary;
  recordSavingsEvidence(input: SavingsEvidenceRecordInput): SavingsEvidenceRecord;
  getSavingsReport(input?: SavingsReportInput): SavingsReport;
}

function makeOpaqueId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

// Use the immutable ID for same-day imports so writing a result cannot reorder them.
const LATEST_VERIFICATION_ORDER = 'expected_check_date DESC, id DESC';
const SUCCESSFUL_VERIFICATION = "status = 'verified' AND observed_amount_minor <= expected_amount_minor";

// Resolve selectors inside the write transaction so the lookup and write share the same SQLite lock.
function selectorForSensitiveScan(
  selector: string | null | undefined,
  prefix: 'prof' | 'case' | 'ver',
  lookup: StatementSync,
): string | null | undefined {
  if (
    typeof selector === 'string' &&
    new RegExp(`^${prefix}_[0-9a-f]{16}$`).test(selector) &&
    lookup.get(selector) !== undefined
  ) {
    return undefined;
  }
  return selector;
}

const ATTRIBUTION_LOCKED_STATUSES = new Set<CaseStatus>(['accepted_by_user', 'verifying_bill', 'verified', 'closed']);
const CASE_PROFILE_PROVIDER_MISMATCH = 'Case and linked service profile must have the same provider';

export function createBillcutterStore(
  agentStore: AgentStore,
  options?: BillcutterStoreOptions,
): BillcutterStore {
  const db = agentStore.db;
  const nowMs = options?.nowMs ?? (() => Date.now());
  const timezone = options?.timezone ?? 'UTC';

  // PRAGMAs must execute outside an active SQLite transaction (SQLite forbids
  // changing journal_mode / synchronous / foreign_keys inside a transaction).
  migrateBillcutterSchema(db);

  const stmtGetProfileById = db.prepare(
    `SELECT * FROM service_profiles WHERE id = ?`,
  );
  const stmtFindProfileByNaturalKey = db.prepare(
    `SELECT * FROM service_profiles WHERE provider_slug = ? AND country = ? AND plan_label = ? LIMIT 1`,
  );
  const stmtInsertProfile = db.prepare(
    `INSERT INTO service_profiles
       (id, provider_slug, country, category, plan_label, currency, baseline_monthly_minor,
        current_monthly_minor, active_discount_pct, discount_expires_on, billing_day_of_month,
        notes_untrusted, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const stmtUpdateProfile = db.prepare(
    `UPDATE service_profiles
     SET provider_slug = ?, country = ?, category = ?, plan_label = ?, currency = ?,
         baseline_monthly_minor = ?, current_monthly_minor = ?, active_discount_pct = ?,
         discount_expires_on = ?, billing_day_of_month = ?, notes_untrusted = ?, updated_at = ?
     WHERE id = ?`,
  );

  const stmtGetOpportunityById = db.prepare(
    `SELECT * FROM opportunities WHERE id = ?`,
  );
  const stmtGetOpportunityByDedup = db.prepare(
    `SELECT * FROM opportunities WHERE dedup_key = ?`,
  );
  const stmtInsertOpportunity = db.prepare(
    `INSERT INTO opportunities
       (id, dedup_key, provider_slug, title_untrusted, details_untrusted, benefit_type,
        source_tier, valid_from, valid_until, applicable_days_json, cap_minor, status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const stmtUpdateOpportunityByDedup = db.prepare(
    `UPDATE opportunities
     SET provider_slug = ?, title_untrusted = ?, details_untrusted = ?, benefit_type = ?,
         source_tier = ?, valid_from = ?, valid_until = ?, applicable_days_json = ?,
         cap_minor = ?, status = ?, updated_at = ?
     WHERE dedup_key = ?`,
  );

  const stmtGetCaseById = db.prepare(`SELECT * FROM cases WHERE id = ?`);
  const stmtFindCaseByProfile = db.prepare(`SELECT 1 FROM cases WHERE profile_id = ? LIMIT 1`);
  const stmtInsertCase = db.prepare(
    `INSERT INTO cases
       (id, profile_id, kind, provider_slug, channel, channel_history_json, status, ticket_ref,
        target_min_pct, achieved_pct, achieved_monthly_minor, estimated_monthly_savings_minor,
        valid_until, terms_untrusted, attribution_locked, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const stmtUpdateCase = db.prepare(
    `UPDATE cases
     SET profile_id = ?, kind = ?, provider_slug = ?, channel = ?, channel_history_json = ?,
         status = ?, ticket_ref = ?, target_min_pct = ?, achieved_pct = ?,
         achieved_monthly_minor = ?, estimated_monthly_savings_minor = ?, valid_until = ?,
         terms_untrusted = ?, attribution_locked = ?, updated_at = ?
     WHERE id = ?`,
  );
  const stmtUpdateCaseStatus = db.prepare(
    `UPDATE cases SET status = ?, updated_at = ? WHERE id = ?`,
  );

  const stmtGetVerificationById = db.prepare(`SELECT * FROM bill_verifications WHERE id = ?`);
  const stmtGetPendingVerificationByCase = db.prepare(
    `SELECT * FROM bill_verifications WHERE case_id = ? AND status = 'pending' ORDER BY expected_check_date ASC LIMIT 1`,
  );
  const stmtGetLatestVerificationByCase = db.prepare(
    `SELECT *, (${SUCCESSFUL_VERIFICATION}) AS successful
     FROM bill_verifications WHERE case_id = ? ORDER BY ${LATEST_VERIFICATION_ORDER} LIMIT 1`,
  );
  const stmtFindVerificationByProfile = db.prepare(
    `SELECT 1
     FROM cases JOIN bill_verifications ON bill_verifications.case_id = cases.id
     WHERE cases.profile_id = ?
     LIMIT 1`,
  );
  const stmtInsertVerification = db.prepare(
    `INSERT INTO bill_verifications
       (id, case_id, expected_check_date, expected_amount_minor, comparison_amount_minor,
        comparison_evidence_untrusted, observed_amount_minor,
        status, followup_case_id, checked_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, 'pending', NULL, NULL)`,
  );
  const stmtUpdateVerificationResult = db.prepare(
    `UPDATE bill_verifications
     SET observed_amount_minor = ?, status = ?, followup_case_id = ?, checked_at = ?
     WHERE id = ?`,
  );
  const stmtGetClaimSettlement = db.prepare(
    `SELECT note_untrusted FROM bill_claim_settlements WHERE verification_id = ? AND claim_id = ?`,
  );
  const stmtInsertClaimSettlement = db.prepare(
    `INSERT INTO bill_claim_settlements (verification_id, claim_id, note_untrusted) VALUES (?, ?, ?)`,
  );
  const openCaseStatuses = [...OPEN_CASE_STATUSES];
  const stmtCloseBillingClaim = db.prepare(
    `UPDATE cases SET status = 'closed', terms_untrusted = ?, attribution_locked = 1, updated_at = ?
     WHERE id = ? AND kind = 'billing_claim' AND provider_slug = ? AND profile_id IS ?
       AND status IN (${openCaseStatuses.map(() => '?').join(', ')})`,
  );

  const stmtInsertSavingsEvent = db.prepare(
    `INSERT INTO savings_events (id, case_id, provider_slug, currency, monthly_savings_minor, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const stmtGetSavingsEventByCase = db.prepare(
    `SELECT * FROM savings_events WHERE case_id = ? ORDER BY recorded_at DESC LIMIT 1`,
  );
  const stmtListSavingsEvents = db.prepare(
    `SELECT * FROM savings_events ORDER BY recorded_at DESC, id DESC LIMIT ?`,
  );

  const stmtInsertEvidence = db.prepare(
    `INSERT INTO savings_evidence
       (${SAVINGS_EVIDENCE_ATTESTATION_COLUMNS}, id, case_id, provider_slug, valid_until,
        notes_untrusted, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (${SAVINGS_EVIDENCE_ATTESTATION_COLUMNS}) DO NOTHING`,
  );
  const competingEvidence = `
    other.id <> evidence.id
    AND other.profile_id = evidence.profile_id
    AND other.currency = evidence.currency
    AND (
      other.observed_invoice_ref = evidence.observed_invoice_ref
      OR (other.period_start <= evidence.period_end AND other.period_end >= evidence.period_start)
    )
  `;
  const stmtFindEvidence = db.prepare(
    `SELECT evidence.*,
            EXISTS (SELECT 1 FROM savings_evidence AS other WHERE ${competingEvidence}) AS conflict
     FROM savings_evidence AS evidence
     WHERE (${SAVINGS_EVIDENCE_ATTESTATION_COLUMNS}) = (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const stmtListReportEvidence = db.prepare(
    `SELECT evidence.*, EXISTS (
       SELECT 1 FROM savings_evidence AS other
       WHERE ${competingEvidence} AND other.period_end <= ?
     ) AS conflict
     FROM savings_evidence AS evidence
     WHERE evidence.period_end <= ?
     ORDER BY evidence.period_end DESC, evidence.period_start DESC, evidence.id`,
  );

  const getProfileById = (id: string): ServiceProfile | null => {
    const raw = stmtGetProfileById.get(id) as Record<string, unknown> | undefined;
    return raw !== undefined ? mapProfileRow(raw) : null;
  };

  const getOpportunityById = (id: string): Opportunity | null => {
    const raw = stmtGetOpportunityById.get(id) as Record<string, unknown> | undefined;
    return raw !== undefined ? mapOpportunityRow(raw) : null;
  };

  const getCaseById = (id: string): SavingsCase | null => {
    const raw = stmtGetCaseById.get(id) as Record<string, unknown> | undefined;
    return raw !== undefined ? mapCaseRow(raw) : null;
  };

  const getVerificationById = (id: string): BillVerification | null => {
    const raw = stmtGetVerificationById.get(id) as Record<string, unknown> | undefined;
    return raw !== undefined ? mapVerificationRow(raw) : null;
  };

  const getSavingsEventByCase = (caseId: string): SavingsEvent | null => {
    const raw = stmtGetSavingsEventByCase.get(caseId);
    return raw === undefined ? null : mapSavingsEventRow(raw);
  };

  const settleBillingClaim = (
    verification: BillVerification,
    parentCase: SavingsCase,
    { claimId, note }: z.output<typeof SettledClaimSchema>,
    nowIso: string,
  ): void => {
    const claim = claimId === verification.followupCaseId && claimId !== parentCase.id
      ? getCaseById(claimId)
      : null;
    // Bound IDs generated by the store can coincidentally pass the PAN checksum.
    const isPersistedOpaqueId = claim !== null && /^case_[0-9a-f]{16}$/.test(claimId);
    assertNoSensitiveData({ claimId: isPersistedOpaqueId ? undefined : claimId }, 'verification.settledClaim');
    if (
      claim?.kind !== 'billing_claim' ||
      claim.providerSlug !== parentCase.providerSlug || claim.profileId !== parentCase.profileId
    ) {
      throw new AgentSdkError('ERR_VALIDATION', 'Claim must be the linked billing claim for this provider and profile');
    }

    const settlement = stmtGetClaimSettlement.get(verification.id, claimId);
    if (settlement !== undefined) {
      if (claim.status !== 'closed' || settlement.note_untrusted !== note) {
        throw new AgentSdkError('ERR_VALIDATION', 'Settlement conflicts with a recorded claim resolution');
      }
      return;
    }

    const terms = [claim.terms.text, `Resolution: ${note}`].filter(Boolean).join('\n');
    const updated = stmtCloseBillingClaim.run(
      terms, nowIso, claimId, parentCase.providerSlug, parentCase.profileId, ...OPEN_CASE_STATUSES,
    );
    if (updated.changes !== 1) {
      throw new AgentSdkError('ERR_VALIDATION', 'Billing claim must be open to record a settlement');
    }
    stmtInsertClaimSettlement.run(verification.id, claimId, note);
  };

  const domainStore: BillcutterStore = {
    agentStore,
    db,
    close(): void {
      agentStore.close();
    },

    upsertProfile(input, source): { readonly profile: ServiceProfile; readonly created: boolean } {
      return agentStore.inTransaction(() => {
        assertNoSensitiveData({
          ...input,
          id: selectorForSensitiveScan(input.id, 'prof', stmtGetProfileById),
        }, source === 'mcp' ? 'billcutter_profile_upsert' : 'profile');

        const providerSlug = normalizeProviderSlug(input.providerSlug);
        const country = input.country.trim().toUpperCase();
        const planLabel = input.planLabel.trim();
        const currency = input.currency.trim().toUpperCase();
        const activeDiscountPct = input.activeDiscountPct ?? 0;
        const discountExpiresOn = input.discountExpiresOn ?? null;
        const billingDayOfMonth = input.billingDayOfMonth ?? null;
        const notes = input.notes ?? '';

        if (discountExpiresOn !== null && !isValidIsoDate(discountExpiresOn)) {
          throw new AgentSdkError(
            'ERR_VALIDATION',
            `Invalid discountExpiresOn date '${discountExpiresOn}'`,
          );
        }
        if (
          billingDayOfMonth !== null &&
          (!Number.isInteger(billingDayOfMonth) || billingDayOfMonth < 1 || billingDayOfMonth > 31)
        ) {
          throw new AgentSdkError(
            'ERR_VALIDATION',
            `Invalid billingDayOfMonth '${billingDayOfMonth}' (expected 1..31)`,
          );
        }

        const updatedAt = new Date(nowMs()).toISOString();

        let existing: ServiceProfile | null;
        if (input.id !== undefined) {
          existing = getProfileById(input.id);
        } else {
          const naturalRaw = stmtFindProfileByNaturalKey.get(
            providerSlug,
            country,
            planLabel,
          ) as Record<string, unknown> | undefined;
          existing = naturalRaw !== undefined ? mapProfileRow(naturalRaw) : null;
        }

        if (existing !== null) {
          const currencyChanged = currency !== existing.currency.trim().toUpperCase();
          const providerChanged = providerSlug !== existing.providerSlug;
          // Verification rows use the currency of their linked profile.
          if (currencyChanged && stmtFindVerificationByProfile.get(existing.id) !== undefined) {
            throw new AgentSdkError(
              'ERR_VALIDATION',
              'Cannot change the currency of a service profile with bill verifications',
            );
          }
          if (
            (currencyChanged || providerChanged) &&
            stmtFindCaseByProfile.get(existing.id) !== undefined
          ) {
            const field = providerChanged ? 'provider' : 'currency';
            throw new AgentSdkError(
              'ERR_VALIDATION',
              `Cannot change the ${field} of a service profile with linked cases`,
            );
          }
          stmtUpdateProfile.run(
            providerSlug,
            country,
            input.category,
            planLabel,
            currency,
            Math.trunc(input.baselineMonthlyMinor),
            Math.trunc(input.currentMonthlyMinor),
            activeDiscountPct,
            discountExpiresOn,
            billingDayOfMonth,
            notes,
            updatedAt,
            existing.id,
          );
          const updated = getProfileById(existing.id);
          if (updated === null) {
            throw new AgentSdkError('ERR_INTERNAL', 'Failed to reload updated service profile');
          }
          return { profile: updated, created: false };
        }

        const id = input.id?.trim() ?? makeOpaqueId('prof');
        stmtInsertProfile.run(
          id,
          providerSlug,
          country,
          input.category,
          planLabel,
          currency,
          Math.trunc(input.baselineMonthlyMinor),
          Math.trunc(input.currentMonthlyMinor),
          activeDiscountPct,
          discountExpiresOn,
          billingDayOfMonth,
          notes,
          updatedAt,
        );
        const inserted = getProfileById(id);
        if (inserted === null) {
          throw new AgentSdkError('ERR_INTERNAL', 'Failed to reload inserted service profile');
        }
        return { profile: inserted, created: true };
      });
    },

    getProfileById,

    listProfiles(filter): ServiceProfile[] {
      const clauses: string[] = [];
      const params: SQLInputValue[] = [];
      if (filter?.providerSlug !== undefined) {
        clauses.push('provider_slug = ?');
        params.push(normalizeProviderSlug(filter.providerSlug));
      }
      if (filter?.country !== undefined) {
        clauses.push('country = ?');
        params.push(filter.country.trim().toUpperCase());
      }
      if (filter?.category !== undefined) {
        clauses.push('category = ?');
        params.push(filter.category);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const limit = Math.max(1, Math.min(500, Math.trunc(filter?.limit ?? 100)));
      params.push(limit);

      const rows = db
        .prepare(`SELECT * FROM service_profiles ${where} ORDER BY provider_slug ASC, plan_label ASC LIMIT ?`)
        .all(...params) as Record<string, unknown>[];
      return rows.map(mapProfileRow);
    },

    upsertOpportunity(input): { readonly opportunity: Opportunity; readonly created: boolean } {
      assertNoSensitiveData(input, 'opportunity');

      const dedupKey = input.dedupKey.trim();
      if (dedupKey.length === 0) {
        throw new AgentSdkError('ERR_VALIDATION', 'Opportunity dedupKey must be non-empty');
      }
      const providerSlug = normalizeProviderSlug(input.providerSlug);
      const inputCap = typeof input.capMinor === 'number' ? Math.trunc(input.capMinor) : input.capMinor;

      return agentStore.inTransaction(() => {
        const existingRaw = stmtGetOpportunityByDedup.get(dedupKey);
        const existing = existingRaw === undefined ? null : mapOpportunityRow(existingRaw);
        const validFrom = input.validFrom === undefined ? existing?.validFrom ?? null : input.validFrom;
        const validUntil = input.validUntil === undefined ? existing?.validUntil ?? null : input.validUntil;

        // Allow unrelated edits to legacy inverted ranges until a date is supplied.
        if (existing === null || input.validFrom !== undefined || input.validUntil !== undefined) {
          if (validFrom !== null && !isValidIsoDate(validFrom)) {
            throw new AgentSdkError('ERR_VALIDATION', `Invalid validFrom date '${validFrom}'`);
          }
          if (validUntil !== null && !isValidIsoDate(validUntil)) {
            throw new AgentSdkError('ERR_VALIDATION', `Invalid validUntil date '${validUntil}'`);
          }
          if (validFrom !== null && validUntil !== null && validFrom > validUntil) {
            throw new AgentSdkError('ERR_VALIDATION', 'validFrom must be on or before validUntil');
          }
        }

        const applicableDays = input.applicableDays === undefined
          ? existing?.applicableDays ?? []
          : [...new Set(input.applicableDays)];
        const capMinor = inputCap === undefined ? existing?.capMinor ?? null : inputCap;
        const status = input.status ?? existing?.status ?? 'active';
        const updatedAt = new Date(nowMs()).toISOString();

        if (existing !== null) {
          stmtUpdateOpportunityByDedup.run(
            providerSlug,
            input.title,
            input.details,
            input.benefitType,
            input.sourceTier,
            validFrom,
            validUntil,
            JSON.stringify(applicableDays),
            capMinor,
            status,
            updatedAt,
            dedupKey,
          );
          const updated = getOpportunityById(existing.id);
          if (updated === null) {
            throw new AgentSdkError('ERR_INTERNAL', 'Failed to reload updated opportunity');
          }
          return { opportunity: updated, created: false };
        }

        const id = makeOpaqueId('opp');
        stmtInsertOpportunity.run(
          id,
          dedupKey,
          providerSlug,
          input.title,
          input.details,
          input.benefitType,
          input.sourceTier,
          validFrom,
          validUntil,
          JSON.stringify(applicableDays),
          capMinor,
          status,
          updatedAt,
        );
        const inserted = getOpportunityById(id);
        if (inserted === null) {
          throw new AgentSdkError('ERR_INTERNAL', 'Failed to reload inserted opportunity');
        }
        return { opportunity: inserted, created: true };
      });
    },

    getOpportunityById,

    listOpportunities(filter): Opportunity[] {
      const clauses: string[] = [];
      const params: SQLInputValue[] = [];
      if (filter?.providerSlug !== undefined) {
        clauses.push('provider_slug = ?');
        params.push(normalizeProviderSlug(filter.providerSlug));
      }
      if (filter?.benefitType !== undefined) {
        clauses.push('benefit_type = ?');
        params.push(filter.benefitType);
      }
      if (filter?.sourceTier !== undefined) {
        clauses.push('source_tier = ?');
        params.push(filter.sourceTier);
      }
      const activeOnly = filter?.status === undefined && filter?.activeOnly === true;
      if (filter?.status !== undefined) {
        clauses.push('status = ?');
        params.push(filter.status);
      } else if (activeOnly) {
        clauses.push(ACTIVE_OPPORTUNITY_STATUS_SQL);
      }
      const asOfDate = filter?.asOfDate ?? (activeOnly ? formatLocalIsoDate(nowMs(), timezone) : undefined);
      if (asOfDate !== undefined) {
        clauses.push(OPPORTUNITY_DATE_SCOPE_SQL);
        params.push(asOfDate, asOfDate);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const limit = Math.max(1, Math.min(500, Math.trunc(filter?.limit ?? 100)));
      params.push(limit);

      const rows = db
        .prepare(`SELECT * FROM opportunities ${where} ORDER BY updated_at DESC, id ASC LIMIT ?`)
        .all(...params) as Record<string, unknown>[];
      return rows.map(mapOpportunityRow);
    },

    upsertCase(input, source): {
      readonly savingsCase: SavingsCase;
      readonly created: boolean;
      readonly verification: BillVerification | null;
    } {
      return agentStore.inTransaction(() => {
        assertNoSensitiveData({
          ...input,
          id: selectorForSensitiveScan(input.id, 'case', stmtGetCaseById),
          profileId: selectorForSensitiveScan(input.profileId, 'prof', stmtGetProfileById),
        }, source === 'mcp' ? 'billcutter_case_upsert' : 'case');

        const comparisonAmount = input.comparisonAmountMinor;
        const comparisonEvidence = input.comparisonEvidence?.trim();
        if (
          (comparisonAmount === undefined) !== (comparisonEvidence === undefined) ||
          (comparisonAmount !== undefined && (!Number.isSafeInteger(comparisonAmount) || comparisonAmount < 0)) ||
          (comparisonEvidence !== undefined && (comparisonEvidence.length === 0 || comparisonEvidence.length > 4_000))
        ) {
          throw new AgentSdkError(
            'ERR_VALIDATION',
            'Provide a non-negative comparisonAmountMinor and nonempty sanitized comparisonEvidence together',
          );
        }

        const providerSlug = normalizeProviderSlug(input.providerSlug);
        const validUntil = input.validUntil ?? null;
        if (validUntil !== null && !isValidIsoDate(validUntil)) {
          throw new AgentSdkError('ERR_VALIDATION', `Invalid validUntil date '${validUntil}'`);
        }
        if (input.expectedCheckDate !== undefined && !isValidIsoDate(input.expectedCheckDate)) {
          throw new AgentSdkError(
            'ERR_VALIDATION',
            `Invalid expectedCheckDate '${input.expectedCheckDate}'`,
          );
        }

        const now = nowMs();
        const nowIso = new Date(now).toISOString();
        const todayLocal = formatLocalIsoDate(now, timezone);

        const existingRaw = input.id === undefined ? undefined : stmtGetCaseById.get(input.id);
        const existing = existingRaw === undefined ? null : mapCaseRow(existingRaw);
        const existingVerificationRaw = existing === null
          ? undefined
          : stmtGetLatestVerificationByCase.get(existing.id);
        const existingVerification = existingVerificationRaw === undefined
          ? null
          : mapVerificationRow(existingVerificationRaw);
        const previousProfileId = existing?.profileId ?? null;
        const profileId = input.profileId !== undefined ? input.profileId : previousProfileId;
        const linkedProfile = profileId !== null ? getProfileById(profileId) : null;
        if (profileId !== null && linkedProfile === null) {
          throw new AgentSdkError('ERR_NOT_FOUND', `Service profile '${profileId}' not found`);
        }
        const profileChanged = existing !== null && profileId !== existing.profileId;
        const providerChanged = existing !== null && providerSlug !== existing.providerSlug;
        // Keep the lock through later status changes, even for imported cases without a task.
        const attributionLocked = existing !== null && (
          ATTRIBUTION_LOCKED_STATUSES.has(existing.status) ||
          existingRaw?.attribution_locked === 1 ||
          existingVerification !== null
        );
        if (existing !== null && profileChanged && attributionLocked) {
          const previousProfile =
            existingVerification !== null && previousProfileId !== null ? getProfileById(previousProfileId) : null;
          if (
            existingVerification !== null &&
            previousProfile?.currency.trim().toUpperCase() !== linkedProfile?.currency.trim().toUpperCase()
          ) {
            throw new AgentSdkError(
              'ERR_VALIDATION',
              'A case with a bill verification can only move between profiles in the same currency',
            );
          }
          if (existingVerification !== null && existingVerification.comparisonAmountMinor !== null) {
            throw new AgentSdkError(
              'ERR_VALIDATION',
              'A case with a recorded bill comparison cannot move to a different service profile',
            );
          }
          throw new AgentSdkError(
            'ERR_VALIDATION',
            'A case cannot move to a different service profile after acceptance, closure, or bill verification',
          );
        }
        if (providerChanged && attributionLocked) {
          throw new AgentSdkError(
            'ERR_VALIDATION',
            'Cannot change the provider of a case after acceptance, closure, or bill verification',
          );
        }

        const previousOffer = profileChanged || providerChanged ? null : existing;
        const status: CaseStatus = input.status ?? previousOffer?.status ?? 'planned';
        const locksAttribution = ATTRIBUTION_LOCKED_STATUSES.has(status);
        const providerMismatch = linkedProfile !== null && providerSlug !== linkedProfile.providerSlug;
        if (
          providerMismatch &&
          (existing === null || profileChanged || providerChanged ||
            (locksAttribution && status !== 'closed' && status !== existing.status))
        ) {
          throw new AgentSdkError('ERR_VALIDATION', CASE_PROFILE_PROVIDER_MISMATCH);
        }
        if (
          previousProfileId !== null && providerChanged &&
          (input.profileId === undefined || linkedProfile === null)
        ) {
          throw new AgentSdkError('ERR_VALIDATION', 'Changing a linked case provider requires the matching service profile');
        }
        if (
          linkedProfile === null && previousProfileId !== null &&
          getProfileById(previousProfileId)?.providerSlug !== existing?.providerSlug
        ) {
          throw new AgentSdkError('ERR_VALIDATION', CASE_PROFILE_PROVIDER_MISMATCH);
        }
        if (
          status === 'verified' && existing?.status !== 'verified' && existingVerificationRaw?.successful !== 1
        ) {
          throw new AgentSdkError(
            'ERR_VALIDATION',
            'Marking a case verified requires a successful latest bill verification',
          );
        }
        const shouldEnsureVerification =
          status === 'accepted_by_user' || status === 'verifying_bill';
        if (comparisonAmount !== undefined) {
          if (existingVerification !== null) {
            if (
              comparisonAmount !== existingVerification.comparisonAmountMinor ||
              comparisonEvidence !== existingVerification.comparisonEvidence?.text
            ) {
              throw new AgentSdkError('ERR_VALIDATION', 'Cannot change an existing bill comparison');
            }
          } else if (!shouldEnsureVerification || linkedProfile === null || providerMismatch) {
            throw new AgentSdkError(
              'ERR_VALIDATION',
              'A bill comparison can only be recorded when creating a verification for a linked profile',
            );
          }
        }

        const ticketRef = input.ticketRef !== undefined ? input.ticketRef : (previousOffer?.ticketRef ?? null);
        const targetMinPct =
          input.targetMinPct !== undefined ? input.targetMinPct : (existing?.targetMinPct ?? null);
        const achievedPct =
          input.achievedPct !== undefined ? input.achievedPct : (previousOffer?.achievedPct ?? null);
        const achievedMonthlyMinor =
          input.achievedMonthlyMinor !== undefined
            ? input.achievedMonthlyMinor
            : (previousOffer?.achievedMonthlyMinor ?? null);
        const effectiveValidUntil =
          input.validUntil !== undefined ? input.validUntil : (previousOffer?.validUntil ?? null);
        const terms = input.terms ?? previousOffer?.terms.text ?? '';

        let promisedAmountMinor: number | null = null;
        if (achievedMonthlyMinor !== null) {
          promisedAmountMinor = Math.max(0, Math.trunc(achievedMonthlyMinor));
        } else if (input.kind === 'product_cancellation' || achievedPct === 100) {
          promisedAmountMinor = 0;
        } else if (linkedProfile !== null && achievedPct !== null) {
          promisedAmountMinor = Math.max(0, Math.round(linkedProfile.baselineMonthlyMinor * (1 - achievedPct / 100)));
        }

        const estimateBaseline =
          existingVerification?.comparisonAmountMinor ?? comparisonAmount ?? linkedProfile?.currentMonthlyMinor;
        let estimatedMonthlySavingsMinor = previousOffer?.estimatedMonthlySavingsMinor ?? 0;
        if (input.estimatedMonthlySavingsMinor !== undefined) {
          estimatedMonthlySavingsMinor = Math.max(0, Math.trunc(input.estimatedMonthlySavingsMinor));
        } else if (!providerMismatch && estimateBaseline !== undefined && promisedAmountMinor !== null) {
          estimatedMonthlySavingsMinor = Math.max(0, estimateBaseline - promisedAmountMinor);
        }

        let channelHistory: ChannelHistoryEntry[];
        if (existing === null) {
          channelHistory = [
            {
              channel: input.channel,
              switchedAt: nowIso,
              ...(input.channelSwitchReason !== undefined
                ? { reason: input.channelSwitchReason }
                : {}),
            },
          ];
        } else if (existing.channel !== input.channel) {
          channelHistory = [
            ...existing.channelHistory,
            {
              channel: input.channel,
              switchedAt: nowIso,
              ...(input.channelSwitchReason !== undefined
                ? { reason: input.channelSwitchReason }
                : {}),
            },
          ];
        } else {
          channelHistory = existing.channelHistory;
        }

        let caseId: string;
        let created: boolean;
        if (existing !== null) {
          caseId = existing.id;
          created = false;
          stmtUpdateCase.run(
            profileId,
            input.kind,
            providerSlug,
            input.channel,
            JSON.stringify(channelHistory),
            status,
            ticketRef,
            targetMinPct,
            achievedPct,
            achievedMonthlyMinor !== null ? Math.trunc(achievedMonthlyMinor) : null,
            estimatedMonthlySavingsMinor,
            effectiveValidUntil,
            terms,
            Number(attributionLocked || locksAttribution),
            nowIso,
            caseId,
          );
        } else {
          caseId = input.id?.trim() ?? makeOpaqueId('case');
          created = true;
          stmtInsertCase.run(
            caseId,
            profileId,
            input.kind,
            providerSlug,
            input.channel,
            JSON.stringify(channelHistory),
            status,
            ticketRef,
            targetMinPct,
            achievedPct,
            achievedMonthlyMinor !== null ? Math.trunc(achievedMonthlyMinor) : null,
            estimatedMonthlySavingsMinor,
            effectiveValidUntil,
            terms,
            Number(locksAttribution),
            nowIso,
          );
        }

        // Metadata edits to misattributed legacy cases cannot schedule a new bill task.
        let verification: BillVerification | null = null;
        if (shouldEnsureVerification) {
          if (existingVerification !== null) {
            verification = existingVerification;
          } else if (!providerMismatch) {
            const expectedCheckDate =
              input.expectedCheckDate ??
              computeNextBillingCheckDate(todayLocal, linkedProfile?.billingDayOfMonth ?? null);

            const expectedAmountMinor = promisedAmountMinor ?? (
              linkedProfile === null ? 0 : Math.max(0, linkedProfile.baselineMonthlyMinor - estimatedMonthlySavingsMinor)
            );

            const verificationId = makeOpaqueId('ver');
            stmtInsertVerification.run(
              verificationId,
              caseId,
              expectedCheckDate,
              expectedAmountMinor,
              comparisonAmount ?? null,
              comparisonEvidence ?? null,
            );
            verification = getVerificationById(verificationId);
          }
        }

        const savedCase = getCaseById(caseId);
        if (savedCase === null) {
          throw new AgentSdkError('ERR_INTERNAL', 'Failed to reload saved savings case');
        }

        return {
          savingsCase: savedCase,
          created,
          verification,
        };
      });
    },

    getCaseById,

    listCases(filter): SavingsCase[] {
      const clauses: string[] = [];
      const params: SQLInputValue[] = [];
      if (filter?.profileId !== undefined) {
        clauses.push('profile_id = ?');
        params.push(filter.profileId);
      }
      if (filter?.providerSlug !== undefined) {
        clauses.push('provider_slug = ?');
        params.push(normalizeProviderSlug(filter.providerSlug));
      }
      if (filter?.kind !== undefined) {
        clauses.push('kind = ?');
        params.push(filter.kind);
      }
      if (filter?.channel !== undefined) {
        clauses.push('channel = ?');
        params.push(filter.channel);
      }
      if (filter?.status !== undefined) {
        clauses.push('status = ?');
        params.push(filter.status);
      } else if (filter?.openOnly === true) {
        clauses.push(
          "status IN ('planned','in_progress','awaiting_human','offer_received','accepted_by_user','verifying_bill','disputed')",
        );
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const limit = Math.max(1, Math.min(500, Math.trunc(filter?.limit ?? 100)));
      params.push(limit);

      const rows = db
        .prepare(`SELECT * FROM cases ${where} ORDER BY updated_at DESC, id ASC LIMIT ?`)
        .all(...params) as Record<string, unknown>[];
      return rows.map(mapCaseRow);
    },

    getVerificationById,

    listVerifications(filter): BillVerification[] {
      const clauses: string[] = [];
      const params: SQLInputValue[] = [];
      if (filter?.caseId !== undefined) {
        clauses.push('case_id = ?');
        params.push(filter.caseId);
      }
      if (filter?.status !== undefined) {
        clauses.push('status = ?');
        params.push(filter.status);
      }
      if (filter?.dueOnOrBefore !== undefined) {
        clauses.push('expected_check_date <= ?');
        params.push(filter.dueOnOrBefore);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const limit = Math.max(1, Math.min(500, Math.trunc(filter?.limit ?? 100)));
      params.push(limit);

      const rows = db
        .prepare(
          `SELECT * FROM bill_verifications ${where} ORDER BY expected_check_date ASC, id ASC LIMIT ?`,
        )
        .all(...params) as Record<string, unknown>[];
      return rows.map(mapVerificationRow);
    },

    recordBillVerification(input, source): RecordBillVerificationResult {
      return agentStore.inTransaction(() => {
        const { settledClaim, ...verificationInput } = input;
        assertNoSensitiveData({
          ...verificationInput,
          verificationId: selectorForSensitiveScan(input.verificationId, 'ver', stmtGetVerificationById),
          caseId: selectorForSensitiveScan(input.caseId, 'case', stmtGetCaseById),
        }, source === 'mcp' ? 'billcutter_verification_record' : 'verification');

        if (!Number.isInteger(input.observedAmountMinor) || input.observedAmountMinor < 0) {
          throw new AgentSdkError(
            'ERR_VALIDATION',
            'observedAmountMinor must be a non-negative integer',
          );
        }
        if (input.verificationId === undefined && input.caseId === undefined) {
          throw new AgentSdkError(
            'ERR_VALIDATION',
            'Either verificationId or caseId must be provided',
          );
        }
        const settlement = SettledClaimSchema.optional().safeParse(settledClaim);
        if (!settlement.success) {
          throw new AgentSdkError(
            'ERR_VALIDATION',
            'settledClaim requires a claim ID and a nonempty sanitized note of at most 4000 characters',
          );
        }
        assertNoSensitiveData(settlement.data?.note, 'verification.settledClaim.note');

        const nowIso = new Date(nowMs()).toISOString();

        let verification: BillVerification | null = null;
        if (input.verificationId !== undefined) {
          verification = getVerificationById(input.verificationId);
        } else if (input.caseId !== undefined) {
          const pendingRaw = stmtGetPendingVerificationByCase.get(input.caseId) as
            | Record<string, unknown>
            | undefined;
          if (pendingRaw !== undefined) {
            verification = mapVerificationRow(pendingRaw);
          } else {
            const latestRaw = stmtGetLatestVerificationByCase.get(input.caseId) as
              | Record<string, unknown>
              | undefined;
            verification = latestRaw !== undefined ? mapVerificationRow(latestRaw) : null;
          }
        }

        if (verification === null) {
          throw new AgentSdkError('ERR_NOT_FOUND', 'Bill verification record not found');
        }
        if (input.caseId !== undefined && input.caseId !== verification.caseId) {
          throw new AgentSdkError('ERR_VALIDATION', 'Verification does not belong to the supplied case');
        }

        const parentCase = getCaseById(verification.caseId);
        if (parentCase === null) {
          throw new AgentSdkError(
            'ERR_NOT_FOUND',
            `Parent case '${verification.caseId}' for bill verification not found`,
          );
        }

        const linkedProfile =
          parentCase.profileId !== null ? getProfileById(parentCase.profileId) : null;
        const profileCurrency = linkedProfile?.currency.trim().toUpperCase();
        const observedCurrency = input.currency?.trim().toUpperCase();
        if (
          profileCurrency !== undefined &&
          observedCurrency !== undefined &&
          observedCurrency !== profileCurrency
        ) {
          throw new AgentSdkError(
            'ERR_VALIDATION',
            'Bill verification currency must match the linked profile currency',
          );
        }
        if (parentCase.profileId !== null && linkedProfile?.providerSlug !== parentCase.providerSlug) {
          throw new AgentSdkError('ERR_VALIDATION', CASE_PROFILE_PROVIDER_MISMATCH);
        }

        const observed = Math.trunc(input.observedAmountMinor);
        const expected = verification.expectedAmountMinor;
        if (verification.status === 'verified' && observed !== verification.observedAmountMinor) {
          throw new AgentSdkError('ERR_VALIDATION', 'Cannot change the observed amount of a verified bill');
        }
        if (settlement.data !== undefined) {
          if (observed > expected) {
            throw new AgentSdkError('ERR_VALIDATION', 'Settling a billing claim requires a conforming observed bill amount');
          }
          settleBillingClaim(verification, parentCase, settlement.data, nowIso);
        }
        const verificationId = verification.id;
        const isLatestVerification = () => stmtGetLatestVerificationByCase.get(parentCase.id)?.id === verificationId;

        const comparisonAmount = verification.comparisonAmountMinor;
        const measuredSavingsMinor =
          observed <= expected && comparisonAmount !== null && verification.comparisonEvidence !== null
            ? comparisonAmount - observed
            : 0;
        const storedSavingsEvent = observed <= expected ? getSavingsEventByCase(parentCase.id) : null;
        let savingsEvent =
          measuredSavingsMinor > 0 &&
          storedSavingsEvent?.monthlySavingsMinor === measuredSavingsMinor &&
          storedSavingsEvent.currency === profileCurrency &&
          storedSavingsEvent.providerSlug === parentCase.providerSlug
            ? storedSavingsEvent
            : null;

        if (verification.status === 'verified') {
          return {
            verification,
            parentCase,
            followupCase: null,
            savingsEvent: isLatestVerification() ? savingsEvent : null,
          };
        }

        if (observed > expected) {
          // Discrepancy detected: automatically open a linked follow-up billing_claim case.
          let followupCase: SavingsCase;
          if (verification.followupCaseId !== null) {
            const existingFollowup = getCaseById(verification.followupCaseId);
            if (existingFollowup === null) {
              throw new AgentSdkError('ERR_INTERNAL', 'Linked follow-up case missing');
            }
            followupCase = existingFollowup;
          } else {
            const followupId = makeOpaqueId('case');
            const overchargeMinor = observed - expected;
            const history: ChannelHistoryEntry[] = [
              {
                channel: parentCase.channel,
                switchedAt: nowIso,
                reason: 'bill_verification_discrepancy',
              },
            ];
            const termsParts = [
              `Bill discrepancy on case ${parentCase.id}: expected ${expected} minor units, observed ${observed} minor units (overcharge ${overchargeMinor}).`,
            ];
            if (parentCase.ticketRef !== null) {
              termsParts.push(`Original ticket: ${parentCase.ticketRef}.`);
            }
            if (input.notes !== undefined && input.notes.trim().length > 0) {
              termsParts.push(input.notes.trim());
            }

            stmtInsertCase.run(
              followupId,
              parentCase.profileId,
              'billing_claim',
              parentCase.providerSlug,
              parentCase.channel,
              JSON.stringify(history),
              'planned',
              parentCase.ticketRef,
              null,
              null,
              expected,
              overchargeMinor,
              parentCase.validUntil,
              termsParts.join(' '),
              0,
              nowIso,
            );
            const loaded = getCaseById(followupId);
            if (loaded === null) {
              throw new AgentSdkError('ERR_INTERNAL', 'Failed to reload created billing_claim case');
            }
            followupCase = loaded;
          }

          stmtUpdateVerificationResult.run(
            observed,
            'discrepancy_opened',
            followupCase.id,
            nowIso,
            verification.id,
          );
          if (isLatestVerification()) {
            stmtUpdateCaseStatus.run('disputed', nowIso, parentCase.id);
          }

          const updatedVer = getVerificationById(verification.id);
          const updatedParent = getCaseById(parentCase.id);
          if (updatedVer === null || updatedParent === null) {
            throw new AgentSdkError('ERR_INTERNAL', 'Failed to reload updated discrepancy state');
          }

          return {
            verification: updatedVer,
            parentCase: updatedParent,
            followupCase,
            savingsEvent: null,
          };
        }

        // Verified: observedAmountMinor <= expectedAmountMinor.
        stmtUpdateVerificationResult.run(
          observed,
          'verified',
          verification.followupCaseId,
          nowIso,
          verification.id,
        );
        const isLatest = isLatestVerification();
        if (isLatest) {
          stmtUpdateCaseStatus.run('verified', nowIso, parentCase.id);
        }

        if (isLatest && storedSavingsEvent === null && profileCurrency !== undefined && measuredSavingsMinor > 0) {
          stmtInsertSavingsEvent.run(
            makeOpaqueId('sav'),
            parentCase.id,
            parentCase.providerSlug,
            profileCurrency,
            measuredSavingsMinor,
            nowIso,
          );
          savingsEvent = getSavingsEventByCase(parentCase.id);
        }

        const updatedVer = getVerificationById(verification.id);
        const updatedParent = getCaseById(parentCase.id);
        if (updatedVer === null || updatedParent === null) {
          throw new AgentSdkError('ERR_INTERNAL', 'Failed to reload verified bill state');
        }

        return {
          verification: updatedVer,
          parentCase: updatedParent,
          followupCase: null,
          savingsEvent: isLatest ? savingsEvent : null,
        };
      });
    },

    listSavingsEvents(limit = 100): SavingsEvent[] {
      const clamped = Math.max(1, Math.min(500, Math.trunc(limit)));
      const rows = stmtListSavingsEvents.all(clamped) as Record<string, unknown>[];
      return rows.map(mapSavingsEventRow);
    },

    recordSavingsEvidence(input): SavingsEvidenceRecord {
      const { caseId, ...evidenceFields } = input;
      assertNoSensitiveData(evidenceFields, 'savings_evidence');
      const attestation = SavingsEvidenceRecordInputSchema.parse(input);
      const periodDays = diffIsoDatesDays(attestation.periodStart, attestation.periodEnd) + 1;
      if (attestation.complete && attestation.cadence === 'monthly' && (periodDays < 28 || periodDays > 31)) {
        throw new AgentSdkError('ERR_VALIDATION', 'Complete monthly evidence must cover 28 to 31 days');
      }
      if (attestation.complete && attestation.cadence === 'annual' && (periodDays < 365 || periodDays > 366)) {
        throw new AgentSdkError('ERR_VALIDATION', 'Complete annual evidence must cover 365 or 366 days');
      }
      return agentStore.inTransaction(() => {
        const savingsCase = getCaseById(caseId);
        // Generated IDs can contain payment-like digits. Trust them only on an exact stored match.
        if (savingsCase === null || !/^case_[a-f0-9]{16}$/.test(caseId)) {
          assertNoSensitiveData(caseId, 'savings_evidence.caseId');
        }
        if (!savingsCase?.profileId || !EVIDENCE_CASE_STATUSES.has(savingsCase.status)) {
          throw new AgentSdkError('ERR_VALIDATION', 'Savings evidence requires a linked accepted, verifying, verified, or closed case');
        }
        const profile = getProfileById(savingsCase.profileId);
        if (profile?.providerSlug !== savingsCase.providerSlug) {
          throw new AgentSdkError('ERR_VALIDATION', 'Case and linked service profile must have the same provider');
        }
        if (profile.currency !== attestation.currency) {
          throw new AgentSdkError('ERR_VALIDATION', 'Evidence currency must match the linked service profile currency');
        }

        const evidenceKey = [
          profile.id, profile.currency, attestation.periodStart, attestation.periodEnd,
          attestation.observedInvoiceRef, attestation.comparisonInvoiceRef,
          attestation.observedAmountMinor, attestation.comparisonAmountMinor,
          attestation.cadence, Number(attestation.complete),
        ];
        const { changes } = stmtInsertEvidence.run(
          ...evidenceKey, makeOpaqueId('evd'), savingsCase.id, profile.providerSlug,
          savingsCase.validUntil, attestation.notes ?? '', new Date(nowMs()).toISOString(),
        );
        const row = stmtFindEvidence.get(...evidenceKey);
        if (row === undefined) {
          throw new AgentSdkError('ERR_INTERNAL', 'Could not load persisted savings evidence');
        }
        return { evidence: mapSavingsEvidence(row), created: changes === 1, conflict: row.conflict === 1 };
      });
    },

    getSavingsReport(input = {}): SavingsReport {
      const filter = SavingsReportInputSchema.parse(input);
      const asOfDate = filter.asOfDate ?? formatLocalIsoDate(nowMs(), timezone);
      const providerSlug = filter.providerSlug === undefined
        ? null
        : normalizeProviderSlug(filter.providerSlug);
      const byCurrency = new Map<string, CurrencySavingsTotals>();
      const regularByProfile = new Map<string, ReportEvidence[]>();

      for (const row of stmtListReportEvidence.all(asOfDate, asOfDate)) {
        const evidence = { ...mapSavingsEvidence(row), conflict: row.conflict === 1 };
        if (evidence.cadence !== 'one_time') {
          const regular = regularByProfile.get(evidence.profileId);
          if (regular === undefined) {
            regularByProfile.set(evidence.profileId, [evidence]);
          } else {
            regular.push(evidence);
          }
        }
        if (providerSlug !== null && evidence.providerSlug !== providerSlug) {
          continue;
        }
        let totals = byCurrency.get(evidence.currency);
        if (totals === undefined) {
          totals = {
            currency: evidence.currency, evidenceCount: 0, conflictCount: 0, incompleteCount: 0,
            realizedSavingsMinor: 0n, projectedMonthlySavingsMinor: 0n, projectedAnnualizedSavingsMinor: 0n,
          };
          byCurrency.set(evidence.currency, totals);
        }
        totals.evidenceCount += 1;
        totals.conflictCount += Number(evidence.conflict);
        totals.incompleteCount += Number(!evidence.complete);
        if (evidence.complete && !evidence.conflict) {
          totals.realizedSavingsMinor += BigInt(Math.max(0, observedSavings(evidence)));
        }
      }

      for (const [latest, ...earlier] of regularByProfile.values()) {
        if (latest === undefined || (providerSlug !== null && latest.providerSlug !== providerSlug)) {
          continue;
        }
        const totals = byCurrency.get(latest.currency);
        if (totals === undefined || !canProjectSavings(latest, earlier, asOfDate)) {
          continue;
        }
        const amount = BigInt(observedSavings(latest));
        if (latest.cadence === 'monthly') {
          totals.projectedMonthlySavingsMinor += amount;
          totals.projectedAnnualizedSavingsMinor += amount * 12n;
        } else {
          totals.projectedAnnualizedSavingsMinor += amount;
        }
      }

      const currencies = [...byCurrency.values()]
        .sort((a, b) => a.currency.localeCompare(b.currency))
        .map((totals) => ({
          ...totals,
          realizedSavingsMinor: serializeReportAmount(totals.realizedSavingsMinor),
          projectedMonthlySavingsMinor: serializeReportAmount(totals.projectedMonthlySavingsMinor),
          projectedAnnualizedSavingsMinor: serializeReportAmount(totals.projectedAnnualizedSavingsMinor),
        }));
      return SavingsReportSchema.parse({
        version: 2,
        providerSlug,
        asOfDate,
        evidenceCount: currencies.reduce((total, value) => total + value.evidenceCount, 0),
        conflictCount: currencies.reduce((total, value) => total + value.conflictCount, 0),
        incompleteCount: currencies.reduce((total, value) => total + value.incompleteCount, 0),
        byCurrency: currencies,
      });
    },

    getSavingsSummary(): SavingsSummary {
      const profileCountRow = db
        .prepare('SELECT COUNT(*) AS cnt FROM service_profiles')
        .get() as Record<string, unknown>;
      const todayLocal = formatLocalIsoDate(nowMs(), timezone);
      const activeOppRow = db
        .prepare(`SELECT COUNT(*) AS cnt FROM opportunities
                  WHERE ${ACTIVE_OPPORTUNITY_STATUS_SQL} AND ${OPPORTUNITY_DATE_SCOPE_SQL}`)
        .get(todayLocal, todayLocal) as Record<string, unknown>;
      const openCaseRow = db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM cases WHERE status IN ('planned','in_progress','awaiting_human','offer_received','accepted_by_user','verifying_bill','disputed')",
        )
        .get() as Record<string, unknown>;
      const verifiedCaseRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM cases c
           LEFT JOIN service_profiles p ON p.id = c.profile_id
           WHERE c.status = 'verified'
             AND (c.profile_id IS NULL OR c.provider_slug = p.provider_slug)
             AND NOT EXISTS (
               SELECT 1 FROM savings_events e WHERE e.case_id = c.id AND e.provider_slug <> c.provider_slug
             )
             AND (
               SELECT ${SUCCESSFUL_VERIFICATION} FROM bill_verifications WHERE case_id = c.id
               ORDER BY ${LATEST_VERIFICATION_ORDER} LIMIT 1
             )`,
        )
        .get() as Record<string, unknown>;
      const pendingVerRow = db
        .prepare("SELECT COUNT(*) AS cnt FROM bill_verifications WHERE status = 'pending'")
        .get() as Record<string, unknown>;
      const discrepancyRow = db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM bill_verifications WHERE status = 'discrepancy_opened'",
        )
        .get() as Record<string, unknown>;

      const savingsByCurrencyRows = db
        .prepare(
          `SELECT currency, SUM(monthly_savings_minor) AS total_minor, COUNT(*) AS cnt,
                  EXISTS (
                    SELECT 1 FROM bill_verifications v
                    JOIN cases c ON c.id = v.case_id
                    JOIN service_profiles p ON p.id = c.profile_id
                    WHERE v.case_id = savings_events.case_id
                      AND v.status = 'verified'
                      AND v.observed_amount_minor <= v.expected_amount_minor
                      AND v.comparison_evidence_untrusted IS NOT NULL
                      AND savings_events.monthly_savings_minor > 0
                      AND v.comparison_amount_minor - v.observed_amount_minor = savings_events.monthly_savings_minor
                      AND UPPER(TRIM(p.currency)) = savings_events.currency
                      AND c.provider_slug = p.provider_slug
                      AND savings_events.provider_slug = c.provider_slug
                  ) AS matches_comparison
           FROM savings_events
           GROUP BY currency, matches_comparison
           ORDER BY currency`,
        )
        .all() as Record<string, unknown>[];

      const estimatedByCurrencyRows = db
        .prepare(
          `SELECT COALESCE(p.currency, 'USD') AS currency,
                  SUM(c.estimated_monthly_savings_minor) AS total_minor
           FROM cases c
           LEFT JOIN service_profiles p ON p.id = c.profile_id
           WHERE c.status IN ('planned','in_progress','awaiting_human','offer_received','accepted_by_user','verifying_bill','disputed')
             AND (c.profile_id IS NULL OR c.provider_slug = p.provider_slug)
             AND (p.id IS NOT NULL OR c.estimated_monthly_savings_minor > 0)
           GROUP BY COALESCE(p.currency, 'USD')`,
        )
        .all() as Record<string, unknown>[];

      const currencyMap = new Map<
        string,
        {
          verifiedMonthly: number;
          estimatedOpenMonthly: number;
          eventCount: number;
        }
      >();

      const legacyByCurrency: SavingsSummary['legacyByCurrency'] = [];
      for (const row of savingsByCurrencyRows) {
        const currency = asString(row.currency, 'currency');
        const monthlySavingsMinor = asNumber(row.total_minor ?? 0, 'total_minor');
        const eventCount = asNumber(row.cnt, 'cnt');
        if (row.matches_comparison === 0) {
          legacyByCurrency.push({ currency, monthlySavingsMinor, eventCount });
          continue;
        }
        currencyMap.set(currency, {
          verifiedMonthly: monthlySavingsMinor,
          estimatedOpenMonthly: 0,
          eventCount,
        });
      }

      for (const row of estimatedByCurrencyRows) {
        const currency = asString(row.currency, 'currency');
        const est = asNumber(row.total_minor ?? 0, 'total_minor');
        const existing = currencyMap.get(currency);
        if (existing !== undefined) {
          existing.estimatedOpenMonthly += est;
        } else {
          currencyMap.set(currency, {
            verifiedMonthly: 0,
            estimatedOpenMonthly: est,
            eventCount: 0,
          });
        }
      }

      const byCurrency: CurrencySavingsBreakdown[] = [];

      for (const [currency, entry] of [...currencyMap.entries()].sort((a, b) =>
        a[0].localeCompare(b[0]),
      )) {
        byCurrency.push({
          currency,
          verifiedMonthlySavingsMinor: entry.verifiedMonthly,
          verifiedAnnualizedSavingsMinor: entry.verifiedMonthly * 12,
          estimatedOpenMonthlySavingsMinor: entry.estimatedOpenMonthly,
          eventCount: entry.eventCount,
        });
      }

      const hasMixedCurrencies = byCurrency.length > 1;
      const [firstCurrency] = byCurrency;
      return {
        verifiedMonthlySavingsMinor: hasMixedCurrencies
          ? null
          : (firstCurrency?.verifiedMonthlySavingsMinor ?? 0),
        verifiedAnnualizedSavingsMinor: hasMixedCurrencies
          ? null
          : (firstCurrency?.verifiedAnnualizedSavingsMinor ?? 0),
        estimatedOpenMonthlySavingsMinor: hasMixedCurrencies
          ? null
          : (firstCurrency?.estimatedOpenMonthlySavingsMinor ?? 0),
        profileCount: asNumber(profileCountRow.cnt, 'cnt'),
        activeOpportunityCount: asNumber(activeOppRow.cnt, 'cnt'),
        openCaseCount: asNumber(openCaseRow.cnt, 'cnt'),
        verifiedCaseCount: asNumber(verifiedCaseRow.cnt, 'cnt'),
        pendingVerificationCount: asNumber(pendingVerRow.cnt, 'cnt'),
        discrepancyCount: asNumber(discrepancyRow.cnt, 'cnt'),
        byCurrency,
        legacyByCurrency,
      };
    },
  };

  return domainStore;
}

export function openBillcutterStore(
  options: OpenAgentStoreOptions & BillcutterStoreOptions,
): BillcutterStore {
  const agentStore = openAgentStore({
    dbPath: options.dbPath,
    ...(options.lockPath !== undefined ? { lockPath: options.lockPath } : {}),
    ...(options.busyTimeoutMs !== undefined ? { busyTimeoutMs: options.busyTimeoutMs } : {}),
  });
  return createBillcutterStore(agentStore, {
    ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
    ...(options.timezone !== undefined ? { timezone: options.timezone } : {}),
  });
}
