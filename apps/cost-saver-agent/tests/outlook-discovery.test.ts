import { chmodSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCliArgs, runCli } from '../src/cli.js';

const ORIGIN = 'https://graph.microsoft.com';
const FOLDER_ID = 'Folder+/=';
const FOLDER_PATH = `/v1.0/me/mailFolders/${encodeURIComponent(FOLDER_ID)}`;
const PAGE = `${ORIGIN}${FOLDER_PATH}/messages`;
const TOKEN = 'TOKEN_OUTLOOK_TEST';
const SINCE = '2026-12-01';
const ARGS = ['outlook', '--folder', FOLDER_ID, '--since', SINCE];
const ENV = { BILLCUTTER_OUTLOOK_TOKEN: TOKEN };

function graphMessage(id: string) {
  return {
    id,
    parentFolderId: FOLDER_ID,
    internetMessageId: `<${id}@example.invalid>`,
    receivedDateTime: '2026-12-02T03:04:05Z',
    from: { emailAddress: { address: 'billing@example.invalid' } },
    subject: 'December invoice',
    body: { contentType: 'html', content: '<p>Invoice total</p>' },
    hasAttachments: true,
  };
}

function mockGraph(...responses: Response[]) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('Unexpected request'));
  for (const response of responses) {
    fetch.mockResolvedValueOnce(response);
  }
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function captureOutput() {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  return { stdout, stderr };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Billcutter Outlook discovery', () => {
  it('loads only the canonical folder, preserves the full continuation and deduplicates untrusted mail', async () => {
    const next = `${ORIGIN}/v1.0/me/mailfolders('${encodeURIComponent(FOLDER_ID)}')/messages?$skip=10&$top=2`;
    const fetch = mockGraph(
      Response.json({ id: FOLDER_ID }),
      Response.json({ value: [{ ...graphMessage('first'), sender: { emailAddress: { address: null } } }], '@odata.nextLink': next }),
      Response.json({
        value: [graphMessage('first'), { ...graphMessage('second'), sender: { emailAddress: {} } }],
        '@odata.nextLink': `${PAGE}?$skip=12`,
      }),
    );
    const { stdout, stderr } = captureOutput();
    expect(await runCli(['outlook', '--folder', 'lookup+', '--since', SINCE, '--limit', '2'], {
      ...ENV, BILLCUTTER_DB_PATH: 'a-directory/that/does/not/exist', WA_GATEWAY_URL: 'invalid URL',
    })).toBe(0);

    expect(stderr).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(3);
    const calls = fetch.mock.calls.map(([url, init]) => {
      expect(url).toBeInstanceOf(URL);
      return { url: url as URL, init };
    });
    expect(calls[0]?.url.pathname).toBe('/v1.0/me/mailFolders/lookup%2B');
    expect(calls[0]?.url.searchParams.get('$select')).toBe('id');
    expect(calls[1]?.url.pathname).toBe(`${FOLDER_PATH}/messages`);
    expect(Object.fromEntries(calls[1]?.url.searchParams ?? [])).toEqual({
      $filter: 'receivedDateTime ge 2026-12-01T00:00:00Z',
      $orderby: 'receivedDateTime asc',
      $select: 'id,parentFolderId,internetMessageId,receivedDateTime,sender,from,subject,body,hasAttachments',
      $top: '2',
    });
    expect(calls[2]?.url.href).toBe(next);
    for (const { url, init } of calls) {
      expect(url.origin).toBe(ORIGIN);
      expect(init).toMatchObject({ method: 'GET', redirect: 'error' });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    }
    for (const { init } of calls.slice(1)) {
      expect(new Headers(init?.headers).get('prefer')).toBe('outlook.body-content-type="text", IdType="ImmutableId"');
    }
    const messages = ['first', 'second'].map(id => ({
      id,
      internetMessageId: { untrusted: true, text: `<${id}@example.invalid>` },
      receivedDateTime: '2026-12-02T03:04:05Z',
      sender: { untrusted: true, text: 'billing@example.invalid' },
      subject: { untrusted: true, text: 'December invoice' },
      body: { contentType: 'html', content: { untrusted: true, text: '<p>Invoice total</p>' } },
      hasAttachments: true,
    }));
    expect(stdout).toHaveBeenCalledExactlyOnceWith(`${JSON.stringify({
      source: 'microsoft-graph', folderId: FOLDER_ID, receivedSince: `${SINCE}T00:00:00Z`, hasMore: true, messages,
    })}\n`);
  });

  it('follows a continuation on an empty page and omits an unavailable sender', async () => {
    const next = `${PAGE}?$skip=3`;
    const fetch = mockGraph(
      Response.json({ id: FOLDER_ID }),
      Response.json({ value: [], '@odata.nextLink': next }),
      Response.json({ value: [{ ...graphMessage('only'), from: { emailAddress: { address: null } } }] }),
    );
    const { stdout, stderr } = captureOutput();
    expect(await runCli(ARGS, ENV)).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[2]?.[0]).toEqual(new URL(next));
    expect(stderr).not.toHaveBeenCalled();
    const output = stdout.mock.calls[0]?.[0];
    expect(output).toContain('"id":"only"');
    expect(output).toContain('"hasMore":false');
    expect(output).not.toContain('"sender":');
  });

  it('applies a half-open UTC interval and follows the original continuation', async () => {
    const since = '2026-12-01T03:00:00Z';
    const until = '2026-12-03';
    const next = `${PAGE}?$skiptoken=opaque%2Bnext%3D`;
    const first = { ...graphMessage('at-start'), receivedDateTime: '2026-12-01T00:00:00-03:00' };
    const last = { ...graphMessage('before-end'), receivedDateTime: '2026-12-02T23:59:59Z' };
    const fetch = mockGraph(
      Response.json({ id: FOLDER_ID }),
      Response.json({ value: [first], '@odata.nextLink': next }),
      Response.json({ value: [last] }),
    );
    const { stdout, stderr } = captureOutput();
    expect(await runCli(['outlook', '--folder', FOLDER_ID, '--since', since, '--until', until], ENV)).toBe(0);
    expect(stderr).not.toHaveBeenCalled();
    const query = fetch.mock.calls[1]?.[0] as URL;
    expect(query.searchParams.get('$filter')).toBe('receivedDateTime ge 2026-12-01T03:00:00Z and receivedDateTime lt 2026-12-03T00:00:00Z');
    expect(query.searchParams.get('$orderby')).toBe('receivedDateTime asc');
    expect(fetch.mock.calls[2]?.[0]).toEqual(new URL(next));
    expect(stdout).toHaveBeenCalledTimes(1);
    const output: unknown = JSON.parse(String(stdout.mock.calls[0]?.[0]));
    expect(output).toMatchObject({
      receivedSince: since,
      receivedBefore: '2026-12-03T00:00:00Z',
      hasMore: false,
      messages: [{ id: first.id }, { id: last.id }],
    });
  });

  it.each(['2026-11-30T23:59:59Z', '2026-12-02T21:00:00-03:00'])(
    'rejects a duplicate with a receipt time outside the window on a later page (%s)', async receivedDateTime => {
      const first = graphMessage('first');
      const fetch = mockGraph(
        Response.json({ id: FOLDER_ID }),
        Response.json({ value: [first], '@odata.nextLink': `${PAGE}?$skip=1` }),
        Response.json({ value: [graphMessage('second'), { ...first, receivedDateTime }] }),
      );
      const { stdout, stderr } = captureOutput();
      expect(await runCli([...ARGS, '--until', '2026-12-03T00:00:00Z', '--limit', '2'], ENV)).toBe(1);
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(stdout).not.toHaveBeenCalled();
      expect(stderr).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('outside the requested folder or date range'));
    },
  );

  it.each([
    'https://example.invalid/v1.0/me/mailFolders/Folder/messages?$skip=1',
    `${ORIGIN}.example.invalid${FOLDER_PATH}/messages?$skip=1`,
    `https://example@graph.microsoft.com${FOLDER_PATH}/messages?$skip=1`,
    `${ORIGIN}/v1.0/me/mailFolders/DifferentFolder/messages?$skip=1`,
    `${ORIGIN}/v1.0/me/messages?$skip=1`,
  ])('does not follow a continuation outside the current Graph collection', async next => {
    const fetch = mockGraph(Response.json({ id: FOLDER_ID }),
      Response.json({ value: [graphMessage('first')], '@odata.nextLink': next }));
    const { stdout, stderr } = captureOutput();
    expect(await runCli(ARGS, ENV)).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('invalid message continuation URL'));
  });

  it('emits no partial message output when a later page fails or repeats a continuation', async () => {
    const next = `${PAGE}?$skip=1`;
    const first = () => Response.json({ value: [graphMessage('first')], '@odata.nextLink': next });
    const { stdout, stderr } = captureOutput();
    const failures = [401, 429].map(status => Response.json({ error: TOKEN }, { status }));
    for (const later of [...failures, first()]) {
      const fetch = mockGraph(Response.json({ id: FOLDER_ID }), first(), later);
      expect(await runCli(ARGS, ENV)).toBe(1);
      expect(fetch).toHaveBeenCalledTimes(3);
    }
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenNthCalledWith(1, expect.stringContaining('HTTP 401'));
    expect(stderr).toHaveBeenNthCalledWith(2, expect.stringContaining('HTTP 429'));
    expect(stderr).toHaveBeenNthCalledWith(3, expect.stringContaining('repeated a message continuation URL'));
    expect(stderr.mock.calls.flat().join('')).not.toContain(TOKEN);
  });

  it.each([{ parentFolderId: 'Other' }, { receivedDateTime: '2026-11-30T23:59:59Z' }])(
    'rejects message data outside of the requested scope', async override => {
      mockGraph(Response.json({ id: FOLDER_ID }), Response.json({ value: [{ ...graphMessage('first'), ...override }] }));
      const { stdout, stderr } = captureOutput();
      expect(await runCli(ARGS, ENV)).toBe(1);
      expect(stdout).not.toHaveBeenCalled();
      expect(stderr).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('outside the requested folder or date range'));
    },
  );

  it('bounds the size of a streamed Graph response', async () => {
    mockGraph(Response.json({ id: FOLDER_ID }), new Response(new Uint8Array(9 * 1024 * 1024)));
    const { stdout, stderr } = captureOutput();
    expect(await runCli(ARGS, ENV)).toBe(1);
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('exceeded the size limit'));
  });

  it.skipIf(process.platform === 'win32')('prefers an owner-only token file over the environment', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'billcutter-outlook-'));
    const tokenFile = join(tmpDir, 'token');
    writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
    try {
      const fetch = mockGraph(Response.json({ id: FOLDER_ID }), Response.json({ value: [] }));
      const { stdout, stderr } = captureOutput();
      const env = { BILLCUTTER_OUTLOOK_TOKEN: 'TOKEN_OTHER', BILLCUTTER_OUTLOOK_TOKEN_FILE: tokenFile };
      expect(await runCli(ARGS, env)).toBe(0);
      expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
      expect(stdout).toHaveBeenCalledExactlyOnceWith(`${JSON.stringify({
        source: 'microsoft-graph', folderId: FOLDER_ID, receivedSince: `${SINCE}T00:00:00Z`, hasMore: false, messages: [],
      })}\n`);

      chmodSync(tokenFile, 0o644);
      expect(await runCli(ARGS, env)).toBe(1);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(stderr).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('owner-only file'));
      expect(stderr.mock.calls.flat().join('')).not.toContain(tokenFile);
    } finally {
      unlinkSync(tokenFile);
      rmdirSync(tmpDir);
    }
  });

  it('requires a token, folder ID, real date and bounded limit', async () => {
    const fetch = mockGraph();
    const { stdout, stderr } = captureOutput();
    expect(await runCli(ARGS, {})).toBe(1);
    expect(stderr).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Set BILLCUTTER_OUTLOOK_TOKEN_FILE'));
    expect(stdout).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(() => parseCliArgs(['outlook', '--since', SINCE])).toThrow('--folder');
    expect(() => parseCliArgs(['outlook', '--folder', '../messages', '--since', SINCE])).toThrow('--folder');
    expect(() => parseCliArgs(['outlook', '--folder', FOLDER_ID, '--since', '2026-02-31'])).toThrow('--since');
    expect(() => parseCliArgs([...ARGS, '--limit', '101'])).toThrow('--limit');
  });

  it.each([
    '2026-02-29',
    '2026-04-31T00:00:00Z',
    '2026-12-01T24:00:00Z',
    '2026-12-01T23:59:60Z',
    '2026-12-01T00:00Z',
    '2026-12-01T00:00:00.001Z',
    '2026-12-01T00:00:00z',
    '2026-12-01T00:00:00+00:00',
  ])('rejects an invalid UTC boundary for both flags (%s)', value => {
    expect(() => parseCliArgs(['outlook', '--folder', FOLDER_ID, '--since', value])).toThrow('--since requires');
    expect(() => parseCliArgs([...ARGS, '--until', value])).toThrow('--until requires');
  });

  it('compares mixed UTC boundaries after converting days to midnight', () => {
    expect(() => parseCliArgs([...ARGS, '--until', '2026-12-01T00:00:00Z'])).toThrow('--until must be later');
    expect(() => parseCliArgs([...ARGS, '--until', '2026-11-30'])).toThrow('--until must be later');
    const args = [...ARGS, '--until', '2026-12-01T00:00:01Z'];
    expect(parseCliArgs(args)).toMatchObject({ outlook: { since: SINCE, until: '2026-12-01T00:00:01Z' } });
    expect(parseCliArgs(ARGS)).toMatchObject({ outlook: { since: SINCE } });
  });
});
