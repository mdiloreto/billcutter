import type { Logger } from 'pino';
import {
  DEFAULT_STALENESS_TTL_MS,
  fitWhatsAppText,
  isAgentSdkError,
  verifyHumanDeviceOrigin,
  type PullMessageContext,
  type PullMessageOutcome,
} from '@whatsapp-agents/sdk';
import { DEFAULT_RENEWAL_LEAD_DAYS, formatMinorAmount } from './scheduler.js';
import { isSensitiveDataForbiddenError, scanSensitiveData } from './sensitive-data-guard.js';
import {
  diffIsoDatesDays,
  formatLocalIsoDate,
  normalizeProviderSlug,
  type BillcutterStore,
} from './store.js';

export const DEFAULT_COMMAND_MAX_AGE_MS = DEFAULT_STALENESS_TTL_MS;

export interface BillcutterCommandHandlerOptions {
  readonly store: BillcutterStore;
  readonly allowedParticipantAliasIds: readonly string[];
  readonly allowedAliasIds?: readonly string[];
  readonly timezone?: string;
  readonly renewalLeadDays?: number;
  readonly maxAgeMs?: number;
  readonly maxReplyLength?: number;
  readonly nowMs?: () => number;
  readonly logger?: Logger;
}

function buildHelpText(): string {
  return [
    'Billcutter commands:',
    '- /status — Tracked profiles, upcoming expiries, open cases, pending verifications, and verified savings.',
    '- /promos [provider] — Active opportunities matching tracked services (or filtered by provider).',
    '- /renew <provider> [--profile <id>] — Create a planned negotiation case ready for billcutter-negotiate (never contacts providers autonomously).',
    '- /help — Show this command list.',
  ].join('\n');
}

function buildStatusText(
  store: BillcutterStore,
  todayLocal: string,
  renewalLeadDays: number,
  maxReplyLength?: number,
): string {
  const summary = store.getSavingsSummary();
  const profiles = store.listProfiles({ limit: 500 });
  const upcomingRenewals = profiles.filter((profile) => {
    if (profile.discountExpiresOn === null) {
      return false;
    }
    const daysRemaining = diffIsoDatesDays(todayLocal, profile.discountExpiresOn);
    return daysRemaining >= 0 && daysRemaining <= renewalLeadDays;
  });
  const dueVerifications = store.listVerifications({
    status: 'pending',
    dueOnOrBefore: todayLocal,
    limit: 500,
  });

  const lines: string[] = [
    `Billcutter Status (${todayLocal})`,
    `Profiles: ${summary.profileCount} | Upcoming expiries (<=${renewalLeadDays}d): ${upcomingRenewals.length}`,
    `Open cases: ${summary.openCaseCount} | Verified cases: ${summary.verifiedCaseCount}`,
    `Pending verifications: ${summary.pendingVerificationCount} (due now: ${dueVerifications.length}) | Discrepancies: ${summary.discrepancyCount}`,
  ];

  if (summary.byCurrency.length > 0) {
    const savingsParts = summary.byCurrency.map(
      (entry) =>
        `${formatMinorAmount(entry.verifiedMonthlySavingsMinor, entry.currency)}/mo (12-month run rate: ${formatMinorAmount(entry.verifiedAnnualizedSavingsMinor, entry.currency)})`,
    );
    lines.push(`Verified monthly savings: ${savingsParts.join('; ')}`);
  } else {
    lines.push('Verified savings: none recorded yet.');
  }

  if (upcomingRenewals.length > 0) {
    lines.push('Expiring soon:');
    for (const profile of upcomingRenewals.slice(0, 5)) {
      lines.push(
        `- ${profile.providerSlug} (${profile.planLabel}): ${formatMinorAmount(profile.currentMonthlyMinor, profile.currency)}/mo expires ${profile.discountExpiresOn ?? ''}`,
      );
    }
  }

  return fitWhatsAppText(lines.join('\n'), maxReplyLength);
}

