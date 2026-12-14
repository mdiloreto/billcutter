import { AgentSdkError, readSecretFile, wrapUntrustedText } from '@whatsapp-agents/sdk';
import { z } from 'zod';
import { isValidIsoDate } from './store.js';

const GRAPH_ORIGIN = 'https://graph.microsoft.com';
const FOLDERS_PATH = '/v1.0/me/mailFolders';
const PAGE_SIZE = 25;
const MAX_PAGES = 20;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;
const MESSAGE_PREFERENCES = 'outlook.body-content-type="text", IdType="ImmutableId"';

const FolderIdSchema = z.string().max(1024).regex(/^[A-Za-z0-9_+/-]+={0,2}$/);
const OutlookUtcTimeSchema = z.iso.datetime({ precision: 0 });
const AddressSchema = z.object({ emailAddress: z.object({ address: z.string().nullish() }).nullish() });
const MessagePageSchema = z.object({
  value: z.array(z.object({
    id: z.string().min(1),
    parentFolderId: FolderIdSchema,
    internetMessageId: z.string().nullish(),
    receivedDateTime: z.iso.datetime({ offset: true }),
    sender: AddressSchema.nullish(),
    from: AddressSchema.nullish(),
    subject: z.string(),
    body: z.object({ contentType: z.enum(['text', 'html']), content: z.string() }),
    hasAttachments: z.boolean(),
  })),
  '@odata.nextLink': z.string().min(1).nullish(),
});

export interface OutlookDiscoveryOptions {
  readonly folder: string;
  readonly since: string;
  readonly until?: string;
  readonly limit: number;
}

export function isOutlookFolderId(value: string): boolean {
  return FolderIdSchema.safeParse(value).success;
}

function outlookUtcTime(value: string, flag: '--since' | '--until'): string {
  const time = value.length === 10 ? `${value}T00:00:00Z` : value;
  if (!OutlookUtcTimeSchema.safeParse(time).success || !isValidIsoDate(time.slice(0, 10))) {
    throw new AgentSdkError('ERR_VALIDATION', `${flag} requires a valid YYYY-MM-DD date or YYYY-MM-DDTHH:MM:SSZ timestamp.`);
  }
  return time;
}

export function resolveOutlookWindow(since: string, until?: string) {
  const receivedSince = outlookUtcTime(since, '--since');
  const receivedBefore = until === undefined ? undefined : outlookUtcTime(until, '--until');
  const earliest = Date.parse(receivedSince);
  const end = receivedBefore === undefined ? Number.POSITIVE_INFINITY : Date.parse(receivedBefore);
  if (end <= earliest) {
    throw new AgentSdkError('ERR_VALIDATION', '--until must be later than --since.');
  }
  return { receivedSince, receivedBefore, earliest, end };
}

function readOutlookToken(env: Readonly<Record<string, string | undefined>>): string {
  const tokenFile = env.BILLCUTTER_OUTLOOK_TOKEN_FILE?.trim();
  if (tokenFile) {
    try {
      return readSecretFile(tokenFile);
    } catch {
      throw new Error('Unable to read BILLCUTTER_OUTLOOK_TOKEN_FILE. Use a nonempty owner-only file.');
    }
  }
  const token = env.BILLCUTTER_OUTLOOK_TOKEN?.trim();
  if (!token) {
    throw new Error('Set BILLCUTTER_OUTLOOK_TOKEN_FILE or BILLCUTTER_OUTLOOK_TOKEN.');
  }
  return token;
}

async function readGraphResponse(response: Response): Promise<unknown> {
  if (!response.body) {
    throw new Error('Microsoft Graph returned an empty response.');
  }
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let json = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        break;
      }
      json += decoder.decode(value, { stream: true });
    }
    json += decoder.decode();
  } catch {
    void reader.cancel().catch(() => undefined);
    throw new Error('Unable to read the Microsoft Graph response.');
  } finally {
    reader.releaseLock();
  }

  if (bytes > MAX_RESPONSE_BYTES) {
    throw new Error('Microsoft Graph response exceeded the size limit.');
  }
  try {
    return JSON.parse(json) as unknown;
  } catch {
    throw new Error('Microsoft Graph returned invalid JSON.');
  }
}

async function getGraphJson(url: URL, token: string, prefer?: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        ...(prefer === undefined ? {} : { prefer }),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error('Microsoft Graph request failed or timed out.');
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    if (response.status === 401) {
      throw new Error('Microsoft Graph rejected the access token (HTTP 401).');
    }
    if (response.status === 403) {
      throw new Error('Microsoft Graph denied access to the mailbox (HTTP 403). Check delegated Mail.Read.');
    }
    if (response.status === 429) {
      throw new Error('Microsoft Graph is rate limiting requests (HTTP 429). Try again later.');
    }
    throw new Error(`Microsoft Graph request failed (HTTP ${response.status}).`);
  }
  return readGraphResponse(response);
}

