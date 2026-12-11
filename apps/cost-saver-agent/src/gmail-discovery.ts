import { execFile } from 'node:child_process';
import { accessSync, constants, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { wrapUntrustedText } from '@whatsapp-agents/sdk';
import { z } from 'zod';

const SCOPE_PREFIX = 'https://www.googleapis.com/auth/';
const REQUIRED_SCOPES = ['gmail.labels.readonly', 'gmail.messages.readonly'];
const ALLOWED_SCOPES = new Set([...REQUIRED_SCOPES, 'userinfo.email', 'userinfo.profile']);
const SCOPE_HEADING = 'Granted the following scopes:';
const PAGE_SIZE = 50;
const MAX_PAGES = 20;
const MAX_THREADS = 200;
const MAX_MESSAGES = 2_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;
const RUN_TIMEOUT_MS = 120_000;
const MAX_HEADER_CHARS = 1_024;
const MAX_BODY_CHARS = 16_384;
const DAY_MS = 86_400_000;

const IdSchema = z.string().max(256).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
const CompleteResponse = { omittedContent: z.never().optional(), error: z.never().optional() };
const LabelsSchema = z.object({
  ...CompleteResponse,
  labels: z.array(z.object({
    labelId: IdSchema,
    name: z.string(),
    labelType: z.enum(['USER', 'SYSTEM']),
  })).optional(),
});
const SearchPageSchema = z.object({
  ...CompleteResponse,
  threads: z.array(z.object({
    ...CompleteResponse,
    id: IdSchema,
    messageCount: z.int().positive().optional(),
  })).max(PAGE_SIZE).optional(),
  nextPageToken: z.string().min(1).max(4_096).regex(/^[!-~]+$/).optional(),
  resultCountEstimate: z.string().regex(/^\d{1,19}$/).optional(),
});
const MessageMetadataSchema = z.object({
  ...CompleteResponse,
  id: IdSchema,
  threadId: IdSchema,
  labelIds: z.array(IdSchema),
  internalDate: z.string().regex(/^-?\d{1,15}$/).transform(Number),
  sender: z.string().optional(),
});
const ThreadSchema = z.object({
  ...CompleteResponse,
  id: IdSchema,
  messageCount: z.int().positive(),
  messages: z.array(MessageMetadataSchema).max(MAX_MESSAGES),
});
const MessageSchema = MessageMetadataSchema.extend({
  subject: z.string().optional(),
  plaintextBody: z.string().optional(),
  attachmentIds: z.array(z.string()).optional(),
  attachments: z.array(z.object({})).optional(),
});

type Env = Readonly<Record<string, string | undefined>>;
type RunGws = (args: readonly string[]) => Promise<string>;
type MessageMetadata = z.infer<typeof MessageMetadataSchema>;

export interface GmailDiscoveryOptions {
  readonly label: string;
  readonly since: string;
  readonly limit: number;
  readonly bodies: boolean;
}

export class GmailDiscoveryError extends Error {}

export function isGmailLabelName(value: string): boolean {
  return value.trim().length > 0 && value.length <= 1_024 && !/['"\\\p{C}\p{Zl}\p{Zp}]/u.test(value);
}

function overlaps(left: string, right: string): boolean {
  const path = relative(left, right);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
}

function canonicalIfPresent(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function resolveGwsBinary(path: string | undefined): string {
  try {
    if (path && isAbsolute(path)) {
      const binary = realpathSync(path);
      if (statSync(binary).isFile()) {
        accessSync(binary, constants.X_OK);
        return binary;
      }
    }
  } catch {
    // OS errors may include the path supplied by the caller.
  }
  throw new GmailDiscoveryError('Set BILLCUTTER_GWSCLI_BIN to an absolute executable file path.');
}

function hasSeparateConfigStorage(configHome: string): boolean {
  const path = join(configHome, 'gwscli');
  const config = lstatSync(path, { throwIfNoEntry: false });
  return config === undefined || (config.isDirectory() && readdirSync(path, { withFileTypes: true }).every(entry =>
    entry.isFile() && lstatSync(join(path, entry.name)).nlink === 1,
  ));
}

function resolveConfigHome(env: Env): string {
  const configured = env.BILLCUTTER_GWSCLI_CONFIG_HOME;
  try {
    if (configured && isAbsolute(configured)) {
      const configHome = realpathSync(configured);
      const owner = userInfo();
      const stat = statSync(configHome);
      const normalConfigs = [join(owner.homedir, '.config')];
      if (env.HOME && isAbsolute(env.HOME)) {
        normalConfigs.push(join(env.HOME, '.config'));
      }
      if (env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)) {
        normalConfigs.push(env.XDG_CONFIG_HOME);
      }
      const separate = normalConfigs.every(path => {
        const normal = canonicalIfPresent(path);
        return !overlaps(normal, configHome) && !overlaps(configHome, normal);
      });
      if (separate && stat.isDirectory() && stat.uid === owner.uid && (stat.mode & 0o077) === 0 &&
          hasSeparateConfigStorage(configHome)) {
        return configHome;
      }
    }
  } catch {
    // Keep private filesystem paths out of errors.
  }
  throw new GmailDiscoveryError(
    'Set BILLCUTTER_GWSCLI_CONFIG_HOME to a separate owner-private directory outside the normal config tree.',
  );
}

function createGwsRunner(binary: string, home: string, configHome: string, deadline: number): RunGws {
  return async args => {
    const timeout = Math.min(REQUEST_TIMEOUT_MS, Math.ceil(deadline - performance.now()));
    if (timeout <= 0) {
      throw new GmailDiscoveryError('Gmail discovery exceeded its time budget.');
    }
    return new Promise((resolve, reject) => {
      const child = execFile(binary, args, {
        cwd: home,
        env: { HOME: home, XDG_CONFIG_HOME: configHome, LC_ALL: 'C', GWSCLI_TELEMETRY_ENABLED: '0' },
        maxBuffer: MAX_RESPONSE_BYTES,
        timeout,
        killSignal: 'SIGKILL',
      }, (error, stdout, stderr) => {
        if (error || stderr.trim() !== '') {
          reject(new GmailDiscoveryError('gwscli did not complete a read within the allowed limits.'));
        } else {
          resolve(stdout);
        }
      });
      child.stdin?.destroy();
    });
  };
}

async function verifyScopes(run: RunGws): Promise<void> {
  const lines = (await run(['auth', 'status'])).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const scopes = new Set<string>();
  const prefix = `- ${SCOPE_PREFIX}`;
  let summaryStart = 1;
  for (const line of lines.slice(1)) {
    if (!line.startsWith(prefix)) {
      break;
    }
    scopes.add(line.slice(prefix.length));
    summaryStart += 1;
  }
  const validProfileSummary = lines.slice(summaryStart).every(line =>
    line.startsWith('Logged in as ') || /^\{"name":.*\}$/.test(line),
  );
  if (lines[0] !== SCOPE_HEADING || !validProfileSummary ||
      !REQUIRED_SCOPES.every(scope => scopes.has(scope)) ||
      [...scopes].some(scope => !ALLOWED_SCOPES.has(scope))) {
    throw new GmailDiscoveryError('gwscli must report the required Gmail read-only scopes and no unexpected grants.');
  }
}

async function gmailResponse<T extends object>(run: RunGws, schema: z.ZodType<T>, args: readonly string[]): Promise<T> {
  const text = await run(['gmail', ...args]);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new GmailDiscoveryError('gwscli returned invalid Gmail JSON.');
  }
  const response = schema.safeParse(json);
  if (!response.success ||
      (Object.keys(response.data).length === 0 && Object.keys(json as object).length > 0)) {
    throw new GmailDiscoveryError('gwscli returned incomplete or invalid Gmail data.');
  }
  return response.data;
}

async function findLabel(run: RunGws, name: string): Promise<string> {
  const { labels = [] } = await gmailResponse(run, LabelsSchema, ['list_labels']);
  const matches = labels.filter(label => label.name === name);
  const label = matches[0];
  if (matches.length !== 1 || label?.labelType !== 'USER' ||
      labels.some(other => other !== label && other.labelId === label.labelId)) {
    throw new GmailDiscoveryError('No unique user Gmail label matched --label exactly.');
  }
  return label.labelId;
}

async function searchThreads(run: RunGws, query: string) {
  const threads = new Map<string, number | undefined>();
  const seenTokens = new Set<string>();
  let pageToken: string | undefined;
  let estimatedMinimum = 0n;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await gmailResponse(run, SearchPageSchema, [
      'search_threads', '--view', 'THREAD_VIEW_IDS_ONLY', '--query', query, '--pageSize', String(PAGE_SIZE),
      ...(pageToken === undefined ? [] : [`--pageToken=${pageToken}`]),
    ]);
    for (const thread of result.threads ?? []) {
      if (threads.has(thread.id) || threads.size >= MAX_THREADS) {
        throw new GmailDiscoveryError('Gmail search repeated a thread or exceeded the thread limit.');
      }
      threads.set(thread.id, thread.messageCount);
    }
    const estimate = BigInt(result.resultCountEstimate ?? 0);
    if (estimate > estimatedMinimum) {
      estimatedMinimum = estimate;
    }
    pageToken = result.nextPageToken;
    if (pageToken === undefined) {
      if (estimatedMinimum > threads.size) {
        throw new GmailDiscoveryError('Gmail search reported more results than it returned.');
      }
      return threads;
    }
    if (seenTokens.has(pageToken)) {
      throw new GmailDiscoveryError('Gmail search repeated a continuation token.');
    }
    seenTokens.add(pageToken);
  }
  throw new GmailDiscoveryError('Gmail search exceeded the page limit.');
}

