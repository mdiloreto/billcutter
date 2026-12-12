import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AgentSdkError,
  createAgentLogger,
  zonedWallTimeToUtcMs,
  type AgentMessage,
  type PullMessageContext,
} from '@whatsapp-agents/sdk';
import {
  parseCliArgs,
  resolveServeOptionsFromEnv,
  runCli,
} from '../src/cli.js';
import {
  createBillcutterAgent,
  createBillcutterCommandHandler,
  createBillcutterNotificationSinks,
  createBillcutterScheduler,
  formatMinorAmount,
  openBillcutterStore,
  type BillcutterAgent,
  type BillcutterStore,
} from '../src/index.js';

const TZ_AR = 'America/Argentina/Buenos_Aires';
const OWNER_PARTICIPANT_ALIAS = 'alias_owner_human_01';
const BOT_GROUP_ALIAS = 'alias_bot_group_01';
const BOT_ACCOUNT_ID = 'acc_bot_01';

function buildInboundMessage(overrides: {
  readonly messageId: string;
  readonly text: string;
  readonly timestamp: string;
  readonly origin?: string;
  readonly direction?: 'inbound' | 'outbound';
  readonly participantAliasId?: string;
  readonly aliasId?: string;
}): AgentMessage {
  return {
    messageId: overrides.messageId,
    accountId: BOT_ACCOUNT_ID,
    aliasId: overrides.aliasId ?? BOT_GROUP_ALIAS,
    direction: overrides.direction ?? 'inbound',
    // Allow runtime tests of forged non-device origin values ('contact', 'api', 'gateway')
    origin: (overrides.origin ?? 'device') as AgentMessage['origin'],
    ...(overrides.participantAliasId !== undefined
      ? { participantAliasId: overrides.participantAliasId }
      : {}),
    timestamp: overrides.timestamp,
    cursor: `cur_${overrides.messageId}`,
    untrusted: true,
    fields: {
      untrusted: true,
      text: {
        untrusted: true,
        value: overrides.text,
        truncated: false,
      },
      truncated: false,
    },
  };
}

interface RecordedReply {
  readonly text: string;
  readonly quotedMessageId?: string;
}

function makePullContext(
  store: BillcutterStore,
  message: AgentMessage,
  replies: RecordedReply[],
): PullMessageContext {
  return {
    db: store.db,
    store: store.agentStore,
    message,
    occurredAtMs: Date.parse(message.timestamp),
    enqueueReply(text, opts) {
      replies.push({
        text,
        ...(opts?.quotedMessageId !== undefined ? { quotedMessageId: opts.quotedMessageId } : {}),
      });
      return {
        inserted: true,
        idemKey: `reply_${message.messageId}_${replies.length}`,
      };
    },
  };
}

