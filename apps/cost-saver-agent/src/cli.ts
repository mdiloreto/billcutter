#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  AgentSdkError,
  assertLoopbackBindHost,
  CLI_EXIT_OK,
  CLI_EXIT_USAGE,
  createAgentLogger,
  DEFAULT_DOMAIN_MCP_HOST,
  isAgentSdkError,
  normalizeAccountRole,
  type AgentRuntimeGatewayConfig,
  type DomainMcpScope,
  type DomainMcpTokenConfig,
} from '@whatsapp-agents/sdk';
import { GmailDiscoveryError, isGmailLabelName, readGmailMessages, type GmailDiscoveryOptions } from './gmail-discovery.js';
import { isOutlookFolderId, readOutlookMessages, resolveOutlookWindow, type OutlookDiscoveryOptions } from './outlook-discovery.js';
import { reconcile } from './reconcile.js';
import { createBillcutterAgent, type BillcutterAgentOptions } from './runtime.js';
import {
  createBillcutterNotificationSinks,
  createBillcutterScheduler,
  DEFAULT_AGENT_ID,
  DEFAULT_RENEWAL_LEAD_DAYS,
  dispatchConfiguredDigest,
  type BillcutterWhatsAppSinkConfig,
} from './scheduler.js';
import { isValidIsoDate, openBillcutterStore } from './store.js';

export const DEFAULT_BILLCUTTER_PORT = 8796;
export const DEFAULT_BILLCUTTER_DB_PATH = './data/billcutter.sqlite';

interface ParsedLedgerArgs {
  readonly command: 'help' | 'serve' | 'digest';
  readonly checkExpiries: boolean;
  readonly providerSlug?: string;
  readonly asOfDate?: string;
}

export type ParsedCliArgs = ParsedLedgerArgs | {
  readonly command: 'reconcile';
  readonly checkExpiries: false;
  readonly options: { rule: string; mail: string; apply?: string };
} | {
  readonly command: 'outlook';
  readonly checkExpiries: false;
  readonly outlook: OutlookDiscoveryOptions;
} | {
  readonly command: 'gmail';
  readonly checkExpiries: false;
  readonly gmail: GmailDiscoveryOptions;
};

export function formatCliHelp(): string {
  return [
    'Usage:',
    '  billcutter-cli serve',
    '  billcutter-cli digest [--check-expiries] [--provider <slug>] [--as-of <YYYY-MM-DD>]',
    '  billcutter-cli outlook --folder <Graph folder ID> --since <UTC date or timestamp> [--until <exclusive UTC date or timestamp>] [--limit <n>]',
    '    Outlook dates use YYYY-MM-DD or YYYY-MM-DDTHH:MM:SSZ.',
    '  billcutter-cli gmail --label <exact Gmail label name> --since <YYYY-MM-DD> [--limit <n>] [--bodies]',
    '  billcutter-cli reconcile --rule <path> --mail <path or -> [--apply <reviewed SHA-256 digest>]',
    '  billcutter-cli --help',
    '',
    'Environment variables:',
    '  BILLCUTTER_HOST                      Loopback bind host (127.0.0.1 or ::1; default 127.0.0.1)',
    '  BILLCUTTER_PORT                      MCP HTTP port (default 8796)',
    '  BILLCUTTER_DB_PATH                   SQLite database path (default ./data/billcutter.sqlite)',
    '  TZ                                   IANA timezone for deterministic schedules (default UTC)',
    '  LOG_LEVEL                            Pino log level (default info)',
    '  BILLCUTTER_RENEWAL_LEAD_DAYS         Days before discount expiry to alert (default 15)',
    '  BILLCUTTER_READ_TOKEN(_FILE)         Bearer token for read scope',
    '  BILLCUTTER_PROPOSE_TOKEN(_FILE)      Bearer token for read+propose scopes',
    '  BILLCUTTER_NOTIFY_TOKEN(_FILE)       Bearer token for read+notify scopes',
    '  BILLCUTTER_OUTLOOK_TOKEN(_FILE)      Externally issued Microsoft Graph mail access token',
    '  BILLCUTTER_GWSCLI_BIN                Absolute path to the installed Google Workspace CLI',
    '  BILLCUTTER_GWSCLI_CONFIG_HOME        Separate owner-private Google Workspace CLI config directory',
    '  BILLCUTTER_ICS_PATH                  Optional RFC 5545 .ics export file path',
    '  WA_GATEWAY_URL                       Optional WhatsApp gateway MCP endpoint URL',
    '  WA_REACTIVE_TOKEN(_FILE)             Optional WhatsApp reactive gateway token',
    '  WA_PROACTIVE_TOKEN(_FILE)            Optional WhatsApp proactive send-only gateway token',
    '  BILLCUTTER_NOTIFY_ACCOUNT_ID         Optional WhatsApp account ID for proactive notifications',
    '  BILLCUTTER_NOTIFY_ALIAS_ID           Optional WhatsApp alias ID for proactive notifications',
    '  BILLCUTTER_NOTIFY_ACCOUNT_ROLE       Account role for notifications: bot | personal (default bot)',
    '  BILLCUTTER_NOTIFY_CHANNEL_MODE       Notification channel mode: bot-group | bot-dm (default bot-group)',
    '  BILLCUTTER_ALLOW_PERSONAL_RECURRING_OVERRIDE  Set true only for explicit personal-role override',
    '  BILLCUTTER_ALLOWED_PARTICIPANT_ALIAS_IDS      Comma-separated owner participant alias IDs for WA commands',
    '  BILLCUTTER_PULL_ALIAS_IDS            Optional comma-separated chat alias IDs for WA command pull loop',
  ].join('\n');
}

