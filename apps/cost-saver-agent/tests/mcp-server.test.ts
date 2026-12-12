import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentSdkError, ScheduleStatusOutputSchema, type DomainMcpServer } from '@whatsapp-agents/sdk';
import {
  createBillcutterMcpServer,
  createBillcutterNotificationSinks,
  createBillcutterScheduler,
  CaseUpsertOutputSchema,
  ERR_SENSITIVE_DATA_FORBIDDEN,
  openBillcutterStore,
  OpportunityListOutputSchema,
  OpportunityUpsertOutputSchema,
  ProfileUpsertOutputSchema,
  SavingsSummarySchema,
  scanSensitiveData,
  SCHEDULE_ID_RENEWAL_REMINDERS,
  SCHEDULE_ID_VERIFICATION_ALERTS,
  SCHEDULE_ID_WEEKLY_PROMO_DIGEST,
  VerificationRecordOutputSchema,
  type BillcutterStore,
} from '../src/index.js';

const READ_TOKEN = 'TOKEN_BILLCUTTER_READ_UNIT_TEST';
const PROPOSE_TOKEN = 'TOKEN_BILLCUTTER_PROPOSE_UNIT_TEST';
const NOTIFY_TOKEN = 'TOKEN_BILLCUTTER_NOTIFY_UNIT_TEST';
const LUHN_VALID_PAN = ['4111', '1111', '1111', '1111'].join('');
// Hex-shaped fixture IDs with digit runs that pass the detector's Luhn check.
const LEGACY_PROFILE_ID = 'prof_a11111111111409b';
const LEGACY_CASE_ID = 'case_a22222222222402b';
const LEGACY_VERIFICATION_ID = 'ver_a33333333333405b';

const PROFILE_FIXTURE = {
  providerSlug: 'fixture-isp',
  country: 'AR',
  category: 'isp',
  planLabel: 'Example plan',
  currency: 'ARS',
  baselineMonthlyMinor: 3_000,
  currentMonthlyMinor: 2_000,
} as const;

const CASE_FIXTURE = {
  kind: 'negotiation',
  providerSlug: PROFILE_FIXTURE.providerSlug,
  channel: 'web_chat',
} as const;

const OPPORTUNITY_FIXTURE = {
  providerSlug: 'fixture-isp',
  title: 'Example promotion',
  details: 'Supplier promotion terms',
  benefitType: 'discount_pct',
  sourceTier: 'public_web',
} as const;

interface JsonRpcResponse {
  readonly jsonrpc?: string;
  readonly id?: unknown;
  readonly result?: {
    readonly tools?: readonly { readonly name: string }[];
    readonly isError?: boolean;
    readonly content?: readonly { readonly type: string; readonly text?: string }[];
    readonly structuredContent?: Record<string, unknown>;
  };
  readonly error?: { readonly code: number; readonly message: string };
}

async function rawHttpRequest(options: {
  readonly port: number;
  readonly path: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}): Promise<{ readonly statusCode: number; readonly body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: options.port,
        path: options.path,
        method: options.method,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

async function postMcp(
  url: string,
  token: string,
  payload: Record<string, unknown>,
): Promise<{ readonly status: number; readonly json: JsonRpcResponse }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  return {
    status: res.status,
    json: JSON.parse(text) as JsonRpcResponse,
  };
}

function callMcpTool(
  url: string,
  name: string,
  args: Record<string, unknown>,
  token = PROPOSE_TOKEN,
) {
  return postMcp(url, token, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });
}

function seedCaseWithId(store: BillcutterStore, id: string): void {
  const { savingsCase } = store.upsertCase(CASE_FIXTURE);
  store.db.prepare('UPDATE cases SET id = ? WHERE id = ?').run(id, savingsCase.id);
}

function seedLegacySelectors(store: BillcutterStore): void {
  const { profile } = store.upsertProfile(PROFILE_FIXTURE);
  store.db.prepare('UPDATE service_profiles SET id = ? WHERE id = ?').run(LEGACY_PROFILE_ID, profile.id);
  seedCaseWithId(store, LEGACY_CASE_ID);
}

