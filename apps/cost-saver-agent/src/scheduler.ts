import type { Logger } from 'pino';
import {
  createAgentScheduler,
  createBotDmDeliveryChannel,
  createBotGroupDeliveryChannel,
  createDashboardDeliveryChannel,
  createDeliveryDispatcher,
  createIcsExportDeliveryChannel,
  createMcpPullDeliveryChannel,
  defineSchedule,
  DeliveryChannelKindSchema,
  fitWhatsAppText,
  WEEKDAYS,
  type AccountRole,
  type AgentScheduler,
  type AgentStore,
  type DashboardDeliveryChannel,
  type DeliveryChannel,
  type DeliveryChannelResult,
  type DeliveryDispatcher,
  type DeliveryDispatchSummary,
  type DeliveryEvent,
  type IcsExportDeliveryChannel,
  type McpPullDeliveryChannel,
  type OutboxTokenRole,
  type ScheduleDefinition,
  type ScheduleRenderOutput,
  type Weekday,
} from '@whatsapp-agents/sdk';
import { z } from 'zod';
import { assertNoSensitiveData } from './sensitive-data-guard.js';
import {
  diffIsoDatesDays,
  formatLocalIsoDate,
  IsoDateSchema,
  normalizeProviderSlug,
  type BillcutterStore,
  type BillVerification,
  type Opportunity,
  type SavingsCase,
  type SavingsReport,
  type SavingsReportAmount,
  type ServiceProfile,
} from './store.js';

export const DEFAULT_AGENT_ID = 'billcutter';
export const DEFAULT_RENEWAL_LEAD_DAYS = 15;
export const DEFAULT_DAILY_SCHEDULE_TTL_MS = 12 * 60 * 60 * 1000;
export const DEFAULT_WEEKLY_SCHEDULE_TTL_MS = 24 * 60 * 60 * 1000;
export const BILLCUTTER_ICS_PROD_ID = '-//billcutter//cost-saver-agent//EN';
export const BILLCUTTER_ICS_UID_DOMAIN = 'billcutter.local';
export const BILLCUTTER_ICS_CALENDAR_NAME = 'Billcutter Reminders';

export const SCHEDULE_ID_RENEWAL_REMINDERS = 'renewal-reminders' as const;
export const SCHEDULE_ID_VERIFICATION_ALERTS = 'verification-alerts' as const;
export const SCHEDULE_ID_WEEKLY_PROMO_DIGEST = 'weekly-promo-digest' as const;

export const DeliveryChannelResultSchema = z.strictObject({
  channelId: z.string().min(1),
  kind: DeliveryChannelKindSchema,
  status: z.enum(['dispatched', 'deduplicated', 'skipped', 'error']),
  idempotencyKey: z.string().min(1).optional(),
  referenceId: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
});

export interface BillcutterWhatsAppSinkConfig {
  readonly id?: string;
  readonly mode?: 'bot-group' | 'bot-dm';
  readonly accountId: string;
  readonly aliasId: string;
  readonly accountRole?: AccountRole;
  readonly allowPersonalRecurringOverride?: boolean;
  readonly tokenRole?: OutboxTokenRole;
  readonly maxTextLength?: number;
}

export interface BillcutterIcsSinkConfig {
  readonly enabled?: boolean;
  readonly id?: string;
  readonly outputPath?: string;
  readonly prodId?: string;
  readonly calendarName?: string;
  readonly uidDomain?: string;
}

export interface BillcutterNotificationSinksConfig {
  readonly agentId?: string;
  readonly store: AgentStore;
  readonly enableMcpPull?: boolean;
  readonly enableDashboard?: boolean;
  readonly ics?: BillcutterIcsSinkConfig;
  readonly whatsapp?: BillcutterWhatsAppSinkConfig;
  readonly extraChannels?: readonly DeliveryChannel[];
  readonly failFast?: boolean;
  readonly nowMs?: () => number;
}

export interface BillcutterNotificationSinks {
  readonly dispatcher: DeliveryDispatcher;
  readonly mcpPull: McpPullDeliveryChannel | null;
  readonly dashboard: DashboardDeliveryChannel | null;
  readonly icsExport: IcsExportDeliveryChannel | null;
  readonly whatsappChannel: DeliveryChannel | null;
  readonly whatsappConfig: BillcutterWhatsAppSinkConfig | null;
}

