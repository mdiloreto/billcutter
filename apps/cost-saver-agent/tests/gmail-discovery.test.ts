import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCliArgs, runCli } from '../src/cli.js';

const SINCE = '2026-12-01';
const LOWER = Date.parse(`${SINCE}T00:00:00Z`);
const UPPER = Date.parse('2026-12-11T03:04:05Z');
const LABEL = 'Finances/Billing Receipts';
const LABEL_ID = 'Label_35';
const ARGS = ['gmail', '--label', LABEL, '--since', SINCE];
const SCOPE_PREFIX = 'https://www.googleapis.com/auth/';
const LABEL_SCOPE = `- ${SCOPE_PREFIX}gmail.labels.readonly`;
const MESSAGE_SCOPE = `- ${SCOPE_PREFIX}gmail.messages.readonly`;
const AUTH = ['Granted the following scopes:', LABEL_SCOPE, MESSAGE_SCOPE].join('\n');
const IDENTITY_AUTH = `${AUTH}\n- ${SCOPE_PREFIX}userinfo.profile\n\nLogged in as billing@example.invalid\n{"name":"Synthetic User"}`;
const LABELS = { labels: [{ labelId: LABEL_ID, name: LABEL, labelType: 'USER' }] };
const PRIVATE_TEXT = 'SYNTHETIC PRIVATE CHILD DATA';
const QUERY = `label:"${LABEL}" after:2026/11/30 before:2026/12/12`;
const SEARCH = ['gmail', 'search_threads', '--view', 'THREAD_VIEW_IDS_ONLY', '--query', QUERY, '--pageSize', '50'];

interface FixtureReply {
  stdout?: unknown;
  stderr?: string;
  exit?: number;
  oversize?: boolean;
}

interface ChildCall {
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdin: string;
}

const directories: string[] = [];

function fixture(...replies: FixtureReply[]) {
  const home = mkdtempSync(join(tmpdir(), 'billcutter-gmail-test-'));
  directories.push(home);
  const config = join(home, 'isolated');
  const log = join(home, 'calls.jsonl');
  const responses = join(home, 'responses.json');
  const binary = join(home, 'gwscli');
  mkdirSync(config, { mode: 0o700 });
  writeFileSync(log, '');
  writeFileSync(responses, JSON.stringify(replies));
  writeFileSync(binary, `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs');
const log = ${JSON.stringify(log)};
const index = readFileSync(log, 'utf8').split('\\n').length - 1;
const row = { args: process.argv.slice(2), cwd: process.cwd(), env: process.env, stdin: readFileSync(0, 'utf8') };
appendFileSync(log, JSON.stringify(row) + '\\n');
const reply = JSON.parse(readFileSync(${JSON.stringify(responses)}, 'utf8'))[index];
if (!reply) process.exit(99);
if (reply.oversize) process.stdout.write('X'.repeat(5 * 1024 * 1024));
if (reply.stdout !== undefined) process.stdout.write(typeof reply.stdout === 'string' ? reply.stdout : JSON.stringify(reply.stdout));
if (reply.stderr) process.stderr.write(reply.stderr);
process.exitCode = reply.exit || 0;
`, { mode: 0o700 });
  const db = join(home, 'billcutter.sqlite');
  const ics = join(home, 'digest.ics');
  writeFileSync(db, 'unchanged database sentinel');
  writeFileSync(ics, 'unchanged digest sentinel');
  return {
    binary, config, db, ics,
    env: {
      HOME: home,
      PATH: '/invalid/path',
      BILLCUTTER_GWSCLI_BIN: binary,
      BILLCUTTER_GWSCLI_CONFIG_HOME: config,
      BILLCUTTER_DB_PATH: db,
      BILLCUTTER_ICS_PATH: ics,
      BILLCUTTER_RENEWAL_LEAD_DAYS: 'invalid',
      BILLCUTTER_READ_TOKEN: PRIVATE_TEXT,
      BILLCUTTER_OUTLOOK_TOKEN: PRIVATE_TEXT,
      WA_GATEWAY_URL: 'invalid',
      WA_REACTIVE_TOKEN: PRIVATE_TEXT,
      GOOGLE_OAUTH_ACCESS_TOKEN: PRIVATE_TEXT,
      GWSCLI_TELEMETRY_ENABLED: '1',
    },
    calls: () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as ChildCall),
  };
}