function parseOutlookArgs(args: readonly string[]): OutlookDiscoveryOptions {
  let values: { folder?: string; since?: string; until?: string; limit?: string };
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        folder: { type: 'string' }, since: { type: 'string' }, until: { type: 'string' }, limit: { type: 'string' },
      },
    }));
  } catch {
    throw new AgentSdkError('ERR_VALIDATION', 'Expected Outlook options --folder, --since, and optional --until and --limit.');
  }

  if (values.folder === undefined || !isOutlookFolderId(values.folder)) {
    throw new AgentSdkError('ERR_VALIDATION', '--folder requires a Microsoft Graph mail folder ID.');
  }
  const since = values.since ?? '';
  resolveOutlookWindow(since, values.until);
  const limit = values.limit === undefined ? 25 : Number(values.limit);
  if ((values.limit !== undefined && !/^\d+$/.test(values.limit)) || limit < 1 || limit > 100) {
    throw new AgentSdkError('ERR_VALIDATION', '--limit must be an integer between 1 and 100.');
  }
  return { folder: values.folder, since, ...(values.until === undefined ? {} : { until: values.until }), limit };
}

function parseGmailArgs(args: readonly string[]): GmailDiscoveryOptions {
  let values: { label?: string; since?: string; limit?: string; bodies?: boolean };
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        label: { type: 'string' },
        since: { type: 'string' },
        limit: { type: 'string' },
        bodies: { type: 'boolean' },
      },
    }));
  } catch {
    throw new AgentSdkError('ERR_VALIDATION', 'Expected Gmail options --label, --since, and optional --limit and --bodies.');
  }

  if (values.label === undefined || !isGmailLabelName(values.label)) {
    throw new AgentSdkError('ERR_VALIDATION', '--label requires an exact Gmail label name without control characters, quotes or backslashes.');
  }
  if (values.since === undefined || !isValidIsoDate(values.since)) {
    throw new AgentSdkError('ERR_VALIDATION', '--since requires a valid YYYY-MM-DD date.');
  }
  const limit = values.limit === undefined ? 25 : Number(values.limit);
  if ((values.limit !== undefined && !/^\d+$/.test(values.limit)) || limit < 1 || limit > 100) {
    throw new AgentSdkError('ERR_VALIDATION', '--limit must be an integer between 1 and 100.');
  }
  return { label: values.label, since: values.since, limit, bodies: values.bodies ?? false };
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  if (argv.length === 0) {
    return { command: 'help', checkExpiries: false };
  }

  const first = argv[0];
  if (first === '--help' || first === '-h' || first === 'help') {
    return { command: 'help', checkExpiries: false };
  }

  if (first === 'serve') {
    if (argv.includes('--help') || argv.includes('-h')) {
      return { command: 'help', checkExpiries: false };
    }
    return { command: 'serve', checkExpiries: false };
  }

  if (first === 'reconcile') {
    if (argv.includes('--help') || argv.includes('-h')) {
      return { command: 'help', checkExpiries: false };
    }
    try {
      const { values } = parseArgs({
        args: argv.slice(1),
        options: { rule: { type: 'string' }, mail: { type: 'string' }, apply: { type: 'string' } },
      });
      const { rule, mail, apply } = values;
      if (rule && rule !== '-' && mail && (apply === undefined || /^[a-f0-9]{64}$/.test(apply))) {
        return { command: 'reconcile', checkExpiries: false, options: { rule, mail, apply } };
      }
    } catch {
      // Never echo private paths or malformed arguments.
    }
    throw new AgentSdkError('ERR_VALIDATION', 'Expected --rule, --mail and optional --apply with a reviewed digest.');
  }

  if (first === 'outlook') {
    if (argv.includes('--help') || argv.includes('-h')) {
      return { command: 'help', checkExpiries: false };
    }
    return { command: 'outlook', checkExpiries: false, outlook: parseOutlookArgs(argv.slice(1)) };
  }

  if (first === 'gmail') {
    if (argv.includes('--help') || argv.includes('-h')) {
      return { command: 'help', checkExpiries: false };
    }
    return { command: 'gmail', checkExpiries: false, gmail: parseGmailArgs(argv.slice(1)) };
  }

  if (first === 'digest') {
    if (argv.includes('--help') || argv.includes('-h')) {
      return { command: 'help', checkExpiries: false };
    }
    let checkExpiries = false;
    let providerSlug: string | undefined;
    let asOfDate: string | undefined;

    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i];
      if (arg === '--check-expiries') {
        checkExpiries = true;
      } else if (arg === '--provider') {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new AgentSdkError('ERR_VALIDATION', '--provider requires a value');
        }
        providerSlug = next;
        i += 1;
      } else if (arg === '--as-of') {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new AgentSdkError('ERR_VALIDATION', '--as-of requires a YYYY-MM-DD date');
        }
        asOfDate = next;
        i += 1;
      } else {
        throw new AgentSdkError('ERR_VALIDATION', `Unknown flag for digest: '${arg ?? ''}'`);
      }
    }

    return {
      command: 'digest',
      checkExpiries,
      ...(providerSlug !== undefined ? { providerSlug } : {}),
      ...(asOfDate !== undefined ? { asOfDate } : {}),
    };
  }

  throw new AgentSdkError(
    'ERR_VALIDATION',
    `Unknown command '${first ?? ''}'. Expected 'serve', 'digest', 'outlook', 'gmail', or '--help'.`,
  );
}