function isInScope(message: MessageMetadata, labelId: string, since: number, until: number): boolean {
  return message.labelIds.includes(labelId) && message.internalDate >= since && message.internalDate < until;
}

function gmailCalendarDate(time: number): string {
  return new Date(time).toISOString().slice(0, 10).replaceAll('-', '/');
}

async function resolveMessages(
  run: RunGws,
  threads: ReadonlyMap<string, number | undefined>,
  labelId: string,
  since: number,
  until: number,
) {
  const matching: MessageMetadata[] = [];
  const seenIds = new Set<string>();
  for (const [threadId, searchCount] of threads) {
    const thread = await gmailResponse(run, ThreadSchema, [
      'get_thread', `--threadId=${threadId}`, '--messageFormat', 'METADATA_ONLY',
    ]);
    if (thread.id !== threadId || thread.messageCount !== thread.messages.length ||
        (searchCount !== undefined && searchCount > thread.messageCount) ||
        seenIds.size + thread.messageCount > MAX_MESSAGES) {
      throw new GmailDiscoveryError('Gmail returned inconsistent thread metadata or exceeded the message limit.');
    }
    for (const message of thread.messages) {
      if (message.threadId !== threadId || seenIds.has(message.id)) {
        throw new GmailDiscoveryError('Gmail returned inconsistent message metadata.');
      }
      seenIds.add(message.id);
      if (isInScope(message, labelId, since, until)) {
        matching.push(message);
      }
    }
  }
  return matching.sort((left, right) =>
    right.internalDate - left.internalDate || (left.id < right.id ? -1 : 1),
  );
}

