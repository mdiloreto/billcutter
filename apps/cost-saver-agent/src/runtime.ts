import type { Logger } from 'pino';
import {
  AgentSdkError,
  assertLoopbackBindHost,
  createAgentLogger,
  createAgentRuntime,
  DEFAULT_DOMAIN_MCP_HOST,
  type AgentRuntime,
  type AgentRuntimeGatewayConfig,
  type AgentRuntimeOutboxConfig,
  type AgentScheduler,
  type CapabilityGateOptions,
  type CapabilityGateResult,
  type DomainMcpServer,
  type DomainMcpTokenConfig,
} from '@whatsapp-agents/sdk';
import { createBillcutterCommandHandler } from './commands.js';
import { createBillcutterDomainTools, createBillcutterMcpServer } from './mcp-server.js';
import {
  createBillcutterNotificationSinks,
  createBillcutterScheduler,
  createBillcutterSchedules,
  DEFAULT_AGENT_ID,
  DEFAULT_RENEWAL_LEAD_DAYS,
  type BillcutterNotificationSinks,
  type BillcutterNotificationSinksConfig,
  type BillcutterScheduleConfig,
} from './scheduler.js';
import { openBillcutterStore, type BillcutterStore } from './store.js';

export interface BillcutterAgentMcpConfig {
  readonly listenHost?: string;
  readonly listenPort: number;
  readonly mcpPath?: string;
  readonly allowedHosts?: readonly string[];
  readonly extraAllowedHosts?: readonly string[];
  readonly maxBodyBytes?: number;
  readonly enableJsonResponse?: boolean;
  readonly tokens: readonly DomainMcpTokenConfig[];
  readonly getHealthStatus?: () => Record<string, unknown>;
}

export interface BillcutterAgentCommandsConfig {
  readonly accountId: string;
  readonly aliasIds?: readonly string[];
  readonly allowedParticipantAliasIds: readonly string[];
  readonly maxAgeMs?: number;
  readonly maxReplyLength?: number;
  readonly stalenessTtlMs?: number;
  readonly waitTimeoutSeconds?: number;
  readonly waitLimit?: number;
}

export interface BillcutterAgentOptions {
  readonly agentId?: string;
  readonly version?: string;
  readonly store?: BillcutterStore;
  readonly dbPath?: string;
  readonly lockPath?: string;
  readonly busyTimeoutMs?: number;
  readonly timezone?: string;
  readonly renewalLeadDays?: number;
  readonly notifications?: Omit<BillcutterNotificationSinksConfig, 'agentId' | 'store' | 'nowMs'>;
  readonly schedules?: Omit<
    BillcutterScheduleConfig,
    'agentId' | 'timezone' | 'renewalLeadDays' | 'nowMs' | 'logger'
  >;
  readonly mcp?: BillcutterAgentMcpConfig;
  readonly gateway?: AgentRuntimeGatewayConfig;
  readonly capabilityGate?: Omit<CapabilityGateOptions, 'logger'>;
  readonly commands?: BillcutterAgentCommandsConfig;
  readonly outbox?: AgentRuntimeOutboxConfig;
  readonly nowMs?: () => number;
  readonly logger?: Logger;
}

export interface BillcutterAgentStartResult {
  readonly mode: 'standalone' | 'gateway';
  readonly capabilityGate: CapabilityGateResult | null;
  readonly mcp?: {
    readonly host: string;
    readonly port: number;
    readonly url: string;
  };
}

export interface BillcutterAgent {
  readonly agentId: string;
  readonly mode: 'standalone' | 'gateway';
  readonly store: BillcutterStore;
  readonly sinks: BillcutterNotificationSinks;
  readonly scheduler: AgentScheduler;
  readonly mcpServer: DomainMcpServer | undefined;
  readonly gatewayRuntime: AgentRuntime | undefined;
  readonly logger: Logger;
  isReady(): boolean;
  start(): Promise<BillcutterAgentStartResult>;
  stop(): Promise<void>;
}

/**
 * Assembles the Billcutter cost-saver agent (`BillcutterStore`, `DeliveryDispatcher`
 * notification sinks, deterministic IANA `AgentScheduler`, hardened loopback `DomainMcpServer`,
 * and optional WhatsApp gateway pull/outbox runtime).
 *
 * When `options.gateway` is omitted, runs cleanly in standalone local mode (Tier 0 / Tier 1)
 * without requiring a live WhatsApp gateway.
 */
