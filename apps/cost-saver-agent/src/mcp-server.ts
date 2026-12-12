import type { Logger } from 'pino';
import {
  assertLoopbackBindHost,
  createDomainMcpServer,
  DEFAULT_DOMAIN_MCP_HOST,
  defineDomainTool,
  type AgentScheduler,
  type DeliveryDispatcher,
  type DomainMcpServer,
  type DomainMcpTokenConfig,
  type RegisteredDomainMcpTool,
} from '@whatsapp-agents/sdk';
import { z } from 'zod';
import {
  DEFAULT_AGENT_ID,
  DEFAULT_RENEWAL_LEAD_DAYS,
  DeliveryChannelResultSchema,
  dispatchConfiguredDigest,
} from './scheduler.js';
import { assertNoSensitiveData } from './sensitive-data-guard.js';
import {
  BenefitTypeSchema,
  BillVerificationSchema,
  CaseChannelSchema,
  CaseKindSchema,
  CaseStatusSchema,
  IsoDateSchema,
  OpportunitySchema,
  OpportunityStatusSchema,
  SavingsCaseSchema,
  SavingsEvidenceRecordInputSchema,
  SavingsEvidenceRecordOutputSchema,
  SavingsEventSchema,
  SavingsReportInputSchema,
  SavingsReportSchema,
  SavingsSummarySchema,
  ServiceCategorySchema,
  ServiceProfileSchema,
  SettledClaimSchema,
  SourceTierSchema,
  VerificationStatusSchema,
  WeekdaySchema,
  type BillcutterStore,
} from './store.js';

// ============================================================================
// Tool Input & Output Schemas (Strict Zod Contracts)
// ============================================================================