function boundedText(text: string, maxLength: number) {
  return {
    ...wrapUntrustedText(text.slice(0, maxLength).toWellFormed()),
    ...(text.length > maxLength ? { truncated: true } : {}),
  };
}

async function readMessageContent(
  run: RunGws,
  metadata: MessageMetadata,
  labelId: string,
  since: number,
  until: number,
) {
  const message = await gmailResponse(run, MessageSchema, [
    'get_message', `--messageId=${metadata.id}`, '--messageFormat', 'PLAIN_TEXT',
  ]);
  if (message.id !== metadata.id || message.threadId !== metadata.threadId ||
      message.internalDate !== metadata.internalDate || !isInScope(message, labelId, since, until)) {
    throw new GmailDiscoveryError('Gmail message identity or scope changed before its body was read.');
  }
  return {
    ...(message.sender === undefined ? {} : { sender: boundedText(message.sender, MAX_HEADER_CHARS) }),
    ...(message.subject === undefined ? {} : { subject: boundedText(message.subject, MAX_HEADER_CHARS) }),
    ...(message.plaintextBody === undefined ? {} : { body: boundedText(message.plaintextBody, MAX_BODY_CHARS) }),
    hasAttachments: (message.attachmentIds?.length ?? 0) > 0 || (message.attachments?.length ?? 0) > 0,
  };
}

export async function readGmailMessages(options: GmailDiscoveryOptions, env: Env) {
  if (process.platform !== 'linux') {
    throw new GmailDiscoveryError('Local Gmail discovery requires Linux.');
  }
  const deadline = performance.now() + RUN_TIMEOUT_MS;
  const until = Math.floor(Date.now() / 1_000) * 1_000;
  const since = Date.parse(`${options.since}T00:00:00Z`);
  const binary = resolveGwsBinary(env.BILLCUTTER_GWSCLI_BIN);
  const configHome = resolveConfigHome(env);
  const home = mkdtempSync('/tmp/billcutter-gmail-');
  try {
    const run = createGwsRunner(binary, home, configHome, deadline);
    await verifyScopes(run);
    const labelId = await findLabel(run, options.label);
    // Installed gwscli can miss matches for Unix-second filters. The padded dates
    // select candidates, and internalDate enforces the exact UTC window per message.
    const after = gmailCalendarDate(since - DAY_MS);
    const before = gmailCalendarDate(until + DAY_MS);
    const query = `label:"${options.label}" after:${after} before:${before}`;
    const threads = since < until ? await searchThreads(run, query) : new Map<string, number | undefined>();
    const matching = await resolveMessages(run, threads, labelId, since, until);
    const messages = [];
    for (const message of matching.slice(0, options.limit)) {
      const content = options.bodies
        ? await readMessageContent(run, message, labelId, since, until)
        : message.sender === undefined ? {} : { sender: boundedText(message.sender, MAX_HEADER_CHARS) };
      messages.push({
        id: message.id,
        threadId: message.threadId,
        receivedDateTime: new Date(message.internalDate).toISOString(),
        ...content,
      });
    }
    await verifyScopes(run);
    return {
      source: 'gmail',
      labelId,
      receivedSince: new Date(since).toISOString(),
      receivedBefore: new Date(until).toISOString(),
      status: matching.length > options.limit ? 'limited' : 'complete',
      matchedMessageCount: matching.length,
      messages,
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