describe('Billcutter Domain MCP server', () => {
  const activeServers: DomainMcpServer[] = [];
  const activeStores: BillcutterStore[] = [];

  afterEach(async () => {
    while (activeServers.length > 0) {
      const server = activeServers.pop();
      if (server !== undefined) {
        await server.stop();
      }
    }
    while (activeStores.length > 0) {
      const store = activeStores.pop();
      store?.close();
    }
  });

  function setupServer(nowMs = () => Date.parse('2026-06-01T12:00:00.000Z')): {
    readonly store: BillcutterStore;
    readonly server: DomainMcpServer;
    readonly sinks: ReturnType<typeof createBillcutterNotificationSinks>;
  } {
    const store = openBillcutterStore({
      dbPath: ':memory:',
      timezone: 'America/Argentina/Buenos_Aires',
      nowMs,
    });
    activeStores.push(store);

    const sinks = createBillcutterNotificationSinks({
      agentId: 'billcutter',
      store: store.agentStore,
      nowMs,
    });

    const scheduler = createBillcutterScheduler(store, sinks, {
      agentId: 'billcutter',
      timezone: 'America/Argentina/Buenos_Aires',
      nowMs,
    });

    const server = createBillcutterMcpServer({
      agentId: 'billcutter',
      store,
      dispatcher: sinks.dispatcher,
      scheduler,
      timezone: 'America/Argentina/Buenos_Aires',
      listenHost: '127.0.0.1',
      listenPort: 0,
      tokens: [
        { principal: 'reader', scopes: ['read'], token: READ_TOKEN },
        { principal: 'proposer', scopes: ['read', 'propose'], token: PROPOSE_TOKEN },
        { principal: 'notifier', scopes: ['read', 'notify'], token: NOTIFY_TOKEN },
      ],
      nowMs,
    });
    activeServers.push(server);

    return { store, server, sinks };
  }

  it('refuses non-loopback listenHost fail-closed at startup', () => {
    const store = openBillcutterStore({ dbPath: ':memory:' });
    activeStores.push(store);
    const sinks = createBillcutterNotificationSinks({ store: store.agentStore });

    expect(() =>
      createBillcutterMcpServer({
        store,
        dispatcher: sinks.dispatcher,
        listenHost: '0.0.0.0',
        listenPort: 0,
        tokens: [{ principal: 'reader', scopes: ['read'], token: READ_TOKEN }],
      }),
    ).toThrow(AgentSdkError);
  });

  it('registers zero confirmation or cancellation tools and enforces /healthz, Host/Origin 403, and Bearer 401', async () => {
    const { server } = setupServer();
    const registeredNames = server.listRegisteredToolNames();
    expect(registeredNames).toHaveLength(13);
    for (const name of registeredNames) {
      expect(name.toLowerCase()).not.toContain('confirm');
      expect(name.toLowerCase()).not.toContain('cancel');
      expect(name.toLowerCase()).not.toContain('channel_handle_inbound');
    }

    const started = await server.start();

    // 1. /healthz works on allowlisted Host without Origin
    const healthRes = await fetch(`http://127.0.0.1:${started.port}/healthz`);
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as Record<string, unknown>;
    expect(healthBody.ok).toBe(true);
    expect(healthBody.agentId).toBe('billcutter');
    expect(healthBody.ready).toBe(true);

    // 2. Any Origin header is rejected with HTTP 403
    const originRes = await rawHttpRequest({
      port: started.port,
      path: '/mcp',
      method: 'POST',
      headers: {
        Host: `127.0.0.1:${started.port}`,
        Origin: 'https://evil.example',
        Authorization: `Bearer ${READ_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    expect(originRes.statusCode).toBe(403);
    expect(originRes.body).toContain('ERR_POLICY_DENIED');

    // 3. Non-allowlisted Host header is rejected with HTTP 403
    const badHostRes = await rawHttpRequest({
      port: started.port,
      path: '/mcp',
      method: 'POST',
      headers: {
        Host: 'attacker.example:8795',
        Authorization: `Bearer ${READ_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    expect(badHostRes.statusCode).toBe(403);
    expect(badHostRes.body).toContain('ERR_POLICY_DENIED');

    // 4. Missing Bearer token -> HTTP 401
    const noAuthRes = await fetch(started.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    expect(noAuthRes.status).toBe(401);

    // 5. Wrong Bearer token -> HTTP 401
    const wrongAuthRes = await postMcp(started.url, 'TOKEN_WRONG_SECRET_VALUE', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    });
    expect(wrongAuthRes.status).toBe(401);
  });

  it('enforces strict scope filtering across read, propose, and notify tokens and returns live schedule_status', async () => {
    const { server, sinks } = setupServer();
    const started = await server.start();

    // read token sees only read tools
    const readList = await postMcp(started.url, READ_TOKEN, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    });
    expect(readList.status).toBe(200);
    const readToolNames = (readList.json.result?.tools ?? []).map((t) => t.name).sort();
    expect(readToolNames).toEqual([
      'billcutter_case_list',
      'billcutter_opportunity_list',
      'billcutter_profile_list',
      'billcutter_savings_report',
      'billcutter_savings_summary',
      'billcutter_verification_list',
      'schedule_status',
    ]);

    // read token CANNOT call propose tool
    const readCallPropose = await postMcp(started.url, READ_TOKEN, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'billcutter_profile_upsert',
        arguments: {
          providerSlug: 'movistar',
          country: 'AR',
          category: 'isp',
          planLabel: 'Fibra 300',
          currency: 'ARS',
          baselineMonthlyMinor: 5_000_000,
          currentMonthlyMinor: 3_000_000,
        },
      },
    });
    expect(readCallPropose.status).toBe(200);
    expect(readCallPropose.json.result?.isError).toBe(true);
    expect(readCallPropose.json.result?.content?.[0]?.text).toContain('ERR_POLICY_DENIED');

    // read token CANNOT call notify tool
    const readCallNotify = await postMcp(started.url, READ_TOKEN, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'billcutter_digest_enqueue',
        arguments: {},
      },
    });
    expect(readCallNotify.json.result?.isError).toBe(true);
    expect(readCallNotify.json.result?.content?.[0]?.text).toContain('ERR_POLICY_DENIED');

    // propose token CAN upsert profile, CANNOT call notify tool
    const proposeUpsert = await postMcp(started.url, PROPOSE_TOKEN, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'billcutter_profile_upsert',
        arguments: {
          providerSlug: 'movistar',
          country: 'AR',
          category: 'isp',
          planLabel: 'Fibra 300',
          currency: 'ARS',
          baselineMonthlyMinor: 5_000_000,
          currentMonthlyMinor: 3_000_000,
          activeDiscountPct: 40,
          discountExpiresOn: '2026-06-12',
          billingDayOfMonth: 10,
          notes: 'Retention discount active',
        },
      },
    });
    expect(proposeUpsert.status).toBe(200);
    expect(proposeUpsert.json.result?.isError).not.toBe(true);
    expect(proposeUpsert.json.result?.structuredContent?.created).toBe(true);

    const proposeCallNotify = await postMcp(started.url, PROPOSE_TOKEN, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'billcutter_digest_enqueue',
        arguments: {},
      },
    });
    expect(proposeCallNotify.json.result?.isError).toBe(true);
    expect(proposeCallNotify.json.result?.content?.[0]?.text).toContain('ERR_POLICY_DENIED');

    // notify token CAN call billcutter_digest_enqueue
    const notifyCall = await postMcp(started.url, NOTIFY_TOKEN, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'billcutter_digest_enqueue',
        arguments: {
          asOfDate: '2026-06-01',
        },
      },
    });
    expect(notifyCall.status).toBe(200);
    expect(notifyCall.json.result?.isError).not.toBe(true);
    expect(notifyCall.json.result?.structuredContent?.upcomingRenewalsCount).toBe(1);
    expect(notifyCall.json.result?.structuredContent?.dispatchedCount).toBe(3);
    expect(sinks.mcpPull?.listEvents()).toHaveLength(1);
    expect(sinks.dashboard?.listEntries()).toHaveLength(1);

    // schedule_status returns live schedule metadata for all 3 Billcutter schedules
    const scheduleRes = await postMcp(started.url, READ_TOKEN, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'schedule_status',
        arguments: {},
      },
    });
    expect(scheduleRes.status).toBe(200);
    expect(scheduleRes.json.result?.isError).not.toBe(true);
    const parsedStatus = ScheduleStatusOutputSchema.parse(
      scheduleRes.json.result?.structuredContent,
    );
    expect(parsedStatus.agentId).toBe('billcutter');
    expect(parsedStatus.schedules.map((s) => s.id)).toEqual([
      SCHEDULE_ID_RENEWAL_REMINDERS,
      SCHEDULE_ID_VERIFICATION_ALERTS,
      SCHEDULE_ID_WEEKLY_PROMO_DIGEST,
    ]);
  });

  it('rejects sensitive data over MCP with ERR_SENSITIVE_DATA_FORBIDDEN and writes zero SQLite rows', async () => {
    const { store, server } = setupServer();
    const started = await server.start();

    const res = await postMcp(started.url, PROPOSE_TOKEN, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'billcutter_profile_upsert',
        arguments: {
          providerSlug: 'santander',
          country: 'AR',
          category: 'card',
          planLabel: 'Black',
          currency: 'ARS',
          baselineMonthlyMinor: 2_000_000,
          currentMonthlyMinor: 1_000_000,
          notes: `PAN ${LUHN_VALID_PAN}`,
        },
      },
    });

    expect(res.status).toBe(200);
    expect(res.json.result?.isError).toBe(true);
    const rawEnvelope = res.json.result?.content?.[0]?.text ?? '';
    expect(rawEnvelope).toContain(ERR_SENSITIVE_DATA_FORBIDDEN);
    const parsedEnvelope = JSON.parse(rawEnvelope) as {
      readonly code: string;
      readonly message: string;
      readonly details?: { readonly domainCode?: string };
    };
    expect(parsedEnvelope.code).toBe('ERR_SECRET_TRIPWIRE');
    expect(parsedEnvelope.details?.domainCode).toBe(ERR_SENSITIVE_DATA_FORBIDDEN);
    expect(parsedEnvelope.message).not.toContain(LUHN_VALID_PAN);
    expect(store.listProfiles()).toHaveLength(0);
  });

  it('updates, links, amends, and verifies records through persisted opaque selectors', async () => {
    const { store, server } = setupServer();
    seedLegacySelectors(store);
    const { url } = await server.start();
    for (const id of [LEGACY_PROFILE_ID, LEGACY_CASE_ID, LEGACY_VERIFICATION_ID]) {
      expect(scanSensitiveData(id)).toMatchObject({ ok: false, category: 'card_pan' });
    }

    const updated = await callMcpTool(url, 'billcutter_profile_upsert', {
      ...PROFILE_FIXTURE, id: LEGACY_PROFILE_ID, planLabel: 'Updated example plan',
    });
    expect(ProfileUpsertOutputSchema.parse(updated.json.result?.structuredContent)).toMatchObject({
      profile: { id: LEGACY_PROFILE_ID, planLabel: 'Updated example plan' }, created: false,
    });

    const linked = await callMcpTool(url, 'billcutter_case_upsert', {
      ...CASE_FIXTURE, id: LEGACY_CASE_ID, profileId: LEGACY_PROFILE_ID,
    });
    expect(CaseUpsertOutputSchema.parse(linked.json.result?.structuredContent)).toMatchObject({
      case: { id: LEGACY_CASE_ID, profileId: LEGACY_PROFILE_ID, status: 'planned' }, created: false,
    });

    const amended = await callMcpTool(url, 'billcutter_case_upsert', {
      ...CASE_FIXTURE,
      id: LEGACY_CASE_ID,
      status: 'accepted_by_user',
      achievedMonthlyMinor: 2_000,
      comparisonAmountMinor: 3_000,
      comparisonEvidence: 'Previous bill',
    });
    const { verification } = CaseUpsertOutputSchema.parse(amended.json.result?.structuredContent);
    expect(verification).toMatchObject({ caseId: LEGACY_CASE_ID, status: 'pending' });
    store.db.prepare('UPDATE bill_verifications SET id = ? WHERE case_id = ?')
      .run(LEGACY_VERIFICATION_ID, LEGACY_CASE_ID);

    for (const selector of [{ verificationId: LEGACY_VERIFICATION_ID }, { caseId: LEGACY_CASE_ID }]) {
      const verified = await callMcpTool(url, 'billcutter_verification_record', {
        ...selector, observedAmountMinor: 2_000, currency: 'ARS',
      });
      expect(VerificationRecordOutputSchema.parse(verified.json.result?.structuredContent)).toMatchObject({
        verification: { id: LEGACY_VERIFICATION_ID, status: 'verified' },
        parentCase: { id: LEGACY_CASE_ID, profileId: LEGACY_PROFILE_ID },
        savingsEvent: { currency: 'ARS', monthlySavingsMinor: 1_000 },
      });
    }
    expect(store.listProfiles()).toHaveLength(1);
    expect(store.listCases()).toHaveLength(1);
    expect(store.listSavingsEvents()).toHaveLength(1);
  });

  it('screens unresolved and wrong-type selectors, stored custom IDs, and non-selector fields', async () => {
    const { store, server } = setupServer();
    seedLegacySelectors(store);
    const otherCaseId = 'case_a44444444444408b';
    const unissuedSuffix = 'a55555555555405b';
    const wrongPrefix = 'ver_a66666666666408b';
    const partialId = LEGACY_CASE_ID.slice(0, -1);
    const customId = `custom-${LUHN_VALID_PAN}`;
    for (const id of [otherCaseId, wrongPrefix, customId]) {
      seedCaseWithId(store, id);
    }
    store.db.prepare(`INSERT INTO bill_verifications (id, case_id, expected_check_date, expected_amount_minor)
      VALUES (?, ?, ?, ?)`).run(LEGACY_VERIFICATION_ID, LEGACY_CASE_ID, '2026-07-01', 2_000);
    const totalChanges = store.db.prepare('SELECT total_changes() AS changes');
    const changesBeforeCalls = totalChanges.get();
    const { url } = await server.start();
    const verificationInput = { verificationId: LEGACY_VERIFICATION_ID, observedAmountMinor: 2_000 };
    const profileTool = 'billcutter_profile_upsert';
    const caseTool = 'billcutter_case_upsert';
    const verificationTool = 'billcutter_verification_record';

    for (const [tool, payload, field, prohibited] of [
      [profileTool, PROFILE_FIXTURE, 'id', `prof_${unissuedSuffix}`],
      [profileTool, PROFILE_FIXTURE, 'id', ` ${LEGACY_PROFILE_ID}`],
      [profileTool, { ...PROFILE_FIXTURE, id: LEGACY_PROFILE_ID }, 'notes', LEGACY_PROFILE_ID],
      [caseTool, CASE_FIXTURE, 'id', `case_${unissuedSuffix}`],
      [caseTool, CASE_FIXTURE, 'id', partialId],
      [caseTool, CASE_FIXTURE, 'id', wrongPrefix],
      [caseTool, CASE_FIXTURE, 'id', customId],
      [caseTool, CASE_FIXTURE, 'profileId', LEGACY_CASE_ID],
      [caseTool, CASE_FIXTURE, 'profileId', `prof_${unissuedSuffix}`],
      [caseTool, { ...CASE_FIXTURE, id: LEGACY_CASE_ID }, 'providerSlug', LEGACY_PROFILE_ID],
      [caseTool, { ...CASE_FIXTURE, id: LEGACY_CASE_ID }, 'ticketRef', LEGACY_CASE_ID],
      [caseTool, { ...CASE_FIXTURE, id: LEGACY_CASE_ID }, 'terms', LEGACY_CASE_ID],
      [verificationTool, verificationInput, 'verificationId', `ver_${unissuedSuffix}`],
      [verificationTool, verificationInput, 'verificationId', LEGACY_CASE_ID],
      [verificationTool, verificationInput, 'verificationId', wrongPrefix],
      [verificationTool, verificationInput, 'caseId', `case_${unissuedSuffix}`],
      [verificationTool, verificationInput, 'notes', LEGACY_VERIFICATION_ID],
      [verificationTool, verificationInput, 'currency', 'otp 1234'],
    ] as const) {
      expect(scanSensitiveData(prohibited).ok).toBe(false);
      const rejected = await callMcpTool(url, tool, { ...payload, [field]: prohibited });
      expect(rejected.json.result?.isError, `${tool}.${field}`).toBe(true);
      const envelope = rejected.json.result?.content?.[0]?.text ?? '';
      expect(JSON.parse(envelope)).toMatchObject({
        code: 'ERR_SECRET_TRIPWIRE',
        details: { domainCode: ERR_SENSITIVE_DATA_FORBIDDEN, fieldPath: `${tool}.${field}` },
      });
      expect(envelope).not.toContain(prohibited.trim());
    }

    expect(() => store.upsertProfile({ ...PROFILE_FIXTURE, notes: LEGACY_PROFILE_ID }))
      .toThrow(expect.objectContaining({ fieldPath: 'profile.notes' }));
    expect(() => store.upsertCase({ ...CASE_FIXTURE, terms: LEGACY_CASE_ID }))
      .toThrow(expect.objectContaining({ fieldPath: 'case.terms' }));
    expect(() => store.recordBillVerification({ ...verificationInput, notes: LEGACY_VERIFICATION_ID }))
      .toThrow(expect.objectContaining({ fieldPath: 'verification.notes' }));

    const mismatch = await callMcpTool(url, verificationTool, { ...verificationInput, caseId: otherCaseId });
    const mismatchError = mismatch.json.result?.content?.[0]?.text;
    expect(mismatchError).toContain('Verification does not belong to the supplied case');
    expect(mismatchError).not.toContain(otherCaseId);
    expect(mismatchError).not.toContain(LEGACY_VERIFICATION_ID);

    const invalid = await callMcpTool(url, verificationTool, { ...verificationInput, unknown: true });
    expect(invalid.json.result?.content?.[0]?.text).toContain('ERR_VALIDATION');
    const denied = await callMcpTool(url, verificationTool, verificationInput, READ_TOKEN);
    expect(denied.json.result?.content?.[0]?.text).toContain('ERR_POLICY_DENIED');

    expect(store.listProfiles()).toHaveLength(1);
    expect(store.getProfileById(LEGACY_PROFILE_ID)).toMatchObject({ planLabel: PROFILE_FIXTURE.planLabel });
    expect(store.listCases()).toHaveLength(4);
    expect(store.getCaseById(LEGACY_CASE_ID)).toMatchObject({ status: 'planned', profileId: null });
    expect(store.getVerificationById(LEGACY_VERIFICATION_ID)).toMatchObject({ status: 'pending' });
    expect(store.listSavingsEvents()).toHaveLength(0);
    expect(totalChanges.get()).toEqual(changesBeforeCalls);
  });

  it('uses local today for the active list and summary on both sides of midnight', async () => {
    let nowMs = Date.parse('2027-01-01T02:59:59.999Z');
    const { store, server } = setupServer(() => nowMs);
    const lastDay = '2026-12-31';
    const nextDay = '2027-01-01';
    for (const offer of [
      { dedupKey: 'boundary', validFrom: lastDay, validUntil: lastDay, applicableDays: ['Mon'] },
      { dedupKey: 'starts', status: 'discovered', validFrom: lastDay },
      { dedupKey: 'past', validUntil: '2026-12-30' },
      { dedupKey: 'upcoming', validFrom: nextDay },
      { dedupKey: 'next-boundary', status: 'discovered', validFrom: nextDay, validUntil: nextDay },
      { dedupKey: 'undated' },
      { dedupKey: 'dismissed', status: 'dismissed', validUntil: lastDay },
      { dedupKey: 'expired', status: 'expired' },
    ] as const) {
      store.upsertOpportunity({ ...OPPORTUNITY_FIXTURE, ...offer });
    }

    const { url } = await server.start();
    const totalChanges = store.db.prepare('SELECT total_changes() AS changes');
    const beforeReads = totalChanges.get();
    const list = async (args: Record<string, unknown>) => {
      const { json } = await callMcpTool(url, 'billcutter_opportunity_list', args, READ_TOKEN);
      const { opportunities, count } = OpportunityListOutputSchema.parse(json.result?.structuredContent);
      expect(count).toBe(opportunities.length);
      return opportunities.map((offer) => offer.dedupKey).sort();
    };
    const activeCount = async () => {
      const { json } = await callMcpTool(url, 'billcutter_savings_summary', {}, READ_TOKEN);
      return SavingsSummarySchema.parse(json.result?.structuredContent).activeOpportunityCount;
    };

    expect(await list({ activeOnly: true })).toEqual(['boundary', 'starts', 'undated']);
    expect(await activeCount()).toBe(3);

    nowMs = Date.parse('2027-01-01T03:00:00.000Z');
    expect(await list({ activeOnly: true })).toEqual(['next-boundary', 'starts', 'undated', 'upcoming']);
    expect(await activeCount()).toBe(4);
    expect(await list({ activeOnly: true, asOfDate: lastDay })).toEqual(['boundary', 'starts', 'undated']);
    expect(await list({ activeOnly: true, status: 'dismissed' })).toEqual(['dismissed']);
    expect(await list({ activeOnly: true, status: 'dismissed', asOfDate: nextDay })).toEqual([]);
    expect(await list({ asOfDate: lastDay })).toEqual(['boundary', 'dismissed', 'expired', 'starts', 'undated']);
    expect(await list({})).toHaveLength(8);
    expect(totalChanges.get()).toEqual(beforeReads);
  });

  it('preserves omitted opportunity terms, validates changes atomically, and honors explicit clears through MCP', async () => {
    const { store, server } = setupServer();
    const { url } = await server.start();
    const base = { ...OPPORTUNITY_FIXTURE, dedupKey: 'supplier-promotion' };
    const upsert = (args: Record<string, unknown>) => callMcpTool(url, 'billcutter_opportunity_upsert', args);
    const created = await upsert({
      ...base,
      validFrom: '2026-06-01',
      validUntil: '2026-06-30',
      applicableDays: ['Thu'],
      capMinor: 12_000,
      status: 'dismissed',
    });
    const original = OpportunityUpsertOutputSchema.parse(created.json.result?.structuredContent).opportunity;

    const refreshed = await upsert({ ...base, details: 'Updated supplier terms' });
    const refreshedResult = OpportunityUpsertOutputSchema.parse(refreshed.json.result?.structuredContent);
    expect(refreshedResult).toEqual({
      created: false,
      opportunity: { ...original, details: { untrusted: true, text: 'Updated supplier terms' } },
    });

    const totalChanges = store.db.prepare('SELECT total_changes() AS changes');
    const beforeRejections = totalChanges.get();
    for (const invalid of [
      { validFrom: '2026-07-01' },
      { validUntil: '2026-05-31' },
      { validUntil: '2026-06-31' },
      { dedupKey: 'inverted-create', validFrom: '2026-06-30', validUntil: '2026-06-01' },
    ]) {
      const rejected = await upsert({ ...base, details: 'Rejected edit', ...invalid });
      expect(rejected.json.result?.isError).toBe(true);
      expect(rejected.json.result?.content?.[0]?.text).toContain('ERR_VALIDATION');
    }
    expect(totalChanges.get()).toEqual(beforeRejections);
    expect(store.listOpportunities()).toEqual([refreshedResult.opportunity]);

    const cleared = await upsert({
      ...base, validFrom: null, validUntil: null, applicableDays: [], capMinor: null, status: 'active',
    });
    expect(OpportunityUpsertOutputSchema.parse(cleared.json.result?.structuredContent)).toMatchObject({
      created: false,
      opportunity: {
        id: original.id, validFrom: null, validUntil: null, applicableDays: [], capMinor: null, status: 'active',
      },
    });
  });

  it('reports mixed-currency savings through MCP and the digest without a combined amount', async () => {
    const { store, server, sinks } = setupServer();
    const { url } = await server.start();
    for (const [currency, monthlySavingsMinor] of [['ARS', 250_000], ['USD', 1_500]] as const) {
      const { profile } = store.upsertProfile({
        providerSlug: `provider-${currency.toLowerCase()}`,
        country: 'AR',
        category: 'isp',
        planLabel: 'Example plan',
        currency,
        baselineMonthlyMinor: monthlySavingsMinor * 2,
        currentMonthlyMinor: monthlySavingsMinor,
      });
      const accepted = await postMcp(url, PROPOSE_TOKEN, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'billcutter_case_upsert', arguments: {
          profileId: profile.id,
          providerSlug: profile.providerSlug,
          kind: 'negotiation',
          channel: 'web_chat',
          status: 'accepted_by_user',
          achievedMonthlyMinor: monthlySavingsMinor,
          comparisonAmountMinor: monthlySavingsMinor * 2,
          comparisonEvidence: 'Previous invoice, May billing period',
        } },
      });
      expect(accepted.status).toBe(200);
      const { verification } = CaseUpsertOutputSchema.parse(accepted.json.result?.structuredContent);
      expect(verification?.comparisonEvidence).toEqual({
        untrusted: true, text: 'Previous invoice, May billing period',
      });
      const verified = await postMcp(url, PROPOSE_TOKEN, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'billcutter_verification_record', arguments: {
          verificationId: verification?.id, observedAmountMinor: monthlySavingsMinor, currency,
        } },
      });
      expect(verified.status).toBe(200);
      expect(verified.json.result?.structuredContent).toMatchObject({
        savingsEvent: { currency, monthlySavingsMinor },
      });
    }

    const savings = await postMcp(url, READ_TOKEN, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'billcutter_savings_summary', arguments: {} },
    });
    expect(savings.status).toBe(200);
    expect(savings.json.result?.isError).not.toBe(true);
    expect(savings.json.result?.structuredContent).toMatchObject({
      verifiedMonthlySavingsMinor: null,
      verifiedAnnualizedSavingsMinor: null,
      estimatedOpenMonthlySavingsMinor: null,
      legacyByCurrency: [],
      byCurrency: [
        { currency: 'ARS', verifiedMonthlySavingsMinor: 250_000, verifiedAnnualizedSavingsMinor: 3_000_000 },
        { currency: 'USD', verifiedMonthlySavingsMinor: 1_500, verifiedAnnualizedSavingsMinor: 18_000 },
      ],
    });

    const digest = await postMcp(url, NOTIFY_TOKEN, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'billcutter_digest_enqueue', arguments: { asOfDate: '2026-06-01' } },
    });
    expect(digest.status).toBe(200);
    expect(digest.json.result?.isError).not.toBe(true);
    const deliveredDigest = sinks.mcpPull?.getEvent('digest:2026-06-01');
    expect(deliveredDigest?.metadata?.verifiedMonthlySavingsMinor).toBeNull();
    expect(deliveredDigest?.body).toContain('Realized savings: no billing evidence recorded.');
    expect(deliveredDigest?.body).not.toContain('2500.00');
    expect(deliveredDigest?.body).not.toContain('15.00');
  });

  it('scopes evidence writes, validates typed bills, and uses the same provider and date in reports and digests', async () => {
    const { store, server, sinks } = setupServer();
    const { url } = await server.start();
    const call = async (token: string, name: string, args: Record<string, unknown>) => {
      const result = await postMcp(url, token, {
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
      });
      expect(result.status).toBe(200);
      return result.json.result;
    };
    const profileInput = {
      id: 'evidence-service', providerSlug: 'evidence-isp', country: 'AR', category: 'isp', planLabel: 'Internet',
      currency: 'ARS', baselineMonthlyMinor: 1000, currentMonthlyMinor: 500,
    } as const;
    const { profile } = store.upsertProfile(profileInput);
    const { profile: other } = store.upsertProfile({ ...profileInput, id: 'other-service', providerSlug: 'other-isp' });
    const caseInput = {
      id: 'evidence-case', profileId: profile.id, providerSlug: profile.providerSlug, kind: 'fee_waiver',
      channel: 'web_chat', status: 'closed', validUntil: '2026-07-01',
    } as const;
    const { savingsCase } = store.upsertCase(caseInput);
    const { savingsCase: otherCase } = store.upsertCase({
      ...caseInput, id: 'other-case', profileId: other.id, providerSlug: other.providerSlug,
    });
    const { savingsCase: mismatched } = store.upsertCase({
      ...caseInput, id: 'mismatched-case',
    });
    store.db.prepare('UPDATE cases SET provider_slug = ? WHERE id = ?').run(other.providerSlug, mismatched.id);
    const reference = {
      caseId: savingsCase.id, currency: 'ARS', cadence: 'monthly', complete: true,
      observedInvoiceRef: 'invoice-may', comparisonInvoiceRef: 'comparison-may',
      observedAmountMinor: 500, comparisonAmountMinor: 1000,
      periodStart: '2026-05-01', periodEnd: '2026-05-31',
    } as const;
    const record = 'billcutter_savings_evidence_record';
    expect((await call(READ_TOKEN, record, reference))?.content?.[0]?.text).toContain('ERR_POLICY_DENIED');
    expect((await call(NOTIFY_TOKEN, record, reference))?.content?.[0]?.text).toContain('ERR_POLICY_DENIED');
    expect((await call(PROPOSE_TOKEN, record, { ...reference, caseId: mismatched.id }))
      ?.content?.[0]?.text).toContain('must have the same provider');
    expect((await call(PROPOSE_TOKEN, record, { ...reference, currency: 'USD' }))
      ?.content?.[0]?.text).toContain('must match the linked service profile currency');
    expect((await call(PROPOSE_TOKEN, record, { ...reference, notes: `PAN ${LUHN_VALID_PAN}` }))
      ?.content?.[0]?.text).toContain(ERR_SENSITIVE_DATA_FORBIDDEN);
    expect((await call(PROPOSE_TOKEN, record, { ...reference, comparisonInvoiceRef: undefined }))
      ?.isError).toBe(true);
    expect(store.getSavingsReport().evidenceCount).toBe(0);

    expect((await call(PROPOSE_TOKEN, record, reference))?.structuredContent)
      .toMatchObject({ created: true, conflict: false, evidence: { caseId: savingsCase.id, providerSlug: 'evidence-isp' } });
    expect((await call(PROPOSE_TOKEN, record, {
      ...reference, periodStart: '2026-06-01', periodEnd: '2026-06-30',
      observedInvoiceRef: 'invoice-jun', comparisonInvoiceRef: 'comparison-jun',
    }))?.structuredContent).toMatchObject({ created: true, conflict: false });
    expect((await call(PROPOSE_TOKEN, record, {
      ...reference, caseId: otherCase.id, observedAmountMinor: 200, comparisonAmountMinor: 2000,
    }))?.structuredContent).toMatchObject({ created: true, conflict: false });

    expect((await call(READ_TOKEN, 'billcutter_savings_summary', { providerSlug: 'evidence-isp' }))
      ?.isError).toBe(true);
    expect((await call(PROPOSE_TOKEN, 'billcutter_verification_record', reference))?.isError).toBe(true);
    const scope = { providerSlug: 'evidence-isp', asOfDate: '2026-07-01' };
    expect((await call(READ_TOKEN, 'billcutter_savings_report', scope))?.structuredContent).toMatchObject({
      version: 2, ...scope, evidenceCount: 2, conflictCount: 0, incompleteCount: 0,
      byCurrency: [{
        currency: 'ARS', realizedSavingsMinor: 1000,
        projectedMonthlySavingsMinor: 500, projectedAnnualizedSavingsMinor: 6000,
      }],
    });
    const digest = 'billcutter_digest_enqueue';
    const early = await call(NOTIFY_TOKEN, digest, { ...scope, asOfDate: '2026-06-29' });
    const active = await call(NOTIFY_TOKEN, digest, scope);
    const expired = await call(NOTIFY_TOKEN, digest, { ...scope, asOfDate: '2026-07-02' });
    expect(early?.structuredContent?.body).toContain('Realized savings: ARS 5.00\nActive savings projection: none.');
    expect(active?.structuredContent?.body).toContain('Realized savings: ARS 10.00\nProjected monthly savings: ARS 5.00/mo\nProjected annualized savings: ARS 60.00/yr');
    expect(expired?.structuredContent?.body).toContain('Realized savings: ARS 10.00\nActive savings projection: none.');
    expect(sinks.mcpPull?.getEvent('digest:2026-07-01:evidence-isp')?.metadata?.verifiedMonthlySavingsMinor).toBe(0);
  });

  it('accepts an existing opaque case ID that resembles payment data and still screens arbitrary fields', async () => {
    const { store, server } = setupServer();
    const { profile } = store.upsertProfile({
      id: 'opaque-evidence-profile', providerSlug: 'example-isp', country: 'AR', category: 'isp', planLabel: 'Example plan',
      currency: 'ARS', baselineMonthlyMinor: 1000, currentMonthlyMinor: 500,
    });
    const { savingsCase } = store.upsertCase({
      id: 'evidence-case', profileId: profile.id, providerSlug: profile.providerSlug, kind: 'negotiation',
      channel: 'web_chat', status: 'closed',
    });
    const opaqueCaseId = `case_abc${'0'.repeat(13)}`;
    const missingCaseId = `case_def${'0'.repeat(13)}`;
    store.db.prepare('UPDATE cases SET id = ? WHERE id = ?').run(opaqueCaseId, savingsCase.id);
    const { url } = await server.start();
    const evidence = {
      caseId: opaqueCaseId, currency: 'ARS', cadence: 'one_time', complete: true,
      observedInvoiceRef: 'invoice-may', comparisonInvoiceRef: 'comparison-may',
      observedAmountMinor: 500, comparisonAmountMinor: 1000,
      periodStart: '2026-05-01', periodEnd: '2026-05-01',
    };
    const record = async (args: typeof evidence) => {
      const result = await postMcp(url, PROPOSE_TOKEN, {
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'billcutter_savings_evidence_record', arguments: args },
      });
      expect(result.status).toBe(200);
      return result.json.result;
    };

    expect((await record(evidence))?.structuredContent).toMatchObject({
      created: true, evidence: { caseId: opaqueCaseId },
    });
    const missing = await record({ ...evidence, caseId: missingCaseId });
    expect(missing?.content?.[0]?.text).toContain(ERR_SENSITIVE_DATA_FORBIDDEN);
    expect(missing?.content?.[0]?.text).not.toContain(missingCaseId);
    const arbitraryId = 'missing-example-case';
    const arbitrary = await record({ ...evidence, caseId: arbitraryId });
    expect(arbitrary?.content?.[0]?.text).toContain('Savings evidence requires a linked');
    expect(arbitrary?.content?.[0]?.text).not.toContain(arbitraryId);
    expect((await record({ ...evidence, observedInvoiceRef: opaqueCaseId }))?.content?.[0]?.text)
      .toContain(ERR_SENSITIVE_DATA_FORBIDDEN);
    expect(store.getSavingsReport().evidenceCount).toBe(1);
  });

  it('returns exact large report totals as decimal strings and preserves them in digest text', async () => {
    const { store, server } = setupServer();
    const { url } = await server.start();
    const { profile } = store.upsertProfile({
      id: 'evidence-service', providerSlug: 'example-isp', country: 'AR', category: 'isp', planLabel: 'Example plan',
      currency: 'ARS', baselineMonthlyMinor: 1000, currentMonthlyMinor: 500,
    });
    const { savingsCase } = store.upsertCase({
      id: 'evidence-case', profileId: profile.id, providerSlug: profile.providerSlug, kind: 'negotiation',
      channel: 'web_chat', status: 'accepted_by_user', achievedMonthlyMinor: 500, validUntil: '2026-06-30',
    });
    store.recordBillVerification({ caseId: savingsCase.id, observedAmountMinor: 500, currency: profile.currency });
    for (const [periodStart, periodEnd] of [['2026-04-01', '2026-04-30'], ['2026-05-01', '2026-05-31']] as const) {
      store.recordSavingsEvidence({
        caseId: savingsCase.id, currency: profile.currency, periodStart, periodEnd,
        observedInvoiceRef: `invoice-${periodStart}`, comparisonInvoiceRef: `comparison-${periodStart}`,
        cadence: 'monthly', complete: true, observedAmountMinor: 0, comparisonAmountMinor: Number.MAX_SAFE_INTEGER,
      });
    }
    const report = await postMcp(url, READ_TOKEN, {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'billcutter_savings_report', arguments: {} },
    });
    expect(report.json.result?.structuredContent).toMatchObject({
      byCurrency: [{
        realizedSavingsMinor: '18014398509481982',
        projectedMonthlySavingsMinor: Number.MAX_SAFE_INTEGER,
        projectedAnnualizedSavingsMinor: '108086391056891892',
      }],
    });
    const digest = await postMcp(url, NOTIFY_TOKEN, {
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'billcutter_digest_enqueue', arguments: {} },
    });
    expect(digest.json.result?.structuredContent?.body).toContain('ARS 18014398509481982 minor units');
    expect(digest.json.result?.structuredContent?.body).toContain('ARS 108086391056891892 minor units/yr');
  });

  it('rejects unsupported verified status and settles an explicitly linked claim through MCP', async () => {
    const { store, server } = setupServer();
    const { url } = await server.start();
    const call = (name: string, args: Record<string, unknown>, token = PROPOSE_TOKEN) => postMcp(url, token, {
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
    });
    const caseInput = { kind: 'negotiation', providerSlug: 'example-isp', channel: 'web_chat', achievedMonthlyMinor: 450_000 };
    const unverified = await call('billcutter_case_upsert', { ...caseInput, status: 'verified' });
    expect(unverified.json.result?.isError).toBe(true);
    expect(store.listCases()).toEqual([]);

    const accepted = await call('billcutter_case_upsert', { ...caseInput, status: 'accepted_by_user' });
    const { verification } = CaseUpsertOutputSchema.parse(accepted.json.result?.structuredContent);
    const record = (args: Record<string, unknown>) => call('billcutter_verification_record', {
      verificationId: verification?.id, observedAmountMinor: 450_000, ...args,
    });
    const overcharge = await record({ observedAmountMinor: 500_000 });
    const disputed = VerificationRecordOutputSchema.parse(overcharge.json.result?.structuredContent);
    const unrelated = disputed.followupCase;
    if (unrelated === null) throw new Error('Expected a linked billing claim');

    const claimId = `case_${LUHN_VALID_PAN}`;
    store.db.prepare(`INSERT INTO cases (id, kind, provider_slug, channel, updated_at)
      VALUES (?, 'billing_claim', ?, ?, ?)`).run(claimId, unrelated.providerSlug, unrelated.channel, unrelated.updatedAt);
    store.db.prepare('UPDATE bill_verifications SET followup_case_id = ? WHERE id = ?')
      .run(claimId, disputed.verification.id);
    const note = 'Credit posted for June.';
    for (const settledClaim of [
      { claimId: unrelated.id, note },
      { claimId: LUHN_VALID_PAN, note },
      { claimId, note: LUHN_VALID_PAN },
      { claimId, note: '   ' },
      { claimId, note, extra: true },
    ]) {
      const invalid = await record({ settledClaim });
      expect(invalid.json.result?.isError ?? (invalid.json.error !== undefined)).toBe(true);
      expect(invalid.json.result?.content?.[0]?.text ?? invalid.json.error?.message).not.toContain(LUHN_VALID_PAN);
    }
    expect(store.getVerificationById(disputed.verification.id)?.status).toBe('discrepancy_opened');
    expect(store.getCaseById(claimId)?.status).toBe('planned');

    const corrected = await record({});
    const verified = VerificationRecordOutputSchema.parse(corrected.json.result?.structuredContent);
    expect(verified).toMatchObject({ verification: { status: 'verified' }, followupCase: null });
    expect(store.getCaseById(claimId)?.status).toBe('planned');
    const settlements = await Promise.all([
      record({ settledClaim: { claimId, note } }),
      record({ settledClaim: { claimId, note: ` ${note} ` } }),
    ]);
    for (const settled of settlements) {
      expect(VerificationRecordOutputSchema.parse(settled.json.result?.structuredContent)).toEqual(verified);
    }
    const cases = await call('billcutter_case_list', { kind: 'billing_claim' }, READ_TOKEN);
    expect(cases.json.result?.structuredContent?.cases).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: claimId, status: 'closed', terms: { untrusted: true, text: `Resolution: ${note}` } }),
      unrelated,
    ]));
  });
});
