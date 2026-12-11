#!/usr/bin/env node
/**
 * Scheduled-task templates linter.
 *
 * Validates syntax, required structure, placeholders, and zero-PII/token
 * hygiene across all files in templates/schedules/.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TextDecoder } from 'node:util';
import { PII_RULES, scanText } from './check-pii.mjs';

function walkFiles(dir, rootDir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, rootDir, acc);
    } else if (entry.isFile()) {
      acc.push(relative(rootDir, full).replace(/\\/g, '/'));
    }
  }
  return acc.sort();
}

export function validateXmlWellFormed(content) {
  const errors = [];
  if (content.includes('\0')) {
    return ['XML template contains NUL bytes. Save the file as UTF-8.'];
  }
  if (!/^\s*<\?xml\s+version="1\.0"/.test(content)) {
    errors.push('Missing XML declaration <?xml version="1.0" ...?>');
  }

  const declaredEncoding = /^\s*<\?xml[^?]*?\bencoding\s*=\s*(['"])([^'"]+)\1/i.exec(content)?.[2];
  if (declaredEncoding && declaredEncoding.toLowerCase() !== 'utf-8') {
    errors.push(`XML templates are stored as UTF-8 but declare ${declaredEncoding}`);
  }

  // Strip comments, XML declarations, and DOCTYPE declarations while checking for unclosed comments
  let stripped = content;
  while (stripped.includes('<!--')) {
    const start = stripped.indexOf('<!--');
    const end = stripped.indexOf('-->', start + 4);
    if (end === -1) {
      errors.push('Unclosed XML comment');
      return errors;
    }
    stripped = stripped.slice(0, start) + stripped.slice(end + 3);
  }
  stripped = stripped.replace(/<\?[\s\S]*?\?>/g, '');
  stripped = stripped.replace(/<!DOCTYPE[\s\S]*?>/g, '');

  const tagRegex = /<\/?([A-Za-z_][\w:.-]*)(\s[^<>]*?)?(\/?)>/g;
  const stack = [];
  let rootCount = 0;

  // Check for unbalanced angle brackets outside tags
  const withoutTags = stripped.replace(tagRegex, '');
  if (withoutTags.includes('<') || withoutTags.includes('>')) {
    errors.push('Malformed or unclosed XML tag bracket detected');
  }

  let match = tagRegex.exec(stripped);
  while (match !== null) {
    const fullTag = match[0];
    const tagName = match[1];
    const isClosing = fullTag.startsWith('</');
    const isSelfClosing = match[3] === '/';

    if (isClosing) {
      const expected = stack.pop();
      if (expected !== tagName) {
        errors.push(
          `Mismatched closing tag </${tagName}> (expected ${expected ? `</${expected}>` : 'none'})`,
        );
      }
    } else {
      if (stack.length === 0) {
        rootCount += 1;
      }
      if (!isSelfClosing) {
        stack.push(tagName);
      }
    }
    match = tagRegex.exec(stripped);
  }

  if (stack.length > 0) {
    errors.push(`Unclosed XML tag(s): ${stack.join(', ')}`);
  }
  if (rootCount !== 1) {
    errors.push(`Expected exactly 1 root XML element, found ${rootCount}`);
  }

  return errors;
}

function parseSystemdSections(content) {
  const sections = new Map();
  let current = null;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#') || line.startsWith(';')) {
      continue;
    }
    const secMatch = /^\[([A-Za-z0-9_-]+)\]$/.exec(line);
    if (secMatch?.[1]) {
      current = secMatch[1];
      if (!sections.has(current)) {
        sections.set(current, new Map());
      }
      continue;
    }
    const eqIdx = line.indexOf('=');
    if (current && eqIdx > 0) {
      const key = line.slice(0, eqIdx).trim();
      const val = line.slice(eqIdx + 1).trim();
      const list = sections.get(current).get(key) ?? [];
      list.push(val);
      sections.get(current).set(key, list);
    }
  }
  return sections;
}

function validateJsonTemplate(relPath, content, errors) {
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    errors.push(`${relPath}: Invalid JSON (${err instanceof Error ? err.message : String(err)})`);
    return;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    errors.push(`${relPath}: Root JSON value must be an object`);
    return;
  }

  for (const key of ['name', 'schedule', 'profile', 'prompt']) {
    if (!(key in parsed)) {
      errors.push(`${relPath}: Missing required JSON property "${key}"`);
    }
  }

  if (parsed.profile !== 'ops') {
    errors.push(`${relPath}: Scheduled discovery template must use "profile": "ops" (Invariant I7)`);
  }
}

function validateServiceTemplate(relPath, content, errors) {
  const sections = parseSystemdSections(content);
  if (!sections.has('Unit')) {
    errors.push(`${relPath}: Missing [Unit] section`);
  } else if (!sections.get('Unit').has('Description')) {
    errors.push(`${relPath}: [Unit] section missing Description=`);
  }

  if (!sections.has('Service')) {
    errors.push(`${relPath}: Missing [Service] section`);
  } else {
    const svc = sections.get('Service');
    if (!svc.has('Type')) errors.push(`${relPath}: [Service] section missing Type=`);
    if (!svc.has('ExecStart')) errors.push(`${relPath}: [Service] section missing ExecStart=`);
  }
}

function validateTimerTemplate(relPath, content, errors) {
  const sections = parseSystemdSections(content);
  if (!sections.has('Unit')) errors.push(`${relPath}: Missing [Unit] section`);
  if (!sections.has('Timer')) {
    errors.push(`${relPath}: Missing [Timer] section`);
  } else {
    const timer = sections.get('Timer');
    if (!timer.has('OnCalendar')) errors.push(`${relPath}: [Timer] section missing OnCalendar=`);
    if (!timer.has('Persistent')) errors.push(`${relPath}: [Timer] section missing Persistent=`);
  }
  if (!sections.has('Install')) {
    errors.push(`${relPath}: Missing [Install] section`);
  } else if (!sections.get('Install').has('WantedBy')) {
    errors.push(`${relPath}: [Install] section missing WantedBy=`);
  }
}

function validatePlistTemplate(relPath, content, errors) {
  for (const xmlErr of validateXmlWellFormed(content)) {
    errors.push(`${relPath}: ${xmlErr}`);
  }
  if (!/<!DOCTYPE\s+plist\b/.test(content)) {
    errors.push(`${relPath}: Missing <!DOCTYPE plist ...> declaration`);
  }
  if (!/<plist\s+version="1\.0"/.test(content)) {
    errors.push(`${relPath}: Missing <plist version="1.0"> root element`);
  }
  for (const requiredKey of ['Label', 'ProgramArguments', 'StartCalendarInterval']) {
    if (!content.includes(`<key>${requiredKey}</key>`)) {
      errors.push(`${relPath}: Missing required plist <key>${requiredKey}</key>`);
    }
  }
}

function validateWindowsXmlTemplate(relPath, content, errors) {
  for (const xmlErr of validateXmlWellFormed(content)) {
    errors.push(`${relPath}: ${xmlErr}`);
  }
  for (const tag of ['<Task', '<Triggers>', '<Principals>', '<Settings>', '<Actions', '<Exec>', '<Command>']) {
    if (!content.includes(tag)) {
      errors.push(`${relPath}: Missing required Windows Task Scheduler element ${tag}`);
    }
  }
}

export function lintSchedules(repoRoot) {
  const schedulesDir = join(repoRoot, 'templates', 'schedules');
  if (!existsSync(schedulesDir)) {
    return { checkedCount: 0, errors: ['Missing templates/schedules/ directory'] };
  }

  const files = walkFiles(schedulesDir, repoRoot);
  if (files.length === 0) {
    return { checkedCount: 0, errors: ['No schedule templates found under templates/schedules/'] };
  }

  const errors = [];
  for (const relPath of files) {
    const ext = extname(relPath).toLowerCase();
    const bytes = readFileSync(join(repoRoot, relPath));
    let content;
    try {
      content = ext === '.xml' || ext === '.plist'
        ? new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        : bytes.toString('utf8');
    } catch {
      errors.push(`${relPath}: XML template bytes are not valid UTF-8`);
      continue;
    }

    if (ext === '.json') {
      validateJsonTemplate(relPath, content, errors);
    } else if (ext === '.service') {
      validateServiceTemplate(relPath, content, errors);
    } else if (ext === '.timer') {
      validateTimerTemplate(relPath, content, errors);
    } else if (ext === '.plist') {
      validatePlistTemplate(relPath, content, errors);
    } else if (ext === '.xml') {
      validateWindowsXmlTemplate(relPath, content, errors);
    }

    const piiFindings = scanText(content, relPath, PII_RULES);
    for (const finding of piiFindings) {
      errors.push(
        `${relPath}:${finding.line} [${finding.ruleId}] matched "${finding.match}" (${finding.description})`,
      );
    }
  }

  return { checkedCount: files.length, errors };
}

function parseRootArg(argv) {
  const idx = argv.indexOf('--root');
  if (idx !== -1 && argv[idx + 1]) {
    return resolve(argv[idx + 1]);
  }
  return process.cwd();
}

function main() {
  const repoRoot = parseRootArg(process.argv.slice(2));
  const { checkedCount, errors } = lintSchedules(repoRoot);

  if (errors.length > 0) {
    console.error(`Schedule template lint FAILED with ${errors.length} error(s):`);
    for (const err of errors) {
      console.error(`  ${err}`);
    }
    process.exit(1);
  }

  console.log(`Schedule template lint passed (${checkedCount} files validated, 0 errors).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