export function createBillcutterAgent(options: BillcutterAgentOptions): BillcutterAgent {
  const agentId = (options.agentId ?? DEFAULT_AGENT_ID).trim();
  if (agentId.length === 0) {
    throw new AgentSdkError('ERR_VALIDATION', 'BillcutterAgent agentId must be non-empty');
  }

  const version = options.version ?? '0.1.0';
  const timezone = options.timezone ?? 'UTC';
  const renewalLeadDays = Math.max(
    0,
    Math.trunc(options.renewalLeadDays ?? DEFAULT_RENEWAL_LEAD_DAYS),
  );
  const nowMs = options.nowMs ?? (() => Date.now());
  const logger = options.logger ?? createAgentLogger(agentId);

  const ownsStore = options.store === undefined;
  let store: BillcutterStore;
  if (options.store !== undefined) {
    store = options.store;
  } else if (options.dbPath !== undefined) {
    store = openBillcutterStore({
      dbPath: options.dbPath,
      ...(options.lockPath !== undefined ? { lockPath: options.lockPath } : {}),
      ...(options.busyTimeoutMs !== undefined ? { busyTimeoutMs: options.busyTimeoutMs } : {}),
      nowMs,
      timezone,
    });
  } else {
    throw new AgentSdkError('ERR_VALIDATION', 'createBillcutterAgent requires either store or dbPath');
  }

  let sinks: BillcutterNotificationSinks;
  try {
    sinks = createBillcutterNotificationSinks({
      agentId,
      store: store.agentStore,
      nowMs,
      ...(options.notifications ?? {}),
    });
  } catch (err) {
    if (ownsStore) {
      store.close();
    }
    throw err;
  }

  const scheduleConfig: BillcutterScheduleConfig = {
    agentId,
    timezone,
    renewalLeadDays,
    nowMs,
    logger,
    ...(options.schedules ?? {}),
  };

  if (options.gateway !== undefined) {
    let gatewayRuntime: AgentRuntime;
    try {
      const scheduleDefs = createBillcutterSchedules(store, sinks, scheduleConfig);
      const tools = createBillcutterDomainTools({
        store,
        dispatcher: sinks.dispatcher,
        timezone,
        renewalLeadDays,
        nowMs,
      });

      const pullConfig =
        options.commands !== undefined
          ? {
              accountId: options.commands.accountId,
              ...(options.commands.aliasIds !== undefined
                ? { aliasIds: options.commands.aliasIds }
                : {}),
              onMessage: createBillcutterCommandHandler({
                store,
                allowedParticipantAliasIds: options.commands.allowedParticipantAliasIds,
                ...(options.commands.aliasIds !== undefined
                  ? { allowedAliasIds: options.commands.aliasIds }
                  : {}),
                timezone,
                renewalLeadDays,
                ...(options.commands.maxAgeMs !== undefined
                  ? { maxAgeMs: options.commands.maxAgeMs }
                  : {}),
                ...(options.commands.maxReplyLength !== undefined
                  ? { maxReplyLength: options.commands.maxReplyLength }
                  : {}),
                nowMs,
                logger,
              }),
              ...(options.commands.stalenessTtlMs !== undefined
                ? { stalenessTtlMs: options.commands.stalenessTtlMs }
                : {}),
              ...(options.commands.waitTimeoutSeconds !== undefined
                ? { waitTimeoutSeconds: options.commands.waitTimeoutSeconds }
                : {}),
              ...(options.commands.waitLimit !== undefined
                ? { waitLimit: options.commands.waitLimit }
                : {}),
            }
          : undefined;

      const mcpConfig =
        options.mcp !== undefined
          ? {
              version,
              listenHost: assertLoopbackBindHost(
                options.mcp.listenHost ?? DEFAULT_DOMAIN_MCP_HOST,
              ),
              listenPort: options.mcp.listenPort,
              ...(options.mcp.mcpPath !== undefined ? { mcpPath: options.mcp.mcpPath } : {}),
              ...(options.mcp.allowedHosts !== undefined
                ? { allowedHosts: options.mcp.allowedHosts }
                : {}),
              ...(options.mcp.extraAllowedHosts !== undefined
                ? { extraAllowedHosts: options.mcp.extraAllowedHosts }
                : {}),
              ...(options.mcp.maxBodyBytes !== undefined
                ? { maxBodyBytes: options.mcp.maxBodyBytes }
                : {}),
              ...(options.mcp.enableJsonResponse !== undefined
                ? { enableJsonResponse: options.mcp.enableJsonResponse }
                : {}),
              tokens: options.mcp.tokens,
              tools,
              registerScheduleStatusTool: true,
              getHealthStatus: () => ({
                mode: 'gateway',
                timezone,
                ...(options.mcp?.getHealthStatus?.() ?? {}),
              }),
            }
          : undefined;

      gatewayRuntime = createAgentRuntime({
        agentId,
        store: store.agentStore,
        gateway: options.gateway,
        ...(options.capabilityGate !== undefined
          ? { capabilityGate: options.capabilityGate }
          : {}),
        ...(pullConfig !== undefined ? { pull: pullConfig } : {}),
        ...(options.outbox !== undefined ? { outbox: options.outbox } : {}),
        schedules: scheduleDefs,
        ...(scheduleConfig.tickIntervalMs !== undefined
          ? { schedulerTickIntervalMs: scheduleConfig.tickIntervalMs }
          : {}),
        ...(mcpConfig !== undefined ? { mcp: mcpConfig } : {}),
        nowMs,
        logger,
      });
    } catch (err) {
      if (ownsStore) {
        store.close();
      }
      throw err;
    }

    return {
      agentId,
      mode: 'gateway',
      store,
      sinks,
      scheduler: gatewayRuntime.scheduler,
      mcpServer: gatewayRuntime.mcpServer,
      gatewayRuntime,
      logger,
      isReady(): boolean {
        return gatewayRuntime.isReady();
      },
      async start(): Promise<BillcutterAgentStartResult> {
        const res = await gatewayRuntime.start();
        return {
          mode: 'gateway',
          capabilityGate: res.capabilityGate,
          ...(res.mcp !== undefined ? { mcp: res.mcp } : {}),
        };
      },
      async stop(): Promise<void> {
        try {
          await gatewayRuntime.stop();
        } finally {
          if (ownsStore) {
            store.close();
          }
        }
      },
    };
  }

  // Standalone local mode (Tier 0 / Tier 1): local SQLite + deterministic IANA scheduler + loopback Domain MCP.
  let ready = false;
  let started = false;
  let scheduler: AgentScheduler;
  let mcpServer: DomainMcpServer | undefined;

  try {
    scheduler = createBillcutterScheduler(store, sinks, scheduleConfig);
    if (options.mcp !== undefined) {
      mcpServer = createBillcutterMcpServer({
        agentId,
        version,
        store,
        dispatcher: sinks.dispatcher,
        scheduler,
        timezone,
        renewalLeadDays,
        listenHost: assertLoopbackBindHost(options.mcp.listenHost ?? DEFAULT_DOMAIN_MCP_HOST),
        listenPort: options.mcp.listenPort,
        ...(options.mcp.mcpPath !== undefined ? { mcpPath: options.mcp.mcpPath } : {}),
        ...(options.mcp.allowedHosts !== undefined
          ? { allowedHosts: options.mcp.allowedHosts }
          : {}),
        ...(options.mcp.extraAllowedHosts !== undefined
          ? { extraAllowedHosts: options.mcp.extraAllowedHosts }
          : {}),
        ...(options.mcp.maxBodyBytes !== undefined
          ? { maxBodyBytes: options.mcp.maxBodyBytes }
          : {}),
        ...(options.mcp.enableJsonResponse !== undefined
          ? { enableJsonResponse: options.mcp.enableJsonResponse }
          : {}),
        tokens: options.mcp.tokens,
        getHealthStatus: () => ({
          ready,
          mode: 'standalone',
          timezone,
          pendingOutboxCount: store.agentStore.countOutboxByStatus('pending'),
          ...(options.mcp?.getHealthStatus?.() ?? {}),
        }),
        nowMs,
        logger,
      });
    }
  } catch (err) {
    if (ownsStore) {
      store.close();
    }
    throw err;
  }

  return {
    agentId,
    mode: 'standalone',
    store,
    sinks,
    scheduler,
    mcpServer,
    gatewayRuntime: undefined,
    logger,
    isReady(): boolean {
      return ready;
    },
    async start(): Promise<BillcutterAgentStartResult> {
      if (started) {
        throw new AgentSdkError('ERR_VALIDATION', `BillcutterAgent '${agentId}' is already started`);
      }

      let mcpInfo: { readonly host: string; readonly port: number; readonly url: string } | undefined;
      try {
        if (mcpServer !== undefined) {
          mcpInfo = await mcpServer.start();
        }
        scheduler.start();
        started = true;
        ready = true;
        return {
          mode: 'standalone',
          capabilityGate: null,
          ...(mcpInfo !== undefined ? { mcp: mcpInfo } : {}),
        };
      } catch (err) {
        ready = false;
        scheduler.stop();
        if (mcpInfo !== undefined && mcpServer !== undefined) {
          await Promise.allSettled([mcpServer.stop()]);
        }
        throw err;
      }
    },
    async stop(): Promise<void> {
      ready = false;
      started = false;
      scheduler.stop();
      try {
        if (mcpServer !== undefined) {
          await Promise.allSettled([mcpServer.stop()]);
        }
      } finally {
        if (ownsStore) {
          store.close();
        }
      }
    },
  };
}