function captureOutput() {
  vi.spyOn(Date, 'now').mockReturnValue(UPPER + 999);
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  return { stdout, stderr };
}

function expectFailure(output: ReturnType<typeof captureOutput>) {
  expect(output.stdout).not.toHaveBeenCalled();
  expect(output.stderr).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Billcutter Gmail discovery failed: [^\n]+\n$/));
  expect(output.stderr.mock.calls[0]?.[0]).not.toContain(PRIVATE_TEXT);
}

function reply(stdout: unknown): FixtureReply {
  return { stdout };
}

function metadata(id: string, threadId: string, time: number, labelIds = [LABEL_ID]) {
  return { id, threadId, internalDate: String(time), labelIds, sender: 'billing@example.invalid' };
}

function thread(id: string, ...messages: ReturnType<typeof metadata>[]) {
  return { id, messages, messageCount: messages.length };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const path of directories.splice(0)) {
    rmSync(path, { force: true, recursive: true });
  }
});

describe.skipIf(process.platform !== 'linux')('Billcutter Gmail discovery', () => {
  it.each([
    ['2027-01-01', '2026/12/31', '2027/01/02'],
    ['2028-03-01', '2028/02/29', '2028/03/02'],
  ])('pads the Gmail calendar search around %s without changing the UTC cutoff', async (since, after, before) => {
    const output = captureOutput();
    const cutoff = `${since}T07:11:12.000Z`;
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(cutoff));
    const test = fixture(reply(AUTH), reply(LABELS), reply({}), reply(AUTH));
    expect(await runCli(['gmail', '--label', LABEL, '--since', since], test.env)).toBe(0);
    expect(test.calls()[2]?.args).toContain(`label:"${LABEL}" after:${after} before:${before}`);
    expect(output.stdout).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`"receivedBefore":"${cutoff}"`));
  });

  it('skips the search for a future UTC window', async () => {
    const output = captureOutput();
    const test = fixture(reply(AUTH), reply(LABELS), reply(AUTH));
    expect(await runCli(['gmail', '--label', LABEL, '--since', '2026-12-12'], test.env)).toBe(0);
    expect(test.calls().map(call => call.args)).toEqual([
      ['auth', 'status'], ['gmail', 'list_labels'], ['auth', 'status'],
    ]);
    expect(output.stdout).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('"matchedMessageCount":0'));
  });

  it('resolves all pages before ordering metadata and verifies the exact message label and UTC window', async () => {
    const older = metadata('at-midnight', 'thread-1', LOWER);
    const newerB = metadata('id-b', 'thread-1', LOWER + 1);
    const sibling = { ...metadata('unlabeled', 'thread-1', LOWER + 2, ['Other']), subject: PRIVATE_TEXT };
    const newerA = metadata('id-a', 'thread-2', LOWER + 1);
    const last = metadata('most-recent', 'thread-2', UPPER - 1);
    const capped = metadata('z-midnight', 'thread-2', LOWER);
    const output = captureOutput();
    const test = fixture(
      reply(IDENTITY_AUTH), reply(LABELS),
      reply({ threads: [{ id: 'thread-1' }], nextPageToken: 'token+1=' }),
      reply({ nextPageToken: 'token+2=' }),
      reply({ threads: [{ id: 'thread-2' }], resultCountEstimate: '2' }),
      reply(thread('thread-1', older, newerB, sibling, metadata('before-midnight', 'thread-1', LOWER - 1))),
      reply(thread('thread-2', newerA, last, capped, metadata('at-cutoff', 'thread-2', UPPER))),
      reply(IDENTITY_AUTH),
    );
    expect(await runCli([...ARGS, '--limit', '4'], test.env)).toBe(0);
    expect(output.stderr).not.toHaveBeenCalled();
    expect(test.calls().map(call => call.args)).toEqual([
      ['auth', 'status'], ['gmail', 'list_labels'], SEARCH,
      [...SEARCH, '--pageToken=token+1='], [...SEARCH, '--pageToken=token+2='],
      ['gmail', 'get_thread', '--threadId=thread-1', '--messageFormat', 'METADATA_ONLY'],
      ['gmail', 'get_thread', '--threadId=thread-2', '--messageFormat', 'METADATA_ONLY'],
      ['auth', 'status'],
    ]);
    expect(output.stdout).toHaveBeenCalledExactlyOnceWith(`${JSON.stringify({
      source: 'gmail',
      labelId: LABEL_ID,
      receivedSince: new Date(LOWER).toISOString(),
      receivedBefore: new Date(UPPER).toISOString(),
      status: 'limited',
      matchedMessageCount: 5,
      messages: [last, newerA, newerB, older].map(message => ({
        id: message.id,
        threadId: message.threadId,
        receivedDateTime: new Date(Number(message.internalDate)).toISOString(),
        sender: { untrusted: true, text: message.sender },
      })),
    })}\n`);
    const tmpHome = test.calls()[0]?.cwd;
    for (const call of test.calls()) {
      expect(call.cwd).toBe(tmpHome);
      expect(call.cwd).not.toBe(test.env.HOME);
      expect(call.env).toEqual({
        HOME: call.cwd, XDG_CONFIG_HOME: test.config, LC_ALL: 'C', GWSCLI_TELEMETRY_ENABLED: '0',
      });
      expect(call.stdin).toBe('');
    }
    expect(tmpHome && existsSync(tmpHome)).toBe(false);
    expect(readFileSync(test.db, 'utf8')).toBe('unchanged database sentinel');
    expect(readFileSync(test.ics, 'utf8')).toBe('unchanged digest sentinel');
  });

  it('requests bounded plain text only for the selected message and strips headers and attachment details', async () => {
    const selected = metadata('selected', 'thread-1', LOWER + 1);
    const content = {
      ...selected,
      sender: 'x'.repeat(1_100),
      subject: 'December bill',
      plaintextBody: 'y'.repeat(17_000),
      htmlBody: PRIVATE_TEXT,
      snippet: PRIVATE_TEXT,
      raw: PRIVATE_TEXT,
      toRecipients: [PRIVATE_TEXT],
      attachments: [{ filename: PRIVATE_TEXT }],
    };
    const test = fixture(
      reply(AUTH), reply(LABELS), reply({ threads: [{ id: 'thread-1' }] }),
      reply(thread('thread-1', metadata('older', 'thread-1', LOWER),
        metadata('sibling', 'thread-1', LOWER + 2, ['Other']), selected)),
      reply(content), reply(AUTH),
    );
    const output = captureOutput();
    expect(await runCli([...ARGS, '--bodies', '--limit', '1'], test.env)).toBe(0);
    expect(output.stderr).not.toHaveBeenCalled();
    expect(test.calls().map(call => call.args)).toEqual([
      ['auth', 'status'], ['gmail', 'list_labels'], SEARCH,
      ['gmail', 'get_thread', '--threadId=thread-1', '--messageFormat', 'METADATA_ONLY'],
      ['gmail', 'get_message', '--messageId=selected', '--messageFormat', 'PLAIN_TEXT'], ['auth', 'status'],
    ]);
    expect(output.stdout).toHaveBeenCalledExactlyOnceWith(`${JSON.stringify({
      source: 'gmail',
      labelId: LABEL_ID,
      receivedSince: new Date(LOWER).toISOString(),
      receivedBefore: new Date(UPPER).toISOString(),
      status: 'limited',
      matchedMessageCount: 2,
      messages: [{
        id: selected.id, threadId: selected.threadId, receivedDateTime: new Date(LOWER + 1).toISOString(),
        sender: { untrusted: true, text: 'x'.repeat(1_024), truncated: true },
        subject: { untrusted: true, text: 'December bill' },
        body: { untrusted: true, text: 'y'.repeat(16_384), truncated: true },
        hasAttachments: true,
      }],
    })}\n`);
  });

  it('accepts the provider empty object as complete and checks grants before releasing it', async () => {
    const test = fixture(reply(AUTH), reply(LABELS), reply({}), reply(AUTH));
    const output = captureOutput();
    expect(await runCli(ARGS, test.env)).toBe(0);
    expect(output.stdout.mock.calls[0]?.[0]).toContain('"status":"complete","matchedMessageCount":0,"messages":[]');
    expect(test.calls().map(call => call.args)).toEqual([['auth', 'status'], ['gmail', 'list_labels'], SEARCH, ['auth', 'status']]);
  });

  it.each([
    `${AUTH}\n- ${SCOPE_PREFIX}gmail.modify\n- ${SCOPE_PREFIX}gmail.send`,
    `${AUTH}\n- ${SCOPE_PREFIX}gmail.readonly`,
    `${AUTH}\n- ${SCOPE_PREFIX}drive.readonly`,
    `${AUTH}\n- https://mail.google.com/`,
    `Granted the following scopes:\n${LABEL_SCOPE}`,
    `Granted OAuth scopes:\n${LABEL_SCOPE}\n${MESSAGE_SCOPE}`,
    `Unexpected output before the scope block\n${AUTH}`,
    `You are not logged in. ${PRIVATE_TEXT}`,
  ])('blocks empty, malformed or unexpected auth grants before touching Gmail', async (auth) => {
    const test = fixture(reply(auth));
    const output = captureOutput();
    expect(await runCli(ARGS, test.env)).toBe(1);
    expect(test.calls().map(call => call.args)).toEqual([['auth', 'status']]);
    expectFailure(output);
  });

  it.each([
    { labels: [{ ...LABELS.labels[0], name: LABEL.toLowerCase() }] },
    { labels: [{ ...LABELS.labels[0], labelType: 'SYSTEM' }] },
    { labels: [...LABELS.labels, { ...LABELS.labels[0], labelId: 'Label_39' }] },
  ])('stops before searching for an unknown, system or ambiguous label', async (labels) => {
    const test = fixture(reply(AUTH), reply(labels));
    const output = captureOutput();
    expect(await runCli(ARGS, test.env)).toBe(1);
    expect(test.calls().map(call => call.args)).toEqual([['auth', 'status'], ['gmail', 'list_labels']]);
    expectFailure(output);
  });

  it.each([
    { labelIds: ['Other'] },
    { id: 'other-message' },
    { threadId: 'other-thread' },
    { internalDate: String(UPPER) },
    { internalDate: String(LOWER + 1) },
  ])('fails the run when the selected message body no longer matches its verified metadata', async (change) => {
    const message = metadata('selected', 'thread-1', LOWER);
    const test = fixture(
      reply(AUTH), reply(LABELS), reply({ threads: [{ id: 'thread-1' }] }),
      reply(thread('thread-1', message)),
      reply({ ...message, ...change, plaintextBody: PRIVATE_TEXT }),
    );
    const output = captureOutput();
    expect(await runCli([...ARGS, '--bodies'], test.env)).toBe(1);
    expect(test.calls().at(-1)?.args).toEqual([
      'gmail', 'get_message', '--messageId=selected', '--messageFormat', 'PLAIN_TEXT',
    ]);
    expectFailure(output);
  });

  it.each([
    [reply({ omittedContent: { omittedReasonCounts: [{ omittedCount: 1, reason: 'CONFIDENTIAL' }] } })],
    [reply({ threads: [], resultCountEstimate: '1' })],
    [reply({ unexpected: PRIVATE_TEXT })],
    [reply({ error: PRIVATE_TEXT, threads: [] })],
    [reply({ nextPageToken: 'same' }), reply({ nextPageToken: 'same' })],
    [reply({ threads: [{ id: 'thread-1' }] }), reply({ ...thread('thread-1', metadata('first', 'thread-1', LOWER)), messageCount: 2 })],
    [reply({ threads: [{ id: 'thread-1' }] }), reply({ ...thread('thread-1', metadata('first', 'thread-1', LOWER)), omittedContent: {} })],
    [reply({ threads: [{ id: 'thread-1' }] }), reply(thread('thread-1', metadata('first', 'wrong-thread', LOWER)))],
    [reply({ threads: [{ id: 'thread-1' }] }), reply(thread('thread-1', { ...metadata('first', 'thread-1', LOWER), internalDate: '2026-12-01' }))],
    [{ stderr: PRIVATE_TEXT, exit: 1 }],
    [{ stderr: PRIVATE_TEXT, stdout: {} }],
    [{ oversize: true }],
    [reply(PRIVATE_TEXT)],
  ].map(replies => ({ replies })))('fails closed on provider omissions, cycles, invalid metadata and child errors', async ({ replies }) => {
    const test = fixture(reply(AUTH), reply(LABELS), ...replies);
    const output = captureOutput();
    expect(await runCli([...ARGS, '--bodies'], test.env)).toBe(1);
    expect(test.calls().at(-1)?.args).not.toContain('get_message');
    expectFailure(output);
  });

  it('fails a response that exhausts the page budget without attempting any thread reads', async () => {
    const pages = Array.from({ length: 21 }, (_, index) => reply({ nextPageToken: `token-${index}` }));
    const test = fixture(reply(AUTH), reply(LABELS), ...pages);
    const output = captureOutput();
    expect(await runCli(ARGS, test.env)).toBe(1);
    expect(test.calls().slice(2)).toHaveLength(20);
    expect(test.calls().slice(2).every(call => call.args[1] === 'search_threads')).toBe(true);
    expectFailure(output);
  });

  it('withholds verified message metadata if the grants change before output', async () => {
    const test = fixture(
      reply(AUTH), reply(LABELS), reply({ threads: [{ id: 'thread-1' }] }),
      reply(thread('thread-1', metadata('selected', 'thread-1', LOWER))),
      reply(`${AUTH}\n- ${SCOPE_PREFIX}gmail.modify`),
    );
    const output = captureOutput();
    expect(await runCli(ARGS, test.env)).toBe(1);
    expect(test.calls().at(-1)?.args).toEqual(['auth', 'status']);
    expectFailure(output);
  });

  it('requires a named executable and private isolated config before starting a subprocess', async () => {
    const test = fixture();
    const output = captureOutput();
    expect(await runCli(ARGS, { ...test.env, BILLCUTTER_GWSCLI_BIN: 'gwscli' })).toBe(1);
    expectFailure(output);
    output.stderr.mockClear();
    expect(await runCli(ARGS, { ...test.env, XDG_CONFIG_HOME: test.config })).toBe(1);
    expectFailure(output);
    output.stderr.mockClear();
    chmodSync(test.config, 0o755);
    expect(await runCli(ARGS, test.env)).toBe(1);
    expectFailure(output);
    expect(test.calls()).toEqual([]);
  });

  it('rejects an isolated config with a gwscli link back to a regular config', async () => {
    const test = fixture();
    const ordinary = join(test.env.HOME, '.config', 'gwscli');
    mkdirSync(ordinary, { recursive: true });
    symlinkSync(ordinary, join(test.config, 'gwscli'));
    const output = captureOutput();
    expect(await runCli(ARGS, test.env)).toBe(1);
    expect(test.calls()).toEqual([]);
    expectFailure(output);
  });

  it('rejects unsafe names and invalid dates and limits at the CLI boundary', () => {
    for (const label of ['', 'A"B', "A'B", 'A\\B', 'A\nB', 'A\u0085B', 'A\u202EB']) {
      expect(() => parseCliArgs(['gmail', '--label', label, '--since', SINCE])).toThrow('--label');
    }
    expect(() => parseCliArgs(['gmail', '--label', LABEL, '--since', '2026-02-31'])).toThrow('--since');
    expect(() => parseCliArgs([...ARGS, '--limit', '101'])).toThrow('--limit');
    expect(parseCliArgs(ARGS)).toMatchObject({ command: 'gmail', gmail: { label: LABEL, limit: 25, bodies: false } });
  });
});