function readEnvTrimmed(env: Readonly<Record<string, string | undefined>>, key: string): string | undefined {
  const value = env[key]?.trim();
  return value !== undefined && value.length > 0 ? value : undefined;
}

function parseBooleanEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): boolean {
  return readEnvTrimmed(env, key)?.toLowerCase() === 'true';
}

function parseIntEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = readEnvTrimmed(env, key);
  if (raw === undefined) {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    throw new AgentSdkError('ERR_VALIDATION', `${key} must be an integer between ${min} and ${max}`);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new AgentSdkError('ERR_VALIDATION', `${key} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function parseCsvEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): readonly string[] | undefined {
  const raw = readEnvTrimmed(env, key);
  if (raw === undefined) {
    return undefined;
  }
  const items = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return items.length > 0 ? items : undefined;
}

function buildTokenConfigsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  allowInsecureTokenFiles: boolean,
): readonly DomainMcpTokenConfig[] {
  const specs: readonly {
    readonly principal: string;
    readonly tokenKey: string;
    readonly tokenFileKey: string;
    readonly scopes: readonly DomainMcpScope[];
  }[] = [
    {
      principal: 'billcutter-read',
      tokenKey: 'BILLCUTTER_READ_TOKEN',
      tokenFileKey: 'BILLCUTTER_READ_TOKEN_FILE',
      scopes: ['read'],
    },
    {
      principal: 'billcutter-propose',
      tokenKey: 'BILLCUTTER_PROPOSE_TOKEN',
      tokenFileKey: 'BILLCUTTER_PROPOSE_TOKEN_FILE',
      scopes: ['read', 'propose'],
    },
    {
      principal: 'billcutter-notify',
      tokenKey: 'BILLCUTTER_NOTIFY_TOKEN',
      tokenFileKey: 'BILLCUTTER_NOTIFY_TOKEN_FILE',
      scopes: ['read', 'notify'],
    },
  ];

  const tokens: DomainMcpTokenConfig[] = [];
  for (const spec of specs) {
    const tokenFile = readEnvTrimmed(env, spec.tokenFileKey);
    const token = readEnvTrimmed(env, spec.tokenKey);
    if (tokenFile !== undefined) {
      tokens.push({
        principal: spec.principal,
        scopes: spec.scopes,
        tokenFile,
        allowInsecureTokenFilePermissions: allowInsecureTokenFiles,
      });
    } else if (token !== undefined) {
      tokens.push({
        principal: spec.principal,
        scopes: spec.scopes,
        token,
      });
    }
  }

  if (tokens.length === 0) {
    throw new AgentSdkError(
      'ERR_UNAUTHORIZED',
      'At least one bearer token must be configured via BILLCUTTER_READ_TOKEN(_FILE), BILLCUTTER_PROPOSE_TOKEN(_FILE), or BILLCUTTER_NOTIFY_TOKEN(_FILE)',
    );
  }

  return tokens;
}

function buildWhatsAppSinkFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): BillcutterWhatsAppSinkConfig | undefined {
  const accountId = readEnvTrimmed(env, 'BILLCUTTER_NOTIFY_ACCOUNT_ID');
  const aliasId = readEnvTrimmed(env, 'BILLCUTTER_NOTIFY_ALIAS_ID');
  if (accountId === undefined && aliasId === undefined) {
    return undefined;
  }
  if (accountId === undefined || aliasId === undefined) {
    throw new AgentSdkError(
      'ERR_VALIDATION',
      'Both BILLCUTTER_NOTIFY_ACCOUNT_ID and BILLCUTTER_NOTIFY_ALIAS_ID must be set together',
    );
  }

  const rawMode = readEnvTrimmed(env, 'BILLCUTTER_NOTIFY_CHANNEL_MODE') ?? 'bot-group';
  if (rawMode !== 'bot-group' && rawMode !== 'bot-dm') {
    throw new AgentSdkError(
      'ERR_VALIDATION',
      `Invalid BILLCUTTER_NOTIFY_CHANNEL_MODE '${rawMode}'; expected 'bot-group' or 'bot-dm'`,
    );
  }

  const rawRole = readEnvTrimmed(env, 'BILLCUTTER_NOTIFY_ACCOUNT_ROLE');
  const accountRole = normalizeAccountRole(rawRole as 'bot' | 'personal' | undefined);
  const allowPersonalRecurringOverride = parseBooleanEnv(
    env,
    'BILLCUTTER_ALLOW_PERSONAL_RECURRING_OVERRIDE',
  );

  return {
    mode: rawMode,
    accountId,
    aliasId,
    accountRole,
    allowPersonalRecurringOverride,
  };
}

function buildGatewayConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  allowInsecureTokenFiles: boolean,
): AgentRuntimeGatewayConfig | undefined {
  const endpointUrl = readEnvTrimmed(env, 'WA_GATEWAY_URL');
  if (endpointUrl === undefined) {
    return undefined;
  }

  const reactiveToken = readEnvTrimmed(env, 'WA_REACTIVE_TOKEN');
  const reactiveTokenFile = readEnvTrimmed(env, 'WA_REACTIVE_TOKEN_FILE');
  const proactiveToken = readEnvTrimmed(env, 'WA_PROACTIVE_TOKEN');
  const proactiveTokenFile = readEnvTrimmed(env, 'WA_PROACTIVE_TOKEN_FILE');

  return {
    endpointUrl,
    ...(reactiveToken !== undefined ? { reactiveToken } : {}),
    ...(reactiveTokenFile !== undefined ? { reactiveTokenFile } : {}),
    ...(proactiveToken !== undefined ? { proactiveToken } : {}),
    ...(proactiveTokenFile !== undefined ? { proactiveTokenFile } : {}),
    allowInsecureTokenFilePermissions: allowInsecureTokenFiles,
  };
}

export function resolveServeOptionsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): BillcutterAgentOptions {
  const listenHost = assertLoopbackBindHost(
    readEnvTrimmed(env, 'BILLCUTTER_HOST') ?? DEFAULT_DOMAIN_MCP_HOST,
  );
  const listenPort = parseIntEnv(env, 'BILLCUTTER_PORT', DEFAULT_BILLCUTTER_PORT, 0, 65535);
  const dbPath = readEnvTrimmed(env, 'BILLCUTTER_DB_PATH') ?? DEFAULT_BILLCUTTER_DB_PATH;
  const timezone = readEnvTrimmed(env, 'TZ') ?? 'UTC';
  const logLevel = readEnvTrimmed(env, 'LOG_LEVEL') ?? 'info';
  const renewalLeadDays = parseIntEnv(
    env,
    'BILLCUTTER_RENEWAL_LEAD_DAYS',
    DEFAULT_RENEWAL_LEAD_DAYS,
    0,
    365,
  );
  const allowInsecureTokenFiles = parseBooleanEnv(env, 'BILLCUTTER_ALLOW_INSECURE_TOKEN_FILES');
  const icsPath = readEnvTrimmed(env, 'BILLCUTTER_ICS_PATH');
  const tokens = buildTokenConfigsFromEnv(env, allowInsecureTokenFiles);
  const whatsappSink = buildWhatsAppSinkFromEnv(env);
  const gateway = buildGatewayConfigFromEnv(env, allowInsecureTokenFiles);
  const allowedParticipants = parseCsvEnv(env, 'BILLCUTTER_ALLOWED_PARTICIPANT_ALIAS_IDS');
  const pullAliasIds = parseCsvEnv(env, 'BILLCUTTER_PULL_ALIAS_IDS');
  const notifyAccountId = readEnvTrimmed(env, 'BILLCUTTER_NOTIFY_ACCOUNT_ID');
  if (gateway !== undefined && readEnvTrimmed(env, 'BILLCUTTER_PULL_ALIAS_IDS') !== undefined && pullAliasIds === undefined) {
    throw new AgentSdkError('ERR_VALIDATION', 'BILLCUTTER_PULL_ALIAS_IDS must contain at least one alias.');
  }

  const commands =
    gateway !== undefined && notifyAccountId !== undefined && allowedParticipants !== undefined
      ? {
          accountId: notifyAccountId,
          ...(pullAliasIds !== undefined ? { aliasIds: pullAliasIds } : {}),
          allowedParticipantAliasIds: allowedParticipants,
        }
      : undefined;

  return {
    agentId: DEFAULT_AGENT_ID,
    dbPath,
    timezone,
    renewalLeadDays,
    notifications: {
      enableMcpPull: true,
      enableDashboard: true,
      ics: {
        enabled: true,
        ...(icsPath !== undefined ? { outputPath: icsPath } : {}),
      },
      ...(whatsappSink !== undefined ? { whatsapp: whatsappSink } : {}),
    },
    mcp: {
      listenHost,
      listenPort,
      tokens,
    },
    ...(gateway !== undefined
      ? {
          gateway,
          capabilityGate: {
            mode: 'strict',
            ...(pullAliasIds !== undefined ? { expectedReadAliasIds: pullAliasIds } : {}),
          },
        }
      : {}),
    ...(commands !== undefined ? { commands } : {}),
    logger: createAgentLogger(DEFAULT_AGENT_ID, logLevel),
  };
}

export async function runDigestOneshot(
  parsed: ParsedLedgerArgs,
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const dbPath = readEnvTrimmed(env, 'BILLCUTTER_DB_PATH') ?? DEFAULT_BILLCUTTER_DB_PATH;
  const timezone = readEnvTrimmed(env, 'TZ') ?? 'UTC';
  const renewalLeadDays = parseIntEnv(
    env,
    'BILLCUTTER_RENEWAL_LEAD_DAYS',
    DEFAULT_RENEWAL_LEAD_DAYS,
    0,
    365,
  );
  const icsPath = readEnvTrimmed(env, 'BILLCUTTER_ICS_PATH');
  const whatsappSink = buildWhatsAppSinkFromEnv(env);

  const store = openBillcutterStore({ dbPath, timezone });
  try {
    const sinks = createBillcutterNotificationSinks({
      agentId: DEFAULT_AGENT_ID,
      store: store.agentStore,
      enableMcpPull: true,
      enableDashboard: true,
      ics: {
        enabled: true,
        ...(icsPath !== undefined ? { outputPath: icsPath } : {}),
      },
      ...(whatsappSink !== undefined ? { whatsapp: whatsappSink } : {}),
    });

    const tickSummary = parsed.checkExpiries
      ? createBillcutterScheduler(store, sinks, {
          agentId: DEFAULT_AGENT_ID,
          timezone,
          renewalLeadDays,
        }).tickOnce()
      : null;

    const digestResult = await dispatchConfiguredDigest(store, sinks.dispatcher, {
      timezone,
      renewalLeadDays,
      ...(parsed.providerSlug !== undefined ? { providerSlug: parsed.providerSlug } : {}),
      ...(parsed.asOfDate !== undefined ? { asOfDate: parsed.asOfDate } : {}),
    });

    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        eventId: digestResult.event.eventId,
        asOfDate: digestResult.asOfDate,
        upcomingRenewalsCount: digestResult.upcomingRenewalsCount,
        overdueVerificationsCount: digestResult.overdueVerificationsCount,
        matchedOpportunitiesCount: digestResult.matchedOpportunitiesCount,
        dispatchedCount: digestResult.summary.dispatchedCount,
        deduplicatedCount: digestResult.summary.deduplicatedCount,
        errorCount: digestResult.summary.errorCount,
        ...(tickSummary !== null ? { scheduleTick: tickSummary } : {}),
      })}\n`,
    );
  } finally {
    store.close();
  }
}