function nextMessagePage(nextLink: string, folderId: string): URL {
  try {
    const url = new URL(nextLink);
    const path = /^\/v1\.0\/me\/mailfolders(?:\/([^/()]+)|\('([^/()']+)'\))\/messages\/?$/i.exec(url.pathname);
    const encodedFolder = path?.[1] ?? path?.[2];
    if (url.origin === GRAPH_ORIGIN && !url.username && !url.password && !url.href.includes('#') &&
        encodedFolder !== undefined && decodeURIComponent(encodedFolder) === folderId) {
      return url;
    }
  } catch {
    // Invalid URLs and percent encodings can contain credentials or mail data.
  }
  throw new Error('Microsoft Graph returned an invalid message continuation URL.');
}

function toOutlookMessage(message: z.infer<typeof MessagePageSchema>['value'][number]) {
  const sender = message.sender?.emailAddress?.address ?? message.from?.emailAddress?.address;
  return {
    id: message.id,
    ...(message.internetMessageId == null ? {} : { internetMessageId: wrapUntrustedText(message.internetMessageId) }),
    receivedDateTime: message.receivedDateTime,
    ...(sender == null ? {} : { sender: wrapUntrustedText(sender) }),
    subject: wrapUntrustedText(message.subject),
    body: { contentType: message.body.contentType, content: wrapUntrustedText(message.body.content) },
    hasAttachments: message.hasAttachments,
  };
}

export async function readOutlookMessages(
  options: OutlookDiscoveryOptions,
  env: Readonly<Record<string, string | undefined>>,
) {
  const { receivedSince, receivedBefore, earliest, end } = resolveOutlookWindow(options.since, options.until);
  const token = readOutlookToken(env);
  const folderUrl = new URL(`${FOLDERS_PATH}/${encodeURIComponent(options.folder)}`, GRAPH_ORIGIN);
  folderUrl.searchParams.set('$select', 'id');
  const folder = z.object({ id: FolderIdSchema }).safeParse(await getGraphJson(folderUrl, token));
  if (!folder.success) {
    throw new Error('Microsoft Graph returned an invalid mail folder.');
  }

  const folderId = folder.data.id;
  const filter = `receivedDateTime ge ${receivedSince}`;
  let pageUrl = new URL(`${FOLDERS_PATH}/${encodeURIComponent(folderId)}/messages`, GRAPH_ORIGIN);
  pageUrl.search = new URLSearchParams({
    $filter: receivedBefore === undefined ? filter : `${filter} and receivedDateTime lt ${receivedBefore}`,
    $orderby: 'receivedDateTime asc',
    $select: 'id,parentFolderId,internetMessageId,receivedDateTime,sender,from,subject,body,hasAttachments',
    $top: String(Math.min(options.limit, PAGE_SIZE)),
  }).toString();

  const visited = new Set<string>();
  const messages = new Map<string, ReturnType<typeof toOutlookMessage>>();
  for (let pageNumber = 0; pageNumber < MAX_PAGES; pageNumber += 1) {
    visited.add(pageUrl.href);
    const page = MessagePageSchema.safeParse(await getGraphJson(pageUrl, token, MESSAGE_PREFERENCES));
    if (!page.success) {
      throw new Error('Microsoft Graph returned an invalid message page.');
    }
    for (const message of page.data.value) {
      const receivedAt = Date.parse(message.receivedDateTime);
      if (message.parentFolderId !== folderId || !(receivedAt >= earliest && receivedAt < end)) {
        throw new Error('Microsoft Graph returned a message outside the requested folder or date range.');
      }
      if (!messages.has(message.id)) {
        messages.set(message.id, toOutlookMessage(message));
      }
    }

    const nextLink = page.data['@odata.nextLink'];
    const nextUrl = nextLink == null ? undefined : nextMessagePage(nextLink, folderId);
    if (nextUrl !== undefined && visited.has(nextUrl.href)) {
      throw new Error('Microsoft Graph repeated a message continuation URL.');
    }
    if (!nextUrl || messages.size >= options.limit) {
      return {
        source: 'microsoft-graph',
        folderId,
        receivedSince,
        ...(receivedBefore === undefined ? {} : { receivedBefore }),
        hasMore: nextUrl !== undefined || messages.size > options.limit,
        messages: [...messages.values()].slice(0, options.limit),
      };
    }
    pageUrl = nextUrl;
  }
  throw new Error('Microsoft Graph did not finish within the page limit.');
}