function buildPromosText(
  store: BillcutterStore,
  todayLocal: string,
  providerArg: string,
  maxReplyLength?: number,
): string {
  let providerSlug: string | undefined;
  if (providerArg.length > 0) {
    const scan = scanSensitiveData(providerArg, 'command_promos_provider');
    if (!scan.ok) {
      return 'Refused: sensitive credential or payment data is not permitted in commands.';
    }
    try {
      providerSlug = normalizeProviderSlug(providerArg);
    } catch (err) {
      if (isAgentSdkError(err)) {
        return 'Usage: /promos [provider] (provider must contain letters or digits).';
      }
      throw err;
    }
  }

  const activeOpportunities = store.listOpportunities({
    ...(providerSlug !== undefined ? { providerSlug } : {}),
    activeOnly: true,
    asOfDate: todayLocal,
    limit: 500,
  });

  let matched = activeOpportunities;
  let scopeLabel: string;
  if (providerSlug !== undefined) {
    scopeLabel = `provider "${providerSlug}"`;
  } else {
    const trackedProviders = new Set(store.listProfiles({ limit: 500 }).map((p) => p.providerSlug));
    if (trackedProviders.size > 0) {
      matched = activeOpportunities.filter((opp) => trackedProviders.has(opp.providerSlug));
      scopeLabel = 'your tracked profiles';
    } else {
      scopeLabel = 'all tracked opportunities';
    }
  }

  if (matched.length === 0) {
    return fitWhatsAppText(
      `No active promotions found for ${scopeLabel} as of ${todayLocal}.`,
      maxReplyLength,
    );
  }

  const lines: string[] = [
    `Active promotions for ${scopeLabel} (${matched.length} found, as of ${todayLocal}):`,
  ];
  for (const opp of matched.slice(0, 10)) {
    const validPart = opp.validUntil !== null ? ` until ${opp.validUntil}` : '';
    lines.push(`- [${opp.providerSlug}] ${opp.title.text} (${opp.benefitType}${validPart})`);
  }
  if (matched.length > 10) {
    lines.push(`...and ${matched.length - 10} more. Inspect via billcutter_opportunity_list.`);
  }

  return fitWhatsAppText(lines.join('\n'), maxReplyLength);
}

function handleRenewCommand(
  store: BillcutterStore,
  providerArg: string,
  maxReplyLength?: number,
): string {
  const usage = 'Usage: /renew <provider> [--profile <id>]';
  const selection = /(?:^|\s+)--profile(?:\s+|=|$)/.exec(providerArg);
  const provider = providerArg.slice(0, selection?.index);
  const profileId = selection ? providerArg.slice(selection.index + selection[0].length).trim() : undefined;
  if (!provider || /(?:^|\s)-/.test(provider) || profileId === '') {
    return usage;
  }

  const scan = scanSensitiveData(providerArg, 'command_renew_provider');
  if (!scan.ok) {
    return 'Refused: sensitive credential or payment data is not permitted in commands.';
  }

  let providerSlug: string;
  try {
    providerSlug = normalizeProviderSlug(provider);
  } catch (err) {
    if (isAgentSdkError(err)) {
      return 'Usage: /renew <provider> (provider must contain letters or digits).';
    }
    throw err;
  }

  const matchingProfiles = profileId === undefined ? store.listProfiles({ providerSlug, limit: 10 }) : [];
  const matchedProfile = profileId === undefined ? (matchingProfiles[0] ?? null) : store.getProfileById(profileId);
  if (profileId !== undefined && matchedProfile?.providerSlug !== providerSlug) {
    return 'No matching profile for this provider.';
  }
  if (matchingProfiles.length > 1) {
    return fitWhatsAppText([
      `Multiple profiles match ${providerSlug}. Use /renew ${providerSlug} --profile <id>. More IDs are available in billcutter_profile_list.`,
      ...matchingProfiles.map((profile) => `- ${profile.planLabel}: ${profile.id}`),
    ].join('\n'), maxReplyLength);
  }

  try {
    const { savingsCase } = store.upsertCase({
      profileId: matchedProfile?.id ?? null,
      kind: 'negotiation',
      providerSlug,
      channel: 'whatsapp',
      status: 'planned',
      terms:
        matchedProfile !== null
          ? `Renewal negotiation planned via /renew for ${matchedProfile.planLabel} (current ${formatMinorAmount(matchedProfile.currentMonthlyMinor, matchedProfile.currency)}/mo). Ready for billcutter-negotiate.`
          : `Renewal negotiation planned via /renew for ${providerSlug}. Ready for billcutter-negotiate.`,
    });

    const profileSummary =
      matchedProfile !== null
        ? `Linked profile: ${matchedProfile.planLabel} (${formatMinorAmount(matchedProfile.currentMonthlyMinor, matchedProfile.currency)}/mo, expires ${matchedProfile.discountExpiresOn ?? 'n/a'}).`
        : 'No matching service profile registered yet (case created without profile link).';

    return fitWhatsAppText(
      [
        `Planned renewal case created: ${savingsCase.id}`,
        `Provider: ${savingsCase.providerSlug} | Kind: ${savingsCase.kind} | Status: ${savingsCase.status}`,
        profileSummary,
        'No provider message was sent. Open your AI client and run billcutter-negotiate when ready.',
      ].join('\n'),
      maxReplyLength,
    );
  } catch (err) {
    if (isSensitiveDataForbiddenError(err)) {
      return 'Refused: sensitive credential or payment data is not permitted.';
    }
    throw err;
  }
}