export async function runCli(
  argv: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<number> {
  let parsed: ParsedCliArgs;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n\n${formatCliHelp()}\n`);
    return CLI_EXIT_USAGE;
  }

  if (parsed.command === 'help') {
    process.stdout.write(`${formatCliHelp()}\n`);
    return CLI_EXIT_OK;
  }

  if (parsed.command === 'reconcile') {
    const dbPath = readEnvTrimmed(env, 'BILLCUTTER_DB_PATH') ?? DEFAULT_BILLCUTTER_DB_PATH;
    const result = reconcile(parsed.options, dbPath, readEnvTrimmed(env, 'TZ') ?? 'UTC');
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.status === 'review' ? 1 : CLI_EXIT_OK;
  }

  if (parsed.command === 'outlook') {
    try {
      const messages = await readOutlookMessages(parsed.outlook, env);
      process.stdout.write(`${JSON.stringify(messages)}\n`);
      return CLI_EXIT_OK;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Microsoft Graph request failed.';
      process.stderr.write(`Billcutter Outlook discovery failed: ${message}\n`);
      return 1;
    }
  }

  if (parsed.command === 'gmail') {
    try {
      const result = await readGmailMessages(parsed.gmail, env);
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return CLI_EXIT_OK;
    } catch (err) {
      const message = err instanceof GmailDiscoveryError ? err.message : 'Unable to complete the local read.';
      process.stderr.write(`Billcutter Gmail discovery failed: ${message}\n`);
      return 1;
    }
  }

  if (parsed.command === 'digest') {
    try {
      await runDigestOneshot(parsed, env);
      return CLI_EXIT_OK;
    } catch (err) {
      const message = isAgentSdkError(err)
        ? `[${err.code}] ${err.message}`
        : err instanceof Error
          ? err.message
          : String(err);
      process.stderr.write(`Billcutter digest failed: ${message}\n`);
      return 1;
    }
  }

  try {
    const serveOptions = resolveServeOptionsFromEnv(env);
    const agent = createBillcutterAgent(serveOptions);
    const started = await agent.start().catch(async (err: unknown) => {
      await agent.stop();
      if (serveOptions.gateway !== undefined) {
        const prefix = isAgentSdkError(err) ? `[${err.code}] ` : '';
        throw new Error(`${prefix}Check the gateway configuration and the reactive token alias scope.`, { cause: err });
      }
      throw err;
    });

    agent.logger.info(
      {
        event: 'billcutter_agent_started',
        mode: started.mode,
        url: started.mcp?.url ?? null,
      },
      'Billcutter cost-saver agent started',
    );

    await new Promise<void>((resolveStop) => {
      let shuttingDown = false;
      const shutdown = (signal: string): void => {
        if (shuttingDown) {
          return;
        }
        shuttingDown = true;
        agent.logger.info({ event: 'billcutter_agent_stopping', signal }, 'Shutting down Billcutter agent');
        void agent.stop().finally(() => {
          process.removeListener('SIGINT', onSigInt);
          process.removeListener('SIGTERM', onSigTerm);
          resolveStop();
        });
      };

      const onSigInt = (): void => {
        shutdown('SIGINT');
      };
      const onSigTerm = (): void => {
        shutdown('SIGTERM');
      };

      process.once('SIGINT', onSigInt);
      process.once('SIGTERM', onSigTerm);
    });

    return CLI_EXIT_OK;
  } catch (err) {
    const message = isAgentSdkError(err)
      ? `[${err.code}] ${err.message}`
      : err instanceof Error
        ? err.message
        : String(err);
    process.stderr.write(`Billcutter serve failed: ${message}\n`);
    return 1;
  }
}

function matchesCliEntryPoint(): boolean {
  const entryPoint = process.argv[1];
  if (entryPoint === undefined) return false;
  if (import.meta.url === pathToFileURL(entryPoint).href) return true;

  try {
    // npm may launch through a symlink.
    return import.meta.url === pathToFileURL(realpathSync(entryPoint)).href;
  } catch {
    return false;
  }
}

if (matchesCliEntryPoint()) {
  void runCli().then((code) => {
    process.exitCode = code;
  });
}