export const ProfileListInputSchema = z.strictObject({
  providerSlug: z.string().min(1).max(128).optional(),
  country: z.string().min(2).max(8).optional(),
  category: ServiceCategorySchema.optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

export const ProfileListOutputSchema = z.strictObject({
  profiles: z.array(ServiceProfileSchema),
  count: z.number().int().min(0),
});

export const OpportunityListInputSchema = z.strictObject({
  providerSlug: z.string().min(1).max(128).optional(),
  benefitType: BenefitTypeSchema.optional(),
  sourceTier: SourceTierSchema.optional(),
  status: OpportunityStatusSchema.optional(),
  activeOnly: z.boolean().optional(),
  asOfDate: IsoDateSchema.optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

export const OpportunityListOutputSchema = z.strictObject({
  opportunities: z.array(OpportunitySchema),
  count: z.number().int().min(0),
});

export const CaseListInputSchema = z.strictObject({
  profileId: z.string().min(1).max(128).optional(),
  providerSlug: z.string().min(1).max(128).optional(),
  kind: CaseKindSchema.optional(),
  channel: CaseChannelSchema.optional(),
  status: CaseStatusSchema.optional(),
  openOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

export const CaseListOutputSchema = z.strictObject({
  cases: z.array(SavingsCaseSchema),
  count: z.number().int().min(0),
});

export const VerificationListInputSchema = z.strictObject({
  caseId: z.string().min(1).max(128).optional(),
  status: VerificationStatusSchema.optional(),
  dueOnOrBefore: IsoDateSchema.optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

export const VerificationListOutputSchema = z.strictObject({
  verifications: z.array(BillVerificationSchema),
  count: z.number().int().min(0),
});

export const SavingsSummaryInputSchema = z.strictObject({});

export const ProfileUpsertInputSchema = z.strictObject({
  id: z.string().min(1).max(128).optional(),
  providerSlug: z.string().min(1).max(128),
  country: z.string().min(2).max(8),
  category: ServiceCategorySchema,
  planLabel: z.string().min(1).max(256),
  currency: z.string().min(3).max(8),
  baselineMonthlyMinor: z.number().int().min(0),
  currentMonthlyMinor: z.number().int().min(0),
  activeDiscountPct: z.number().min(0).max(100).optional(),
  discountExpiresOn: IsoDateSchema.nullable().optional(),
  billingDayOfMonth: z.number().int().min(1).max(31).nullable().optional(),
  notes: z.string().max(4000).optional(),
});

export const ProfileUpsertOutputSchema = z.strictObject({
  profile: ServiceProfileSchema,
  created: z.boolean(),
});

export const OpportunityUpsertInputSchema = z.strictObject({
  dedupKey: z.string().min(1).max(256),
  providerSlug: z.string().min(1).max(128),
  title: z.string().min(1).max(512),
  details: z.string().max(8000),
  benefitType: BenefitTypeSchema,
  sourceTier: SourceTierSchema,
  validFrom: IsoDateSchema.nullable().optional(),
  validUntil: IsoDateSchema.nullable().optional(),
  applicableDays: z.array(WeekdaySchema).optional(),
  capMinor: z.number().int().min(0).nullable().optional(),
  status: OpportunityStatusSchema.optional(),
});

export const OpportunityUpsertOutputSchema = z.strictObject({
  opportunity: OpportunitySchema,
  created: z.boolean(),
});

export const CaseUpsertInputSchema = z.strictObject({
  id: z.string().min(1).max(128).optional(),
  profileId: z.string().min(1).max(128).nullable().optional(),
  kind: CaseKindSchema,
  providerSlug: z.string().min(1).max(128),
  channel: CaseChannelSchema,
  channelSwitchReason: z.string().min(1).max(256).optional(),
  status: CaseStatusSchema.optional(),
  ticketRef: z.string().min(1).max(128).nullable().optional(),
  targetMinPct: z.number().min(0).max(100).nullable().optional(),
  achievedPct: z.number().min(0).max(100).nullable().optional(),
  achievedMonthlyMinor: z.number().int().min(0).nullable().optional(),
  estimatedMonthlySavingsMinor: z.number().int().min(0).optional(),
  comparisonAmountMinor: z.number().int().min(0).optional(),
  comparisonEvidence: z.string().trim().min(1).max(4000).optional(),
  validUntil: IsoDateSchema.nullable().optional(),
  terms: z.string().max(8000).optional(),
  expectedCheckDate: IsoDateSchema.optional(),
});

export const CaseUpsertOutputSchema = z.strictObject({
  case: SavingsCaseSchema,
  created: z.boolean(),
  verification: BillVerificationSchema.nullable(),
});

export const VerificationRecordInputSchema = z.strictObject({
  verificationId: z.string().min(1).max(128).optional(),
  caseId: z.string().min(1).max(128).optional(),
  observedAmountMinor: z.number().int().min(0),
  currency: z.string().min(3).max(8).optional(),
  notes: z.string().max(4000).optional(),
  settledClaim: SettledClaimSchema.optional(),
});

export const VerificationRecordOutputSchema = z.strictObject({
  verification: BillVerificationSchema,
  parentCase: SavingsCaseSchema,
  followupCase: SavingsCaseSchema.nullable(),
  savingsEvent: SavingsEventSchema.nullable(),
});

export const DigestEnqueueInputSchema = z.strictObject({
  eventId: z.string().min(1).max(256).optional(),
  asOfDate: IsoDateSchema.optional(),
  renewalLeadDays: z.number().int().min(0).max(365).optional(),
  providerSlug: z.string().min(1).max(128).optional(),
  note: z.string().max(2000).optional(),
});

export const DigestEnqueueOutputSchema = z.strictObject({
  eventId: z.string().min(1),
  title: z.string().min(1),
  body: z.string().min(1),
  asOfDate: IsoDateSchema,
  upcomingRenewalsCount: z.number().int().min(0),
  overdueVerificationsCount: z.number().int().min(0),
  matchedOpportunitiesCount: z.number().int().min(0),
  dispatchedCount: z.number().int().min(0),
  deduplicatedCount: z.number().int().min(0),
  skippedCount: z.number().int().min(0),
  errorCount: z.number().int().min(0),
  results: z.array(DeliveryChannelResultSchema),
});

// ============================================================================
// Tool Factory
// ============================================================================

export interface BillcutterDomainToolsOptions {
  readonly store: BillcutterStore;
  readonly dispatcher: DeliveryDispatcher;
  readonly timezone?: string;
  readonly renewalLeadDays?: number;
  readonly nowMs?: () => number;
}

/**
 * Registers Billcutter domain tools. The SDK registers the read-only `schedule_status` tool.
 *
 * Registers ZERO confirmation or irreversible-cancellation tools (Invariant I1/I4).
 */
export function createBillcutterDomainTools(
  options: BillcutterDomainToolsOptions,
): readonly RegisteredDomainMcpTool[] {
  const { store, dispatcher } = options;
  const timezone = options.timezone ?? 'UTC';
  const defaultRenewalLeadDays = options.renewalLeadDays ?? DEFAULT_RENEWAL_LEAD_DAYS;
  const nowMs = options.nowMs ?? (() => Date.now());

  const profileListTool = defineDomainTool({
    name: 'billcutter_profile_list',
    title: 'List Service Profiles',
    description:
      'List tracked recurring service profiles, pricing baselines, active discounts, and discount expiration dates.',
    requiredScope: 'read',
    inputSchema: ProfileListInputSchema,
    outputSchema: ProfileListOutputSchema,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: (input) => {
      const profiles = store.listProfiles({
        ...(input.providerSlug !== undefined ? { providerSlug: input.providerSlug } : {}),
        ...(input.country !== undefined ? { country: input.country } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      });
      return { profiles, count: profiles.length };
    },
  });

  const opportunityListTool = defineDomainTool({
    name: 'billcutter_opportunity_list',
    title: 'List Savings Opportunities',
    description:
      'List promotions, rebates, fee waivers, and competitor quotes with untrusted external text. activeOnly selects discovered or active offers valid on asOfDate or local today. An explicit status takes precedence and applies a date filter only if asOfDate is supplied.',
    requiredScope: 'read',
    inputSchema: OpportunityListInputSchema,
    outputSchema: OpportunityListOutputSchema,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: (input) => {
      const opportunities = store.listOpportunities({
        ...(input.providerSlug !== undefined ? { providerSlug: input.providerSlug } : {}),
        ...(input.benefitType !== undefined ? { benefitType: input.benefitType } : {}),
        ...(input.sourceTier !== undefined ? { sourceTier: input.sourceTier } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.activeOnly !== undefined ? { activeOnly: input.activeOnly } : {}),
        ...(input.asOfDate !== undefined ? { asOfDate: input.asOfDate } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      });
      return { opportunities, count: opportunities.length };
    },
  });

  const caseListTool = defineDomainTool({
    name: 'billcutter_case_list',
    title: 'List Negotiation & Claim Cases',
    description:
      'List tracked negotiation, fee-waiver, billing-claim, and cancellation-prep cases with complete multi-channel history.',
    requiredScope: 'read',
    inputSchema: CaseListInputSchema,
    outputSchema: CaseListOutputSchema,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: (input) => {
      const cases = store.listCases({
        ...(input.profileId !== undefined ? { profileId: input.profileId } : {}),
        ...(input.providerSlug !== undefined ? { providerSlug: input.providerSlug } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.channel !== undefined ? { channel: input.channel } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.openOnly !== undefined ? { openOnly: input.openOnly } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      });
      return { cases, count: cases.length };
    },
  });

  const verificationListTool = defineDomainTool({
    name: 'billcutter_verification_list',
    title: 'List Next-Bill Verifications',
    description:
      'List scheduled next-bill verification tasks, expected check dates, promised amounts, and discrepancy links.',
    requiredScope: 'read',
    inputSchema: VerificationListInputSchema,
    outputSchema: VerificationListOutputSchema,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: (input) => {
      const verifications = store.listVerifications({
        ...(input.caseId !== undefined ? { caseId: input.caseId } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.dueOnOrBefore !== undefined ? { dueOnOrBefore: input.dueOnOrBefore } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      });
      return { verifications, count: verifications.length };
    },
  });

  const savingsSummaryTool = defineDomainTool({
    name: 'billcutter_savings_summary',
    title: 'Savings Summary',
    description:
      'Report verified monthly savings, 12-month run rates, estimated open savings, profile and case counts, and the count of discovered or active offers valid today in the configured timezone. Top-level amounts are null when the breakdown contains multiple currencies.',
    requiredScope: 'read',
    inputSchema: SavingsSummaryInputSchema,
    outputSchema: SavingsSummarySchema,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: () => store.getSavingsSummary(),
  });

  const savingsReportTool = defineDomainTool({
    name: 'billcutter_savings_report',
    title: 'Savings Evidence Report',
    description:
      'Report version 2 realized and projected savings by currency from explicit bill evidence, optionally scoped by provider and billing period end date.',
    requiredScope: 'read',
    inputSchema: SavingsReportInputSchema,
    outputSchema: SavingsReportSchema,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: (input) => store.getSavingsReport(input),
  });

  const profileUpsertTool = defineDomainTool({
    name: 'billcutter_profile_upsert',
    title: 'Upsert Service Profile',
    description:
      'Create or update a normalized recurring service profile. Fails closed with ERR_SENSITIVE_DATA_FORBIDDEN if any credentials, PANs, CVVs, PINs, OTPs, or tokens are supplied.',
    requiredScope: 'propose',
    inputSchema: ProfileUpsertInputSchema,
    outputSchema: ProfileUpsertOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: (input) => {
      return store.upsertProfile({
        ...(input.id !== undefined ? { id: input.id } : {}),
        providerSlug: input.providerSlug,
        country: input.country,
        category: input.category,
        planLabel: input.planLabel,
        currency: input.currency,
        baselineMonthlyMinor: input.baselineMonthlyMinor,
        currentMonthlyMinor: input.currentMonthlyMinor,
        ...(input.activeDiscountPct !== undefined
          ? { activeDiscountPct: input.activeDiscountPct }
          : {}),
        ...(input.discountExpiresOn !== undefined
          ? { discountExpiresOn: input.discountExpiresOn }
          : {}),
        ...(input.billingDayOfMonth !== undefined
          ? { billingDayOfMonth: input.billingDayOfMonth }
          : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      }, 'mcp');
    },
  });

  const opportunityUpsertTool = defineDomainTool({
    name: 'billcutter_opportunity_upsert',
    title: 'Upsert Savings Opportunity',
    description:
      'Record or update a deduplicated savings opportunity or competitor anchor. A refresh preserves omitted dates, weekdays, cap, and status. Supply null to clear a date or cap and [] to clear weekdays. Fails closed with ERR_SENSITIVE_DATA_FORBIDDEN on prohibited sensitive data.',
    requiredScope: 'propose',
    inputSchema: OpportunityUpsertInputSchema,
    outputSchema: OpportunityUpsertOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: (input) => {
      assertNoSensitiveData(input, 'billcutter_opportunity_upsert');
      return store.upsertOpportunity({
        dedupKey: input.dedupKey,
        providerSlug: input.providerSlug,
        title: input.title,
        details: input.details,
        benefitType: input.benefitType,
        sourceTier: input.sourceTier,
        ...(input.validFrom !== undefined ? { validFrom: input.validFrom } : {}),
        ...(input.validUntil !== undefined ? { validUntil: input.validUntil } : {}),
        ...(input.applicableDays !== undefined ? { applicableDays: input.applicableDays } : {}),
        ...(input.capMinor !== undefined ? { capMinor: input.capMinor } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      });
    },
  });

  const caseUpsertTool = defineDomainTool({
    name: 'billcutter_case_upsert',
    title: 'Upsert Negotiation or Claim Case',
    description:
      'Create or update a savings case. Accepting it creates a next-bill verification task. Moving into verified requires a successful latest bill verification. Supply comparisonAmountMinor and sanitized comparisonEvidence together at task creation to measure savings.',
    requiredScope: 'propose',
    inputSchema: CaseUpsertInputSchema,
    outputSchema: CaseUpsertOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    handler: (input) => {
      const result = store.upsertCase({
        ...(input.id !== undefined ? { id: input.id } : {}),
        ...(input.profileId !== undefined ? { profileId: input.profileId } : {}),
        kind: input.kind,
        providerSlug: input.providerSlug,
        channel: input.channel,
        ...(input.channelSwitchReason !== undefined
          ? { channelSwitchReason: input.channelSwitchReason }
          : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.ticketRef !== undefined ? { ticketRef: input.ticketRef } : {}),
        ...(input.targetMinPct !== undefined ? { targetMinPct: input.targetMinPct } : {}),
        ...(input.achievedPct !== undefined ? { achievedPct: input.achievedPct } : {}),
        ...(input.achievedMonthlyMinor !== undefined
          ? { achievedMonthlyMinor: input.achievedMonthlyMinor }
          : {}),
        ...(input.estimatedMonthlySavingsMinor !== undefined
          ? { estimatedMonthlySavingsMinor: input.estimatedMonthlySavingsMinor }
          : {}),
        ...(input.comparisonAmountMinor !== undefined ? { comparisonAmountMinor: input.comparisonAmountMinor } : {}),
        ...(input.comparisonEvidence !== undefined ? { comparisonEvidence: input.comparisonEvidence } : {}),
        ...(input.validUntil !== undefined ? { validUntil: input.validUntil } : {}),
        ...(input.terms !== undefined ? { terms: input.terms } : {}),
        ...(input.expectedCheckDate !== undefined
          ? { expectedCheckDate: input.expectedCheckDate }
          : {}),
      }, 'mcp');
      return {
        case: result.savingsCase,
        created: result.created,
        verification: result.verification,
      };
    },
  });

  const verificationRecordTool = defineDomainTool({
    name: 'billcutter_verification_record',
    title: 'Record Bill Verification Result',
    description:
      'Record the observed bill in the profile currency. A conforming bill creates savings only below the documented comparison amount. An overcharge opens a linked billing_claim. Supply settledClaim only when a corrected bill and a completed reversal or posted credit confirm that the linked claim is settled.',
    requiredScope: 'propose',
    inputSchema: VerificationRecordInputSchema,
    outputSchema: VerificationRecordOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: (input) => {
      return store.recordBillVerification({
        ...(input.verificationId !== undefined ? { verificationId: input.verificationId } : {}),
        ...(input.caseId !== undefined ? { caseId: input.caseId } : {}),
        observedAmountMinor: input.observedAmountMinor,
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.settledClaim !== undefined ? { settledClaim: input.settledClaim } : {}),
      }, 'mcp');
    },
  });

  const savingsEvidenceRecordTool = defineDomainTool({
    name: 'billcutter_savings_evidence_record',
    title: 'Record Savings Evidence',
    description:
      'Record sanitized invoice references and amounts for an inclusive billing period on a linked case. Amounts use the whole cycle and the profile currency. Conflicting evidence is retained for review.',
    requiredScope: 'propose',
    inputSchema: SavingsEvidenceRecordInputSchema,
    outputSchema: SavingsEvidenceRecordOutputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: (input) => store.recordSavingsEvidence(input),
  });

  const digestEnqueueTool = defineDomainTool({
    name: 'billcutter_digest_enqueue',
    title: 'Enqueue Billcutter Digest',
    description:
      'Generate and dispatch a bounded summary digest DeliveryEvent across configured Notification Sinks (mcp-pull, dashboard, ics-export, and optional WhatsApp bot outbox).',
    requiredScope: 'notify',
    inputSchema: DigestEnqueueInputSchema,
    outputSchema: DigestEnqueueOutputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (input) => {
      assertNoSensitiveData(input, 'billcutter_digest_enqueue');
      const result = await dispatchConfiguredDigest(store, dispatcher, {
        ...(input.eventId !== undefined ? { eventId: input.eventId } : {}),
        ...(input.asOfDate !== undefined ? { asOfDate: input.asOfDate } : {}),
        timezone,
        renewalLeadDays: input.renewalLeadDays ?? defaultRenewalLeadDays,
        ...(input.providerSlug !== undefined ? { providerSlug: input.providerSlug } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        nowMs: nowMs(),
      });

      return {
        eventId: result.event.eventId,
        title: result.event.title,
        body: result.event.body,
        asOfDate: result.asOfDate,
        upcomingRenewalsCount: result.upcomingRenewalsCount,
        overdueVerificationsCount: result.overdueVerificationsCount,
        matchedOpportunitiesCount: result.matchedOpportunitiesCount,
        dispatchedCount: result.summary.dispatchedCount,
        deduplicatedCount: result.summary.deduplicatedCount,
        skippedCount: result.summary.skippedCount,
        errorCount: result.summary.errorCount,
        results: [...result.summary.results],
      };
    },
  });

  return Object.freeze([
    profileListTool,
    opportunityListTool,
    caseListTool,
    verificationListTool,
    savingsSummaryTool,
    savingsReportTool,
    profileUpsertTool,
    opportunityUpsertTool,
    caseUpsertTool,
    verificationRecordTool,
    savingsEvidenceRecordTool,
    digestEnqueueTool,
  ]);
}

// ============================================================================
// Server Factory
// ============================================================================

export interface BillcutterMcpServerOptions {
  readonly agentId?: string;
  readonly version?: string;
  readonly store: BillcutterStore;
  readonly dispatcher: DeliveryDispatcher;
  readonly scheduler?: AgentScheduler;
  readonly timezone?: string;
  readonly renewalLeadDays?: number;
  readonly listenHost?: string;
  readonly listenPort: number;
  readonly mcpPath?: string;
  readonly allowedHosts?: readonly string[];
  readonly extraAllowedHosts?: readonly string[];
  readonly maxBodyBytes?: number;
  readonly enableJsonResponse?: boolean;
  readonly tokens: readonly DomainMcpTokenConfig[];
  readonly getHealthStatus?: () => Record<string, unknown>;
  readonly nowMs?: () => number;
  readonly logger?: Logger;
}

export function createBillcutterMcpServer(options: BillcutterMcpServerOptions): DomainMcpServer {
  const listenHost = assertLoopbackBindHost(options.listenHost ?? DEFAULT_DOMAIN_MCP_HOST);
  const tools = createBillcutterDomainTools({
    store: options.store,
    dispatcher: options.dispatcher,
    ...(options.timezone !== undefined ? { timezone: options.timezone } : {}),
    ...(options.renewalLeadDays !== undefined ? { renewalLeadDays: options.renewalLeadDays } : {}),
    ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
  });

  return createDomainMcpServer({
    agentId: options.agentId ?? DEFAULT_AGENT_ID,
    version: options.version ?? '0.1.0',
    listenHost,
    listenPort: options.listenPort,
    ...(options.mcpPath !== undefined ? { mcpPath: options.mcpPath } : {}),
    ...(options.allowedHosts !== undefined ? { allowedHosts: options.allowedHosts } : {}),
    ...(options.extraAllowedHosts !== undefined
      ? { extraAllowedHosts: options.extraAllowedHosts }
      : {}),
    ...(options.maxBodyBytes !== undefined ? { maxBodyBytes: options.maxBodyBytes } : {}),
    ...(options.enableJsonResponse !== undefined
      ? { enableJsonResponse: options.enableJsonResponse }
      : {}),
    tokens: options.tokens,
    tools,
    store: options.store.agentStore,
    ...(options.scheduler !== undefined ? { scheduler: options.scheduler } : {}),
    registerScheduleStatusTool: true,
    ...(options.getHealthStatus !== undefined ? { getHealthStatus: options.getHealthStatus } : {}),
    ...(options.logger !== undefined ? { logger: options.logger } : {}),
  });
}