/**
 * Creates a WhatsApp pull-loop message handler for Billcutter owner commands
 * (`/status`, `/promos [provider]`, `/renew <provider> [--profile <id>]`, `/help`).
 *
 * Strictly enforces `verifyHumanDeviceOrigin` (`origin === 'device'`, inbound,
 * allowlisted `participantAliasId`, fresh timestamp) before parsing or mutating state.
 */
export function createBillcutterCommandHandler(
  options: BillcutterCommandHandlerOptions,
): (ctx: PullMessageContext) => PullMessageOutcome {
  const timezone = options.timezone ?? 'UTC';
  const renewalLeadDays = Math.max(
    0,
    Math.trunc(options.renewalLeadDays ?? DEFAULT_RENEWAL_LEAD_DAYS),
  );
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_COMMAND_MAX_AGE_MS;
  const nowMs = options.nowMs ?? (() => Date.now());
  const allowedAliasSet =
    options.allowedAliasIds !== undefined && options.allowedAliasIds.length > 0
      ? new Set(options.allowedAliasIds)
      : null;

  return (ctx: PullMessageContext): PullMessageOutcome => {
    const now = nowMs();

    if (allowedAliasSet !== null && !allowedAliasSet.has(ctx.message.aliasId)) {
      options.logger?.debug(
        {
          event: 'billcutter_command_ignored_alias',
          messageId: ctx.message.messageId,
          aliasId: ctx.message.aliasId,
        },
        'Ignoring message from non-allowlisted alias',
      );
      return 'ignored';
    }

    const verification = verifyHumanDeviceOrigin(ctx.message, {
      allowedParticipantAliasIds: options.allowedParticipantAliasIds,
      maxAgeMs,
      nowMs: now,
    });

    if (!verification.ok) {
      options.logger?.debug(
        {
          event: 'billcutter_command_origin_rejected',
          messageId: ctx.message.messageId,
          reason: verification.reason,
        },
        'Rejected non-device or unauthorized WhatsApp command message',
      );
      return 'ignored';
    }

    const rawText = ctx.message.fields.text?.value.trim() ?? '';
    if (!rawText.startsWith('/')) {
      return 'ignored';
    }

    const spaceIdx = rawText.search(/\s/);
    const commandToken = (spaceIdx === -1 ? rawText : rawText.slice(0, spaceIdx)).toLowerCase();
    const argText = spaceIdx === -1 ? '' : rawText.slice(spaceIdx).trim();
    const todayLocal = formatLocalIsoDate(now, timezone);

    let replyText: string;
    switch (commandToken) {
      case '/status':
        replyText = buildStatusText(
          options.store,
          todayLocal,
          renewalLeadDays,
          options.maxReplyLength,
        );
        break;
      case '/promos':
        replyText = buildPromosText(options.store, todayLocal, argText, options.maxReplyLength);
        break;
      case '/renew':
        replyText = handleRenewCommand(options.store, argText, options.maxReplyLength);
        break;
      case '/help':
        replyText = fitWhatsAppText(buildHelpText(), options.maxReplyLength);
        break;
      default:
        return 'ignored';
    }

    ctx.enqueueReply(replyText, {
      quotedMessageId: ctx.message.messageId,
      tokenRole: 'reactive',
    });

    return 'processed';
  };
}