export interface BillcutterScheduleConfig {
  readonly agentId?: string;
  readonly timezone?: string;
  readonly renewalLeadDays?: number;
  readonly renewalHour?: number;
  readonly renewalMinute?: number;
  readonly renewalTtlMs?: number;
  readonly verificationHour?: number;
  readonly verificationMinute?: number;
  readonly verificationTtlMs?: number;
  readonly digestDays?: readonly Weekday[];
  readonly digestHour?: number;
  readonly digestMinute?: number;
  readonly digestTtlMs?: number;
  readonly tickIntervalMs?: number;
  readonly nowMs?: () => number;
  readonly logger?: Logger;
}

export interface DispatchDigestOptions {
  readonly eventId?: string;
  readonly asOfDate?: string;
  readonly timezone?: string;
  readonly renewalLeadDays?: number;
  readonly providerSlug?: string;
  readonly note?: string;
  readonly nowMs?: number;
}

export interface DispatchDigestResult {
  readonly event: DeliveryEvent;
  readonly summary: DeliveryDispatchSummary;
  readonly asOfDate: string;
  readonly upcomingRenewalsCount: number;
  readonly overdueVerificationsCount: number;
  readonly matchedOpportunitiesCount: number;
}

// SIX ISO 4217 List One (2026-09-17). Keep two decimals for codes without a defined scale.
const CURRENCY_DECIMALS = new Map<string, number>([
  ['BIF', 0], ['CLP', 0], ['DJF', 0], ['GNF', 0], ['ISK', 0], ['JPY', 0],
  ['KMF', 0], ['KRW', 0], ['PYG', 0], ['RWF', 0], ['UGX', 0], ['UYI', 0],
  ['VND', 0], ['VUV', 0], ['XAF', 0], ['XOF', 0], ['XPF', 0],
  ['BHD', 3], ['IQD', 3], ['JOD', 3], ['KWD', 3], ['LYD', 3], ['OMR', 3], ['TND', 3],
  ['CLF', 4], ['UYW', 4],
]);