describe('Billcutter deterministic IANA scheduler, multi-sink dispatch, and WA commands', () => {
  const tempDirs: string[] = [];
  const openStores: BillcutterStore[] = [];
  const runningAgents: BillcutterAgent[] = [];

  afterEach(async () => {
    while (runningAgents.length > 0) {
      const agent = runningAgents.pop();
      if (agent !== undefined) {
        await agent.stop();
      }
    }
    while (openStores.length > 0) {
      const store = openStores.pop();
      store?.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('formats minor units using the currency precision and preserves legacy codes', () => {
    expect(formatMinorAmount(123_456, 'clp')).toBe('CLP 123456');
    expect(formatMinorAmount(7, 'KWD')).toBe('KWD 0.007');
    expect(formatMinorAmount(7, 'IQD')).toBe('IQD 0.007');
    expect(formatMinorAmount(123_456, 'COP')).toBe('COP 1234.56');
    expect(formatMinorAmount(7, 'UYW')).toBe('UYW 0.0007');
    expect(formatMinorAmount(5_635_799, 'ARS')).toBe('ARS 56357.99');
    expect(formatMinorAmount(1, 'TEST')).toBe('TEST 0.01');
    expect(formatMinorAmount(Number.MAX_SAFE_INTEGER, 'USD')).toBe('USD 90071992547409.91');
  });

  it('refuses personal account role fail-closed for proactive notification sinks', () => {
    const store = openBillcutterStore({ dbPath: ':memory:' });
    openStores.push(store);

    let caught: unknown;
    try {
      createBillcutterNotificationSinks({
        agentId: 'billcutter',
        store: store.agentStore,
        whatsapp: {
          mode: 'bot-group',
          accountId: 'acc_personal_01',
          aliasId: BOT_GROUP_ALIAS,
          accountRole: 'personal',
        },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AgentSdkError);
    if (caught instanceof AgentSdkError) {
      expect(caught.code).toBe('ERR_PERSONAL_ACCOUNT_POLICY');
    }
  });

  it('fires T-15d renewal reminders, overdue bill verification alerts, and weekly matched promo digest across all sinks with zero duplicates', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'billcutter-sched-'));
    tempDirs.push(tmpDir);
    const icsPath = join(tmpDir, 'reminders.ics');

    // Monday 2026-06-01 09:05 America/Argentina/Buenos_Aires
    const monMorningMs = zonedWallTimeToUtcMs(2026, 6, 1, 9, 5, TZ_AR);
    const monAfternoonMs = zonedWallTimeToUtcMs(2026, 6, 1, 14, 0, TZ_AR);
    const tueMorningMs = zonedWallTimeToUtcMs(2026, 6, 2, 9, 5, TZ_AR);

    const store = openBillcutterStore({
      dbPath: ':memory:',
      timezone: TZ_AR,
      nowMs: () => monMorningMs,
    });
    openStores.push(store);

    // 1. Tracked profile expiring in exactly 15 days (2026-06-16)
    const { profile: movistar } = store.upsertProfile({
      providerSlug: 'movistar',
      country: 'AR',
      category: 'isp',
      planLabel: 'Fibra 300',
      currency: 'ARS',
      baselineMonthlyMinor: 5_000_000,
      currentMonthlyMinor: 3_000_000,
      activeDiscountPct: 40,
      discountExpiresOn: '2026-06-16',
      billingDayOfMonth: 10,
    });

    // Tracked profile expiring in 45 days (outside T-15d lead window -> must NOT fire)
    store.upsertProfile({
      providerSlug: 'galicia',
      country: 'AR',
      category: 'bank',
      planLabel: 'Eminent',
      currency: 'ARS',
      baselineMonthlyMinor: 2_000_000,
      currentMonthlyMinor: 0,
      activeDiscountPct: 100,
      discountExpiresOn: '2026-07-20',
      billingDayOfMonth: 5,
    });

    // 2. Overdue pending bill verification (expectedCheckDate 2026-06-01 <= todayLocal)
    const acceptedCase = store.upsertCase({
      profileId: movistar.id,
      kind: 'negotiation',
      providerSlug: 'movistar',
      channel: 'whatsapp',
      status: 'accepted_by_user',
      ticketRef: 'MOV-7788',
      achievedMonthlyMinor: 2_500_000,
      expectedCheckDate: '2026-06-01',
    });
    expect(acceptedCase.verification).not.toBeNull();

    // 3. Opportunities: one matching tracked profile ('galicia'), one for untracked provider ('claro'), one expired
    store.upsertOpportunity({
      dedupKey: 'galicia-promo-june',
      providerSlug: 'galicia',
      title: '30% cashback on utilities',
      details: 'Valid through June 2026',
      benefitType: 'rebate',
      sourceTier: 'public_web',
      validFrom: '2026-06-01',
      validUntil: '2026-06-30',
      status: 'active',
    });
    store.upsertOpportunity({
      dedupKey: 'claro-untracked',
      providerSlug: 'claro',
      title: 'Competitor mobile deal',
      details: 'Untracked provider should not match weekly digest',
      benefitType: 'competitor_quote',
      sourceTier: 'public_web',
      validFrom: '2026-06-01',
      validUntil: '2026-06-30',
      status: 'active',
    });
    store.upsertOpportunity({
      dedupKey: 'movistar-expired',
      providerSlug: 'movistar',
      title: 'Expired May promo',
      details: 'Already expired',
      benefitType: 'discount_pct',
      sourceTier: 'public_web',
      validFrom: '2026-05-01',
      validUntil: '2026-05-31',
      status: 'active',
    });

    const sinks = createBillcutterNotificationSinks({
      agentId: 'billcutter',
      store: store.agentStore,
      ics: { enabled: true, outputPath: icsPath },
      whatsapp: {
        mode: 'bot-group',
        accountId: BOT_ACCOUNT_ID,
        aliasId: BOT_GROUP_ALIAS,
        accountRole: 'bot',
      },
      nowMs: () => monMorningMs,
    });

    const scheduler = createBillcutterScheduler(store, sinks, {
      agentId: 'billcutter',
      timezone: TZ_AR,
      renewalLeadDays: 15,
      nowMs: () => monMorningMs,
    });

    // First tick on Monday 09:05: all 3 schedules fire once
    const tick1 = scheduler.tickOnce(monMorningMs);
    expect(tick1.queuedSchedules).toBe(3);
    expect(tick1.erroredSchedules).toBe(0);

    // Check WhatsApp outbox rows (exactly 3: 1 renewal + 1 verification + 1 weekly digest)
    const outboxAfterTick1 = store.agentStore.listPendingOutbox(50);
    expect(outboxAfterTick1).toHaveLength(3);
    const outboxJoined = outboxAfterTick1.map((row) => row.text).join('\n---\n');
    expect(outboxJoined).toContain('movistar');
    expect(outboxJoined).toContain('2026-06-16');
    expect(outboxJoined).toContain('/renew movistar');
    expect(outboxJoined).toContain('billcutter-negotiate');
    expect(outboxJoined).toContain(acceptedCase.savingsCase.id);
    expect(outboxJoined).toContain('MOV-7788');
    expect(outboxJoined).toContain('billcutter-verify');
    expect(outboxJoined).toContain('30% cashback on utilities');
    expect(outboxJoined).not.toContain('Competitor mobile deal');
    expect(outboxJoined).not.toContain('Expired May promo');

    // Check mcp-pull & dashboard feeds
    expect(sinks.mcpPull?.listEvents()).toHaveLength(3);
    expect(sinks.dashboard?.listEntries()).toHaveLength(3);

    // Check RFC 5545 .ics file written atomically
    const icsContent = readFileSync(icsPath, 'utf8');
    expect(icsContent).toContain('BEGIN:VCALENDAR');
    expect(icsContent).toContain('VERSION:2.0');
    expect(icsContent).toContain('BEGIN:VEVENT');
    expect(icsContent).toContain('UID:');
    expect(icsContent).toContain('DTSTART;VALUE=DATE:20260616');
    expect(icsContent).toContain('SUMMARY:Renewal reminder: movistar');
    expect(icsContent).toContain('END:VEVENT');
    expect(icsContent).toContain('END:VCALENDAR');
    const veventCount1 = (icsContent.match(/BEGIN:VEVENT/g) ?? []).length;
    expect(veventCount1).toBe(3);

    // Second tick same day (Monday 14:00): slot deduplication emits 0 duplicates
    const tick2 = scheduler.tickOnce(monAfternoonMs);
    expect(tick2.queuedSchedules).toBe(0);
    expect(store.agentStore.listPendingOutbox(50)).toHaveLength(3);
    expect(sinks.mcpPull?.listEvents()).toHaveLength(3);

    // Third tick next day (Tuesday 09:05): event-level deduplication for same (profileId, discountExpiresOn)
    // and same pending verification emits 0 duplicate outbox rows, 0 duplicate feed rows, 0 duplicate VEVENTs!
    const tick3 = scheduler.tickOnce(tueMorningMs);
    expect(tick3.queuedSchedules).toBe(0);
    expect(store.agentStore.listPendingOutbox(50)).toHaveLength(3);
    expect(sinks.mcpPull?.listEvents()).toHaveLength(3);
    const icsContentAfterTue = readFileSync(icsPath, 'utf8');
    expect((icsContentAfterTue.match(/BEGIN:VEVENT/g) ?? []).length).toBe(3);
  });

  it('handles /status, /promos, /renew, and /help strictly for verified human-device origin only', () => {
    const nowMs = Date.parse('2026-06-01T12:00:00.000Z');
    const freshTimestamp = new Date(nowMs - 10_000).toISOString();

    const store = openBillcutterStore({
      dbPath: ':memory:',
      timezone: TZ_AR,
      nowMs: () => nowMs,
    });
    openStores.push(store);

    const { profile } = store.upsertProfile({
      id: 'command-status-service',
      providerSlug: 'movistar',
      country: 'AR',
      category: 'isp',
      planLabel: 'Fibra 300',
      currency: 'ARS',
      baselineMonthlyMinor: 5_000_000,
      currentMonthlyMinor: 3_000_000,
      activeDiscountPct: 40,
      discountExpiresOn: '2026-06-10',
    });

    store.upsertOpportunity({
      dedupKey: 'movistar-retention-june',
      providerSlug: 'movistar',
      title: '50% retention discount 6 months',
      details: 'Public offer',
      benefitType: 'discount_pct',
      sourceTier: 'public_web',
      validFrom: '2026-06-01',
      validUntil: '2026-06-30',
      status: 'active',
    });

    const { savingsCase } = store.upsertCase({
      id: 'evidence-case', profileId: profile.id, providerSlug: profile.providerSlug, kind: 'negotiation',
      channel: 'web_chat', status: 'closed', validUntil: '2026-06-10',
    });
    for (const [periodStart, periodEnd] of [['2026-04-01', '2026-04-30'], ['2026-05-01', '2026-05-31']] as const) {
      store.recordSavingsEvidence({
        caseId: savingsCase.id, currency: profile.currency, periodStart, periodEnd,
        cadence: 'monthly', complete: true, observedAmountMinor: 3000000, comparisonAmountMinor: 5000000,
        observedInvoiceRef: `invoice-${periodStart}`, comparisonInvoiceRef: `comparison-${periodStart}`,
      });
    }

    const handler = createBillcutterCommandHandler({
      store,
      allowedParticipantAliasIds: [OWNER_PARTICIPANT_ALIAS],
      allowedAliasIds: [BOT_GROUP_ALIAS],
      timezone: TZ_AR,
      renewalLeadDays: 15,
      nowMs: () => nowMs,
    });

    // 1. Non-device origins ('gateway', 'contact', 'api') & unauthorized participant MUST be rejected cleanly
    const rejectedCases: readonly AgentMessage[] = [
      buildInboundMessage({
        messageId: 'msg_gateway',
        text: '/renew movistar',
        timestamp: freshTimestamp,
        origin: 'gateway',
        participantAliasId: OWNER_PARTICIPANT_ALIAS,
      }),
      buildInboundMessage({
        messageId: 'msg_contact',
        text: '/renew movistar',
        timestamp: freshTimestamp,
        origin: 'contact',
        participantAliasId: OWNER_PARTICIPANT_ALIAS,
      }),
      buildInboundMessage({
        messageId: 'msg_api',
        text: '/renew movistar',
        timestamp: freshTimestamp,
        origin: 'api',
        participantAliasId: OWNER_PARTICIPANT_ALIAS,
      }),
      buildInboundMessage({
        messageId: 'msg_untrusted_sender',
        text: '/renew movistar',
        timestamp: freshTimestamp,
        origin: 'device',
        participantAliasId: 'alias_counterparty_provider',
      }),
      buildInboundMessage({
        messageId: 'msg_outbound',
        text: '/renew movistar',
        timestamp: freshTimestamp,
        origin: 'device',
        direction: 'outbound',
        participantAliasId: OWNER_PARTICIPANT_ALIAS,
      }),
    ];

    const rejectedReplies: RecordedReply[] = [];
    for (const msg of rejectedCases) {
      const outcome = handler(makePullContext(store, msg, rejectedReplies));
      expect(outcome).toBe('ignored');
    }
    expect(rejectedReplies).toHaveLength(0);
    expect(store.listCases()).toEqual([savingsCase]);

    // 2. Verified human-device /status
    const statusReplies: RecordedReply[] = [];
    const statusOutcome = handler(
      makePullContext(
        store,
        buildInboundMessage({
          messageId: 'msg_status',
          text: '/status',
          timestamp: freshTimestamp,
          origin: 'device',
          participantAliasId: OWNER_PARTICIPANT_ALIAS,
        }),
        statusReplies,
      ),
    );
    expect(statusOutcome).toBe('processed');
    expect(statusReplies).toHaveLength(1);
    expect(statusReplies[0]?.text).toContain('Profiles: 1');
    expect(statusReplies[0]?.text).toContain('Upcoming expiries (<=15d): 1');
    expect(statusReplies[0]?.text).toContain('Realized savings: ARS 40000.00');
    expect(statusReplies[0]?.text).toContain('Projected monthly savings: ARS 20000.00/mo');
    expect(statusReplies[0]?.text).toContain('Projected annualized savings: ARS 240000.00/yr');
    expect(statusReplies[0]?.text).toContain('movistar');

    // 3. Verified human-device /promos and /promos movistar
    const promosReplies: RecordedReply[] = [];
    const promosOutcome = handler(
      makePullContext(
        store,
        buildInboundMessage({
          messageId: 'msg_promos',
          text: '/promos movistar',
          timestamp: freshTimestamp,
          origin: 'device',
          participantAliasId: OWNER_PARTICIPANT_ALIAS,
        }),
        promosReplies,
      ),
    );
    expect(promosOutcome).toBe('processed');
    expect(promosReplies).toHaveLength(1);
    expect(promosReplies[0]?.text).toContain('50% retention discount 6 months');

    // 4. Verified human-device /renew movistar creates a planned negotiation case without sending outbound provider messages
    const renewReplies: RecordedReply[] = [];
    const renewOutcome = handler(
      makePullContext(
        store,
        buildInboundMessage({
          messageId: 'msg_renew',
          text: '/renew movistar',
          timestamp: freshTimestamp,
          origin: 'device',
          participantAliasId: OWNER_PARTICIPANT_ALIAS,
        }),
        renewReplies,
      ),
    );
    expect(renewOutcome).toBe('processed');
    expect(renewReplies).toHaveLength(1);
    expect(renewReplies[0]?.text).toContain('Planned renewal case created:');
    expect(renewReplies[0]?.text).toContain('billcutter-negotiate');

    const cases = store.listCases({ providerSlug: 'movistar', openOnly: true });
    expect(cases).toHaveLength(1);
    expect(cases[0]?.kind).toBe('negotiation');
    expect(cases[0]?.status).toBe('planned');
    expect(cases[0]?.profileId).toBe(profile.id);
    // Zero autonomous provider outbox messages were enqueued by /renew
    expect(store.agentStore.listPendingOutbox(50)).toHaveLength(0);

    const { profile: mobile } = store.upsertProfile({
      id: 'example mobile', providerSlug: 'movistar', country: 'AR', category: 'telco', planLabel: 'Móvil',
      currency: 'ARS', baselineMonthlyMinor: 5_000_000, currentMonthlyMinor: 4_000_000,
    });
    const renewAsOwner = (messageId: string, text: string) => {
      const replies: RecordedReply[] = [];
      expect(handler(makePullContext(store, buildInboundMessage({
        messageId, text, timestamp: freshTimestamp, participantAliasId: OWNER_PARTICIPANT_ALIAS,
      }), replies))).toBe('processed');
      return replies[0]?.text;
    };
    const casesBeforeSelection = store.listCases();
    const choices = renewAsOwner('msg_renew_ambiguous', '/renew movistar');
    expect(choices).toContain(`Fibra 300: ${profile.id}`);
    expect(choices).toContain(`Móvil: ${mobile.id}`);
    expect(renewAsOwner('msg_renew_wrong_profile', `/renew claro --profile ${mobile.id}`)).toContain('No matching profile');
    expect(renewAsOwner('msg_renew_unknown_option', `/renew movistar --PROFILE ${mobile.id}`)).toContain('Usage:');
    expect(renewAsOwner('msg_renew_short_option', `/renew movistar -profile ${mobile.id}`)).toContain('Usage:');
    expect(store.listCases()).toEqual(casesBeforeSelection);
    expect(renewAsOwner('msg_renew_mobile', `/renew movistar --profile ${mobile.id}`)).toContain('Linked profile: Móvil');
    expect(store.listCases().find((row) => row.profileId === mobile.id)?.status).toBe('planned');
    expect(store.agentStore.listPendingOutbox(50)).toHaveLength(0);

    // 5. Verified human-device /help
    const helpReplies: RecordedReply[] = [];
    const helpOutcome = handler(
      makePullContext(
        store,
        buildInboundMessage({
          messageId: 'msg_help',
          text: '/help',
          timestamp: freshTimestamp,
          origin: 'device',
          participantAliasId: OWNER_PARTICIPANT_ALIAS,
        }),
        helpReplies,
      ),
    );
    expect(helpOutcome).toBe('processed');
    expect(helpReplies[0]?.text).toContain('/status');
    expect(helpReplies[0]?.text).toContain('/promos');
    expect(helpReplies[0]?.text).toContain('/renew');
  });

  it('starts and stops cleanly in standalone Tier 0/1 mode without a WhatsApp gateway', async () => {
    const agent = createBillcutterAgent({
      dbPath: ':memory:',
      timezone: TZ_AR,
      logger: createAgentLogger('billcutter-test', 'silent'),
      mcp: {
        listenHost: '127.0.0.1',
        listenPort: 0,
        tokens: [{ principal: 'reader', scopes: ['read'], token: 'TOKEN_STANDALONE_TEST_01' }],
      },
    });
    runningAgents.push(agent);

    expect(agent.mode).toBe('standalone');
    expect(agent.gatewayRuntime).toBeUndefined();

    const started = await agent.start();
    expect(started.mode).toBe('standalone');
    expect(started.mcp).toBeDefined();
    expect(agent.isReady()).toBe(true);

    const healthRes = await fetch(`http://127.0.0.1:${started.mcp?.port ?? 0}/healthz`);
    expect(healthRes.status).toBe(200);
    const body = (await healthRes.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.mode).toBe('standalone');

    await agent.stop();
    runningAgents.pop();
    expect(agent.isReady()).toBe(false);
  });

  it('requires explicit read aliases when the CLI enables a gateway', () => {
    const env = { BILLCUTTER_READ_TOKEN: 'TOKEN_CLI_READ_01' };
    expect(resolveServeOptionsFromEnv(env).capabilityGate).toBeUndefined();
    expect(resolveServeOptionsFromEnv({ ...env, WA_GATEWAY_URL: '  ' }).capabilityGate).toBeUndefined();

    const withGateway = { ...env, WA_GATEWAY_URL: 'http://127.0.0.1:8788/mcp' };
    expect(resolveServeOptionsFromEnv(withGateway).capabilityGate).toEqual({ mode: 'strict' });
    expect(() => resolveServeOptionsFromEnv({ ...withGateway, BILLCUTTER_PULL_ALIAS_IDS: ', ,' })).toThrow(
      'BILLCUTTER_PULL_ALIAS_IDS must contain at least one alias.',
    );
    expect(
      resolveServeOptionsFromEnv({ ...withGateway, BILLCUTTER_PULL_ALIAS_IDS: ' qa-one, qa-two ' })
        .capabilityGate,
    ).toEqual({ mode: 'strict', expectedReadAliasIds: ['qa-one', 'qa-two'] });
  });

  it('supports CLI argument parsing, loopback host enforcement, and --help / digest commands', async () => {
    expect(parseCliArgs(['serve'])).toEqual({ command: 'serve', checkExpiries: false });
    expect(parseCliArgs(['digest', '--check-expiries', '--provider', 'movistar'])).toEqual({
      command: 'digest',
      checkExpiries: true,
      providerSlug: 'movistar',
    });

    expect(() =>
      resolveServeOptionsFromEnv({
        BILLCUTTER_HOST: '0.0.0.0',
        BILLCUTTER_READ_TOKEN: 'TOKEN_CLI_TEST_01',
      }),
    ).toThrow(AgentSdkError);

    const resolved = resolveServeOptionsFromEnv({
      BILLCUTTER_HOST: '127.0.0.1',
      BILLCUTTER_DB_PATH: ':memory:',
      TZ: TZ_AR,
      BILLCUTTER_READ_TOKEN: 'TOKEN_CLI_READ_01',
      BILLCUTTER_PROPOSE_TOKEN: 'TOKEN_CLI_PROPOSE_01',
      BILLCUTTER_NOTIFY_TOKEN: 'TOKEN_CLI_NOTIFY_01',
    });
    expect(resolved.mcp?.listenHost).toBe('127.0.0.1');
    expect(resolved.mcp?.listenPort).toBe(8796);
    expect(resolved.mcp?.tokens).toHaveLength(3);

    const tmpDir = mkdtempSync(join(tmpdir(), 'billcutter-cli-'));
    tempDirs.push(tmpDir);
    const dbPath = join(tmpDir, 'cli.sqlite');
    const icsPath = join(tmpDir, 'cli.ics');

    const helpExit = await runCli(['--help'], {});
    expect(helpExit).toBe(0);

    const digestExit = await runCli(['digest', '--check-expiries', '--as-of', '2026-06-01'], {
      BILLCUTTER_DB_PATH: dbPath,
      BILLCUTTER_ICS_PATH: icsPath,
      TZ: TZ_AR,
    });
    expect(digestExit).toBe(0);
    expect(readFileSync(icsPath, 'utf8')).toContain('BEGIN:VCALENDAR');
  });
});