export function formatMinorAmount(minor: number, currency: string): string {
  const code = currency.toUpperCase();
  const decimals = CURRENCY_DECIMALS.get(code) ?? 2;
  const digits = String(Math.abs(minor)).padStart(decimals + 1, '0');
  const major = decimals === 0 ? digits : `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
  return `${code} ${minor < 0 ? '-' : ''}${major}`;
}

function formatSavingsReportAmount(amount: SavingsReportAmount, currency: string): string {
  return typeof amount === 'number' ? formatMinorAmount(amount, currency) : `${currency} ${amount} minor units`;
}

export function renderSavingsReportLines(report: SavingsReport): string[] {
  if (report.evidenceCount === 0) {
    return ['Realized savings: no billing evidence recorded.'];
  }

  const realized = report.byCurrency.map((entry) =>
    formatSavingsReportAmount(entry.realizedSavingsMinor, entry.currency),
  );
  const lines = [`Realized savings: ${realized.join(' | ')}`];
  const monthly = report.byCurrency
    .filter((entry) => entry.projectedMonthlySavingsMinor !== 0)
    .map((entry) => `${formatSavingsReportAmount(entry.projectedMonthlySavingsMinor, entry.currency)}/mo`);
  const annual = report.byCurrency
    .filter((entry) => entry.projectedAnnualizedSavingsMinor !== 0)
    .map((entry) => `${formatSavingsReportAmount(entry.projectedAnnualizedSavingsMinor, entry.currency)}/yr`);
  if (monthly.length > 0) {
    lines.push(`Projected monthly savings: ${monthly.join(' | ')}`);
  }
  lines.push(annual.length > 0
    ? `Projected annualized savings: ${annual.join(' | ')}`
    : 'Active savings projection: none.');
  if (report.conflictCount > 0 || report.incompleteCount > 0) {
    lines.push(`Billing evidence requiring review: ${report.conflictCount} conflicting | ${report.incompleteCount} incomplete`);
  }
  return lines;
}

/**
 * Builds the configured Notification Sinks (`bot-group` / `bot-dm`, `mcp-pull`,
 * `dashboard`, `ics-export`) and wraps them in an SDK `DeliveryDispatcher`.
 *
 * Enforces the `bot` vs `personal` role policy fail-closed via the SDK's
 * `createBotGroupDeliveryChannel` / `createBotDmDeliveryChannel`.
 */
export function createBillcutterNotificationSinks(
  config: BillcutterNotificationSinksConfig,
): BillcutterNotificationSinks {
  const agentId = (config.agentId ?? DEFAULT_AGENT_ID).trim();
  const channels: DeliveryChannel[] = [];

  let whatsappChannel: DeliveryChannel | null = null;
  const whatsappConfig = config.whatsapp ?? null;
  if (whatsappConfig !== null) {
    const channelOpts = {
      ...(whatsappConfig.id !== undefined ? { id: whatsappConfig.id } : {}),
      agentId,
      store: config.store,
      accountId: whatsappConfig.accountId,
      aliasId: whatsappConfig.aliasId,
      ...(whatsappConfig.accountRole !== undefined
        ? { accountRole: whatsappConfig.accountRole }
        : {}),
      ...(whatsappConfig.allowPersonalRecurringOverride !== undefined
        ? { allowPersonalRecurringOverride: whatsappConfig.allowPersonalRecurringOverride }
        : {}),
      ...(whatsappConfig.tokenRole !== undefined ? { tokenRole: whatsappConfig.tokenRole } : {}),
      ...(whatsappConfig.maxTextLength !== undefined
        ? { maxTextLength: whatsappConfig.maxTextLength }
        : {}),
    };
    whatsappChannel =
      whatsappConfig.mode === 'bot-dm'
        ? createBotDmDeliveryChannel(channelOpts)
        : createBotGroupDeliveryChannel(channelOpts);
    channels.push(whatsappChannel);
  }

  let mcpPull: McpPullDeliveryChannel | null = null;
  if (config.enableMcpPull !== false) {
    mcpPull = createMcpPullDeliveryChannel({ id: 'mcp-pull', store: config.store });
    channels.push(mcpPull);
  }

  let dashboard: DashboardDeliveryChannel | null = null;
  if (config.enableDashboard !== false) {
    dashboard = createDashboardDeliveryChannel({ id: 'dashboard', store: config.store });
    channels.push(dashboard);
  }

  let icsExport: IcsExportDeliveryChannel | null = null;
  const icsEnabled = config.ics?.enabled ?? true;
  if (icsEnabled) {
    icsExport = createIcsExportDeliveryChannel({
      id: config.ics?.id ?? 'ics-export',
      agentId,
      store: config.store,
      ...(config.ics?.outputPath !== undefined ? { outputPath: config.ics.outputPath } : {}),
      prodId: config.ics?.prodId ?? BILLCUTTER_ICS_PROD_ID,
      calendarName: config.ics?.calendarName ?? BILLCUTTER_ICS_CALENDAR_NAME,
      uidDomain: config.ics?.uidDomain ?? BILLCUTTER_ICS_UID_DOMAIN,
    });
    channels.push(icsExport);
  }

  if (config.extraChannels !== undefined) {
    for (const extra of config.extraChannels) {
      channels.push(extra);
    }
  }

  const dispatcher = createDeliveryDispatcher({
    channels,
    ...(config.failFast !== undefined ? { failFast: config.failFast } : {}),
    ...(config.nowMs !== undefined ? { nowMs: config.nowMs } : {}),
  });

  return {
    dispatcher,
    mcpPull,
    dashboard,
    icsExport,
    whatsappChannel,
    whatsappConfig,
  };
}

function buildRenewalEvent(
  profile: ServiceProfile,
  discountExpiresOn: string,
  daysRemaining: number,
  nowMs: number,
): DeliveryEvent {
  const currentPrice = formatMinorAmount(profile.currentMonthlyMinor, profile.currency);
  const baselinePrice = formatMinorAmount(profile.baselineMonthlyMinor, profile.currency);
  const title = `Renewal reminder: ${profile.providerSlug} (${profile.planLabel}) expires ${discountExpiresOn}`;
  const body = fitWhatsAppText(
    [
      `Provider: ${profile.providerSlug} (${profile.planLabel})`,
      `Current monthly price: ${currentPrice} (baseline ${baselinePrice}, active discount ${profile.activeDiscountPct}%)`,
      `Discount expires on: ${discountExpiresOn} (${daysRemaining === 0 ? 'today' : `in ${daysRemaining} day(s)`})`,
      `Next step: send /renew ${profile.providerSlug} or run billcutter-negotiate in your AI client.`,
    ].join('\n'),
  );

  return {
    eventId: `renewal:${profile.id}:${discountExpiresOn}`,
    eventType: 'renewal_reminder',
    title,
    body,
    occurredAtMs: nowMs,
    allDayDate: discountExpiresOn,
    location: profile.providerSlug,
    metadata: {
      profileId: profile.id,
      providerSlug: profile.providerSlug,
      planLabel: profile.planLabel,
      discountExpiresOn,
      daysRemaining,
      currentMonthlyMinor: profile.currentMonthlyMinor,
      baselineMonthlyMinor: profile.baselineMonthlyMinor,
      currency: profile.currency,
    },
  };
}

function buildVerificationEvent(
  verification: BillVerification,
  parentCase: SavingsCase | null,
  profile: ServiceProfile | null,
  nowMs: number,
): DeliveryEvent {
  const providerSlug = parentCase?.providerSlug ?? 'unknown';
  const currency = profile?.currency ?? 'USD';
  const expectedAmount = formatMinorAmount(verification.expectedAmountMinor, currency);
  const ticketRef = parentCase?.ticketRef ?? 'none';

  const title = `Bill verification due: ${providerSlug} (case ${verification.caseId})`;
  const body = fitWhatsAppText(
    [
      `Case ID: ${verification.caseId}`,
      `Verification ID: ${verification.id}`,
      `Provider: ${providerSlug}`,
      `Promised expected amount: ${expectedAmount}`,
      `Expected check date: ${verification.expectedCheckDate}`,
      `Ticket ref: ${ticketRef}`,
      `Next step: inspect the latest bill and run billcutter-verify to confirm savings or open a billing claim.`,
    ].join('\n'),
  );

  return {
    eventId: `verification:${verification.id}:${verification.expectedCheckDate}`,
    eventType: 'verification_alert',
    title,
    body,
    occurredAtMs: nowMs,
    allDayDate: verification.expectedCheckDate,
    location: providerSlug,
    metadata: {
      verificationId: verification.id,
      caseId: verification.caseId,
      providerSlug,
      expectedCheckDate: verification.expectedCheckDate,
      expectedAmountMinor: verification.expectedAmountMinor,
      currency,
      ticketRef: parentCase?.ticketRef ?? null,
    },
  };
}

function buildWeeklyPromoDigestEvent(
  slotIso: string,
  asOfDate: string,
  matchedOpportunities: readonly Opportunity[],
  nowMs: number,
): DeliveryEvent {
  const lines: string[] = [
    `Matched ${matchedOpportunities.length} active opportunity(ies) for your tracked services as of ${asOfDate}:`,
  ];
  for (const opp of matchedOpportunities.slice(0, 15)) {
    const validPart = opp.validUntil !== null ? ` (until ${opp.validUntil})` : '';
    lines.push(`- [${opp.providerSlug}] ${opp.title.text} [${opp.benefitType}]${validPart}`);
  }
  if (matchedOpportunities.length > 15) {
    lines.push(`...and ${matchedOpportunities.length - 15} more. Run billcutter_opportunity_list for full details.`);
  }
  lines.push('Review opportunities and run billcutter-negotiate when ready.');

  return {
    eventId: `weekly-digest:${slotIso}`,
    eventType: 'weekly_promo_digest',
    title: `Weekly Billcutter promo digest (${asOfDate})`,
    body: fitWhatsAppText(lines.join('\n')),
    occurredAtMs: nowMs,
    allDayDate: asOfDate,
    metadata: {
      slotIso,
      asOfDate,
      matchedCount: matchedOpportunities.length,
      opportunityIds: matchedOpportunities.map((o) => o.id),
    },
  };
}

interface DispatchedWaRecord {
  readonly idempotencyKey: string;
  readonly text: string;
}

function isPromiseLike(value: unknown): value is PromiseLike<DeliveryChannelResult> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * Synchronously delivers deterministic schedule events to all configured Notification Sinks
 * inside the scheduler transaction. If a WhatsApp sink dispatched at least one new outbox row,
 * returns its first idempotency key so `createAgentScheduler` records `queued` without duplicating
 * the outbox row (`INSERT OR IGNORE` on the identical `idem_key`).
 */
function deliverScheduleEventsToSinks(
  sinks: BillcutterNotificationSinks,
  events: readonly DeliveryEvent[],
  nowMs: number,
  logger?: Logger,
): ScheduleRenderOutput | null {
  let firstDispatchedWa: DispatchedWaRecord | null = null;

  for (const event of events) {
    for (const channel of sinks.dispatcher.channels) {
      const outcome = channel.deliver(event, nowMs);
      if (isPromiseLike(outcome)) {
        void Promise.resolve(outcome).catch((err: unknown) => {
          logger?.error(
            {
              event: 'billcutter_async_sink_error',
              channelId: channel.id,
              eventId: event.eventId,
              error: err instanceof Error ? err.message : String(err),
            },
            'Async notification sink failed during scheduled delivery',
          );
        });
        continue;
      }

      if (
        sinks.whatsappChannel !== null &&
        channel.id === sinks.whatsappChannel.id &&
        outcome.status === 'dispatched' &&
        outcome.idempotencyKey !== undefined &&
        firstDispatchedWa === null
      ) {
        firstDispatchedWa = {
          idempotencyKey: outcome.idempotencyKey,
          text: fitWhatsAppText(`${event.title}\n\n${event.body}`, sinks.whatsappConfig?.maxTextLength),
        };
      }
    }
  }

  if (firstDispatchedWa !== null && sinks.whatsappConfig !== null) {
    return {
      accountId: sinks.whatsappConfig.accountId,
      aliasId: sinks.whatsappConfig.aliasId,
      text: firstDispatchedWa.text,
      idemKeyOverride: firstDispatchedWa.idempotencyKey,
    };
  }

  return null;
}

/**
 * Creates the 3 deterministic, zero-LLM-token IANA schedule definitions for Billcutter:
 * 1. `renewal-reminders` (daily)
 * 2. `verification-alerts` (daily)
 * 3. `weekly-promo-digest` (weekly)
 */
export function createBillcutterSchedules(
  store: BillcutterStore,
  sinks: BillcutterNotificationSinks,
  config?: BillcutterScheduleConfig,
): readonly ScheduleDefinition[] {
  const timezone = config?.timezone ?? 'UTC';
  const renewalLeadDays = Math.max(0, Math.trunc(config?.renewalLeadDays ?? DEFAULT_RENEWAL_LEAD_DAYS));
  const renewalHour = config?.renewalHour ?? 9;
  const renewalMinute = config?.renewalMinute ?? 0;
  const renewalTtlMs = config?.renewalTtlMs ?? DEFAULT_DAILY_SCHEDULE_TTL_MS;

  const verificationHour = config?.verificationHour ?? 9;
  const verificationMinute = config?.verificationMinute ?? 0;
  const verificationTtlMs = config?.verificationTtlMs ?? DEFAULT_DAILY_SCHEDULE_TTL_MS;

  const digestDays: readonly Weekday[] = config?.digestDays ?? ['Mon'];
  const digestHour = config?.digestHour ?? 9;
  const digestMinute = config?.digestMinute ?? 0;
  const digestTtlMs = config?.digestTtlMs ?? DEFAULT_WEEKLY_SCHEDULE_TTL_MS;

  const renewalSchedule = defineSchedule({
    id: SCHEDULE_ID_RENEWAL_REMINDERS,
    spec: {
      days: WEEKDAYS,
      hour: renewalHour,
      minute: renewalMinute,
      tz: timezone,
    },
    ttlMs: renewalTtlMs,
    tokenRole: sinks.whatsappConfig?.tokenRole ?? 'proactive_send_only',
    render: (ctx) => {
      const todayLocal = formatLocalIsoDate(ctx.nowMs, timezone);
      const profiles = store.listProfiles({ limit: 500 });
      const events: DeliveryEvent[] = [];

      for (const profile of profiles) {
        if (profile.discountExpiresOn === null) {
          continue;
        }
        const daysRemaining = diffIsoDatesDays(todayLocal, profile.discountExpiresOn);
        if (daysRemaining >= 0 && daysRemaining <= renewalLeadDays) {
          events.push(buildRenewalEvent(profile, profile.discountExpiresOn, daysRemaining, ctx.nowMs));
        }
      }

      if (events.length === 0) {
        return null;
      }

      return deliverScheduleEventsToSinks(sinks, events, ctx.nowMs, config?.logger);
    },
  });

  const verificationSchedule = defineSchedule({
    id: SCHEDULE_ID_VERIFICATION_ALERTS,
    spec: {
      days: WEEKDAYS,
      hour: verificationHour,
      minute: verificationMinute,
      tz: timezone,
    },
    ttlMs: verificationTtlMs,
    tokenRole: sinks.whatsappConfig?.tokenRole ?? 'proactive_send_only',
    render: (ctx) => {
      const todayLocal = formatLocalIsoDate(ctx.nowMs, timezone);
      const dueVerifications = store.listVerifications({
        status: 'pending',
        dueOnOrBefore: todayLocal,
        limit: 500,
      });

      if (dueVerifications.length === 0) {
        return null;
      }

      const events: DeliveryEvent[] = dueVerifications.map((ver) => {
        const parentCase = store.getCaseById(ver.caseId);
        const profile =
          parentCase?.profileId !== null && parentCase !== null
            ? store.getProfileById(parentCase.profileId)
            : null;
        return buildVerificationEvent(ver, parentCase, profile, ctx.nowMs);
      });

      return deliverScheduleEventsToSinks(sinks, events, ctx.nowMs, config?.logger);
    },
  });

  const weeklyDigestSchedule = defineSchedule({
    id: SCHEDULE_ID_WEEKLY_PROMO_DIGEST,
    spec: {
      days: digestDays,
      hour: digestHour,
      minute: digestMinute,
      tz: timezone,
    },
    ttlMs: digestTtlMs,
    tokenRole: sinks.whatsappConfig?.tokenRole ?? 'proactive_send_only',
    render: (ctx) => {
      const todayLocal = formatLocalIsoDate(ctx.nowMs, timezone);
      const profiles = store.listProfiles({ limit: 500 });
      const trackedProviders = new Set(profiles.map((p) => p.providerSlug));
      if (trackedProviders.size === 0) {
        return null;
      }

      const activeOpportunities = store.listOpportunities({
        activeOnly: true,
        asOfDate: todayLocal,
        limit: 500,
      });
      const matched = activeOpportunities.filter((opp) => trackedProviders.has(opp.providerSlug));
      if (matched.length === 0) {
        return null;
      }

      const event = buildWeeklyPromoDigestEvent(ctx.slotIso, todayLocal, matched, ctx.nowMs);
      return deliverScheduleEventsToSinks(sinks, [event], ctx.nowMs, config?.logger);
    },
  });

  return Object.freeze([renewalSchedule, verificationSchedule, weeklyDigestSchedule]);
}

export function createBillcutterScheduler(
  store: BillcutterStore,
  sinks: BillcutterNotificationSinks,
  config?: BillcutterScheduleConfig,
): AgentScheduler {
  const schedules = createBillcutterSchedules(store, sinks, config);
  return createAgentScheduler({
    agentId: config?.agentId ?? DEFAULT_AGENT_ID,
    store: store.agentStore,
    schedules,
    ...(config?.tickIntervalMs !== undefined ? { tickIntervalMs: config.tickIntervalMs } : {}),
    ...(config?.nowMs !== undefined ? { nowMs: config.nowMs } : {}),
    ...(config?.logger !== undefined ? { logger: config.logger } : {}),
  });
}

/**
 * Generates and dispatches a bounded on-demand savings/promo/expiry digest
 * via the configured `DeliveryDispatcher` (used by `billcutter_digest_enqueue`
 * and `billcutter-cli digest`).
 */
export async function dispatchConfiguredDigest(
  store: BillcutterStore,
  dispatcher: DeliveryDispatcher,
  options?: DispatchDigestOptions,
): Promise<DispatchDigestResult> {
  if (options !== undefined) {
    assertNoSensitiveData(options, 'digest');
  }

  const now = options?.nowMs ?? Date.now();
  const timezone = options?.timezone ?? 'UTC';
  const asOfDate =
    options?.asOfDate !== undefined
      ? IsoDateSchema.parse(options.asOfDate)
      : formatLocalIsoDate(now, timezone);
  const renewalLeadDays = Math.max(
    0,
    Math.trunc(options?.renewalLeadDays ?? DEFAULT_RENEWAL_LEAD_DAYS),
  );
  const providerFilter =
    options?.providerSlug !== undefined ? normalizeProviderSlug(options.providerSlug) : undefined;

  const profiles = store.listProfiles(
    providerFilter !== undefined ? { providerSlug: providerFilter, limit: 500 } : { limit: 500 },
  );
  const trackedProviders = new Set(profiles.map((p) => p.providerSlug));

  const upcomingRenewals = profiles.filter((p) => {
    if (p.discountExpiresOn === null) {
      return false;
    }
    const delta = diffIsoDatesDays(asOfDate, p.discountExpiresOn);
    return delta >= 0 && delta <= renewalLeadDays;
  });

  const overdueVerifications = store
    .listVerifications({ status: 'pending', dueOnOrBefore: asOfDate, limit: 500 })
    .filter((ver) => {
      if (providerFilter === undefined) {
        return true;
      }
      const c = store.getCaseById(ver.caseId);
      return c?.providerSlug === providerFilter;
    });

  const activeOpportunities = store.listOpportunities({
    ...(providerFilter !== undefined ? { providerSlug: providerFilter } : {}),
    activeOnly: true,
    asOfDate,
    limit: 500,
  });
  const matchedOpportunities =
    providerFilter !== undefined
      ? activeOpportunities
      : trackedProviders.size > 0
        ? activeOpportunities.filter((opp) => trackedProviders.has(opp.providerSlug))
        : activeOpportunities;

  const savingsSummary = store.getSavingsSummary();
  const savingsReport = store.getSavingsReport({ asOfDate, providerSlug: providerFilter });

  const lines: string[] = [
    `Billcutter Digest (${asOfDate})${providerFilter !== undefined ? ` — ${providerFilter}` : ''}`,
    `Tracked profiles: ${profiles.length} | Open cases overall: ${savingsSummary.openCaseCount} | Pending verifications due: ${overdueVerifications.length}`,
    ...renderSavingsReportLines(savingsReport),
  ];

  if (upcomingRenewals.length > 0) {
    lines.push(`Upcoming renewals (<= ${renewalLeadDays}d):`);
    for (const p of upcomingRenewals.slice(0, 10)) {
      lines.push(
        `- ${p.providerSlug} (${p.planLabel}): ${formatMinorAmount(p.currentMonthlyMinor, p.currency)}/mo expires ${p.discountExpiresOn ?? ''}`,
      );
    }
  }

  if (overdueVerifications.length > 0) {
    lines.push(`Bill verifications due:`);
    for (const ver of overdueVerifications.slice(0, 10)) {
      const parentCase = store.getCaseById(ver.caseId);
      const profile =
        parentCase?.profileId !== null && parentCase !== null
          ? store.getProfileById(parentCase.profileId)
          : null;
      const provider = parentCase?.providerSlug ?? 'unknown';
      const currency = profile?.currency ?? 'USD';
      lines.push(
        `- ${provider} (case ${ver.caseId}): expected ${formatMinorAmount(ver.expectedAmountMinor, currency)} by ${ver.expectedCheckDate}`,
      );
    }
  }

  if (matchedOpportunities.length > 0) {
    lines.push(`Active matched opportunities (${matchedOpportunities.length}):`);
    for (const opp of matchedOpportunities.slice(0, 10)) {
      const untilPart = opp.validUntil !== null ? ` until ${opp.validUntil}` : '';
      lines.push(`- [${opp.providerSlug}] ${opp.title.text} (${opp.benefitType}${untilPart})`);
    }
  }

  if (options?.note !== undefined && options.note.trim().length > 0) {
    lines.push(`Note: ${options.note.trim()}`);
  }

  const eventId =
    options?.eventId?.trim() ??
    `digest:${asOfDate}${providerFilter !== undefined ? `:${providerFilter}` : ''}`;

  const event: DeliveryEvent = {
    eventId,
    eventType: 'savings_digest',
    title: `Billcutter savings digest (${asOfDate})`,
    body: fitWhatsAppText(lines.join('\n')),
    occurredAtMs: now,
    allDayDate: asOfDate,
    ...(providerFilter !== undefined ? { location: providerFilter } : {}),
    metadata: {
      asOfDate,
      providerFilter: providerFilter ?? null,
      upcomingRenewalsCount: upcomingRenewals.length,
      overdueVerificationsCount: overdueVerifications.length,
      matchedOpportunitiesCount: matchedOpportunities.length,
      openCaseCount: savingsSummary.openCaseCount,
      verifiedMonthlySavingsMinor: savingsSummary.verifiedMonthlySavingsMinor,
    },
  };

  const summary = await dispatcher.dispatch(event, now);

  return {
    event,
    summary,
    asOfDate,
    upcomingRenewalsCount: upcomingRenewals.length,
    overdueVerificationsCount: overdueVerifications.length,
    matchedOpportunitiesCount: matchedOpportunities.length,
  };
}
