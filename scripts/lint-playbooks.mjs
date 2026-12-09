#!/usr/bin/env node
/**
 * Community playbook schema & zero-PII linter.
 *
 * Validates every playbooks/<cc>/<provider>.md file (excluding playbooks/TEMPLATE.md):
 *  - Path matches ^playbooks/[a-z]{2}/[a-z0-9-]+\.md$
 *  - Valid YAML frontmatter with all required fields & types
 *  - Required Markdown sections present
 *  - Zero PII, non-synthetic phone numbers, raw JIDs, or real account numbers
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PII_RULES, scanText } from './check-pii.mjs';

const PLAYBOOK_PATH_REGEX = /^playbooks\/([a-z]{2})\/[a-z0-9-]+\.md$/;
const ALLOWED_CATEGORIES = new Set(['telecom', 'bank', 'utility', 'insurance', 'subscription']);
const ALLOWED_ROLES = new Set(['personal', 'bot']);
const ALLOWED_DAYS = new Set(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
const TIME_HHMM_REGEX = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE_YYYYMMDD_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const REQUIRED_SECTIONS = [
  '## Menu Navigation',
  '## Human Escalation Tactics',
  '## Negotiation Anchors',
  '## Written-Terms Checklist',
  '## Hard Stops',
  '## Fallback Channels',
];

const PLAYBOOK_EXTRA_PII_RULES = [
  {
    id: 'playbook-raw-jid',
    description: 'Raw WhatsApp JID is forbidden inside playbooks (use <OFFICIAL_VERIFIED_CHANNEL>)',
    regex: /[a-z0-9._-]+@(?:s\.whatsapp\.net|g\.us|lid)\b/gi,
  },
  {
    id: 'playbook-phone-number',
    description: 'Real or toll-free phone number in playbook (use <OFFICIAL_SUPPORT_PHONE> placeholder)',
    regex: /(?:\+\d[\d\s()-]{6,}\d|\b08(?:00|10)[\s-]?\d{3,4}[\s-]?\d{3,4}\b|\b\d{2,4}[\s-]\d{4}[\s-]\d{4}\b)/g,
  },
  {
    id: 'playbook-account-number',
    description: 'Potential real bank account / CBU / CVU / card number in playbook',
    regex: /(?:\b\d{16,22}\b|\b(?:CBU|CVU|IBAN|Account\s*#|Nro\.?\s*de\s*cuenta)\s*[:#-]?\s*\d{6,}\b)/gi,
  },
];

function parseScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return '';
  }
  if (trimmed.startsWith('"')) {
    if (!trimmed.endsWith('"') || trimmed.length < 2) {
      throw new Error(`Unclosed double-quoted scalar: ${trimmed}`);
    }
    return JSON.parse(trimmed);
  }
  if (trimmed.startsWith("'")) {
    if (!trimmed.endsWith("'") || trimmed.length < 2) {
      throw new Error(`Unclosed single-quoted scalar: ${trimmed}`);
    }
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner.length === 0) {
      return [];
    }
    return inner.split(',').map((item) => parseScalar(item));
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  return trimmed;
}

function splitKeyValue(text) {
  const colonIdx = text.indexOf(':');
  if (colonIdx === -1) {
    throw new Error(`Expected "key: value" entry, found: ${text}`);
  }
  const key = text.slice(0, colonIdx).trim();
  if (!/^[A-Za-z0-9_-]+$/.test(key)) {
    throw new Error(`Invalid YAML key: "${key}"`);
  }
  const rest = text.slice(colonIdx + 1).trim();
  return { key, rest };
}

function getIndent(line) {
  let count = 0;
  while (count < line.length && line[count] === ' ') {
    count += 1;
  }
  return count;
}

/**
 * Parses a strict subset of YAML frontmatter supporting maps, nested maps,
 * string/scalar lists, inline arrays, and lists of flat objects.
 */
export function parseFrontmatter(content) {
  const lines = content.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') {
    throw new Error('Missing opening YAML frontmatter delimiter "---" on line 1');
  }

  let endIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]?.trim() === '---') {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) {
    throw new Error('Missing closing YAML frontmatter delimiter "---"');
  }

  const fmLines = lines.slice(1, endIdx);
  const body = lines.slice(endIdx + 1).join('\n');

  const meaningful = [];
  for (let i = 0; i < fmLines.length; i += 1) {
    const rawLine = fmLines[i] ?? '';
    if (rawLine.includes('\t')) {
      throw new Error(`Tab indentation is not allowed in YAML frontmatter (line ${i + 2})`);
    }
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }
    meaningful.push({ lineNo: i + 2, indent: getIndent(rawLine), trimmed });
  }

  let cursor = 0;

  function parseBlock(minIndent) {
    const first = meaningful[cursor];
    if (!first || first.indent < minIndent) {
      return null;
    }
    if (first.trimmed.startsWith('-')) {
      return parseList(first.indent);
    }
    return parseMap(first.indent);
  }

  function parseList(listIndent) {
    const items = [];
    while (cursor < meaningful.length) {
      const entry = meaningful[cursor];
      if (!entry || entry.indent < listIndent) {
        break;
      }
      if (entry.indent > listIndent) {
        throw new Error(`Unexpected indentation in list at line ${entry.lineNo}`);
      }
      if (!entry.trimmed.startsWith('-')) {
        break;
      }
      const afterDash = entry.trimmed.slice(1).trim();
      cursor += 1;

      if (afterDash.length === 0) {
        const nested = parseBlock(listIndent + 1);
        items.push(nested);
        continue;
      }

      // Check if list item starts a map entry (e.g., "- days: [Mon, Tue]")
      if (
        !afterDash.startsWith('"') &&
        !afterDash.startsWith("'") &&
        !afterDash.startsWith('[') &&
        /^[A-Za-z0-9_-]+:\s*/.test(afterDash)
      ) {
        const obj = {};
        const { key, rest } = splitKeyValue(afterDash);
        if (rest.length > 0) {
          obj[key] = parseScalar(rest);
        } else {
          obj[key] = parseBlock(listIndent + 2);
        }

        // Consume continuation properties indented deeper than the list dash
        while (cursor < meaningful.length) {
          const next = meaningful[cursor];
          if (!next || next.indent <= listIndent) {
            break;
          }
          if (next.trimmed.startsWith('-')) {
            throw new Error(`Unexpected list item inside map element at line ${next.lineNo}`);
          }
          const sub = splitKeyValue(next.trimmed);
          if (Object.hasOwn(obj, sub.key)) {
            throw new Error(`Duplicate YAML key "${sub.key}" at line ${next.lineNo}`);
          }
          cursor += 1;
          if (sub.rest.length > 0) {
            obj[sub.key] = parseScalar(sub.rest);
          } else {
            obj[sub.key] = parseBlock(next.indent + 1);
          }
        }
        items.push(obj);
      } else {
        items.push(parseScalar(afterDash));
      }
    }
    return items;
  }

  function parseMap(mapIndent) {
    const obj = {};
    while (cursor < meaningful.length) {
      const entry = meaningful[cursor];
      if (!entry || entry.indent < mapIndent) {
        break;
      }
      if (entry.indent > mapIndent) {
        throw new Error(`Unexpected indentation in map at line ${entry.lineNo}`);
      }
      if (entry.trimmed.startsWith('-')) {
        throw new Error(`Unexpected list item inside map at line ${entry.lineNo}`);
      }
      const { key, rest } = splitKeyValue(entry.trimmed);
      if (Object.hasOwn(obj, key)) {
        throw new Error(`Duplicate YAML key "${key}" at line ${entry.lineNo}`);
      }
      cursor += 1;
      if (rest.length > 0) {
        obj[key] = parseScalar(rest);
      } else {
        const next = meaningful[cursor];
        if (!next || next.indent <= mapIndent) {
          obj[key] = null;
        } else {
          obj[key] = parseBlock(next.indent);
        }
      }
    }
    return obj;
  }

  const data = parseMap(0);
  if (cursor < meaningful.length) {
    throw new Error(`Unparsed YAML content remaining at line ${meaningful[cursor]?.lineNo}`);
  }
  return { data, body };
}

function isValidIanaTimeZone(tz) {
  if (typeof tz !== 'string' || tz.trim().length === 0) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function isValidIsoDate(dateStr) {
  if (typeof dateStr !== 'string' || !DATE_YYYYMMDD_REGEX.test(dateStr)) {
    return false;
  }
  const [yStr, mStr, dStr] = dateStr.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonEmptyStringArray(value) {
  return Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString);
}

function validateBusinessHours(businessHours, errors) {
  if (!businessHours || typeof businessHours !== 'object' || Array.isArray(businessHours)) {
    errors.push('frontmatter.businessHours must be an object with "timezone" and "windows"');
    return;
  }

  if (!isValidIanaTimeZone(businessHours.timezone)) {
    errors.push(
      `frontmatter.businessHours.timezone must be a valid IANA timezone (got ${JSON.stringify(businessHours.timezone)})`,
    );
  }

  if (!Array.isArray(businessHours.windows) || businessHours.windows.length === 0) {
    errors.push('frontmatter.businessHours.windows must be a non-empty array');
    return;
  }

  for (let i = 0; i < businessHours.windows.length; i += 1) {
    const win = businessHours.windows[i];
    if (isNonEmptyString(win)) {
      continue;
    }
    if (!win || typeof win !== 'object' || Array.isArray(win)) {
      errors.push(`frontmatter.businessHours.windows[${i}] must be a non-empty string or { days, start, end } object`);
      continue;
    }
    if (!Array.isArray(win.days) || win.days.length === 0 || !win.days.every((d) => ALLOWED_DAYS.has(d))) {
      errors.push(
        `frontmatter.businessHours.windows[${i}].days must be a non-empty array of Mon..Sun`,
      );
    }
    if (typeof win.start !== 'string' || !TIME_HHMM_REGEX.test(win.start)) {
      errors.push(`frontmatter.businessHours.windows[${i}].start must be HH:MM (24h)`);
    }
    if (typeof win.end !== 'string' || !TIME_HHMM_REGEX.test(win.end)) {
      errors.push(`frontmatter.businessHours.windows[${i}].end must be HH:MM (24h)`);
    }
  }
}

export function validatePlaybookContent(relPath, content) {
  const errors = [];

  const pathMatch = PLAYBOOK_PATH_REGEX.exec(relPath);
  if (!pathMatch) {
    errors.push(`Playbook path "${relPath}" must match ^playbooks/[a-z]{2}/[a-z0-9-]+\\.md$`);
  }
  const folderCountry = pathMatch?.[1];

  let parsed;
  try {
    parsed = parseFrontmatter(content);
  } catch (err) {
    errors.push(`YAML frontmatter parse error: ${err instanceof Error ? err.message : String(err)}`);
    return errors;
  }

  const { data, body } = parsed;

  if (!isNonEmptyString(data.provider)) {
    errors.push('frontmatter.provider must be a non-empty string');
  }
  if (typeof data.country !== 'string' || !/^[a-z]{2}$/.test(data.country)) {
    errors.push('frontmatter.country must be a 2-letter lowercase ISO country code');
  } else if (folderCountry && data.country !== folderCountry) {
    errors.push(
      `frontmatter.country ("${data.country}") must match parent folder ("${folderCountry}")`,
    );
  }
  if (typeof data.category !== 'string' || !ALLOWED_CATEGORIES.has(data.category)) {
    errors.push(
      `frontmatter.category must be one of ${[...ALLOWED_CATEGORIES].join(', ')}`,
    );
  }
  if (
    typeof data.recommendedAccountRole !== 'string' ||
    !ALLOWED_ROLES.has(data.recommendedAccountRole)
  ) {
    errors.push('frontmatter.recommendedAccountRole must be "personal" or "bot"');
  }

  validateBusinessHours(data.businessHours, errors);

  if (!isNonEmptyString(data.verificationRequirement)) {
    errors.push('frontmatter.verificationRequirement must be a non-empty string');
  }
  if (!isNonEmptyStringArray(data.escalationTriggers)) {
    errors.push('frontmatter.escalationTriggers must be a non-empty array of strings');
  }
  if (!isNonEmptyStringArray(data.hardStops)) {
    errors.push('frontmatter.hardStops must be a non-empty array of strings');
  }
  if (!isValidIsoDate(data.lastVerified)) {
    errors.push('frontmatter.lastVerified must be a valid YYYY-MM-DD date');
  }

  const headingSet = new Set(
    body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('## ')),
  );
  for (const requiredSection of REQUIRED_SECTIONS) {
    if (!headingSet.has(requiredSection)) {
      errors.push(`Missing required Markdown section: "${requiredSection}"`);
    }
  }

  const piiFindings = scanText(content, relPath, [...PII_RULES, ...PLAYBOOK_EXTRA_PII_RULES]);
  for (const finding of piiFindings) {
    errors.push(
      `Line ${finding.line} [${finding.ruleId}] matched "${finding.match}" (${finding.description})`,
    );
  }

  return errors;
}

function collectMarkdownFiles(dir, rootDir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectMarkdownFiles(full, rootDir, acc);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      acc.push(relative(rootDir, full).replace(/\\/g, '/'));
    }
  }
  return acc.sort();
}

export function lintPlaybooks(repoRoot) {
  const playbooksDir = join(repoRoot, 'playbooks');
  if (!existsSync(playbooksDir)) {
    return { checkedCount: 0, errors: ['Missing playbooks/ directory'] };
  }

  const files = collectMarkdownFiles(playbooksDir, repoRoot).filter(
    (relPath) => relPath !== 'playbooks/TEMPLATE.md',
  );

  if (files.length === 0) {
    return { checkedCount: 0, errors: ['No playbook files found under playbooks/<cc>/<provider>.md'] };
  }

  const allErrors = [];
  for (const relPath of files) {
    const content = readFileSync(join(repoRoot, relPath), 'utf8');
    const fileErrors = validatePlaybookContent(relPath, content);
    for (const msg of fileErrors) {
      allErrors.push(`${relPath}: ${msg}`);
    }
  }

  return { checkedCount: files.length, errors: allErrors };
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
  const { checkedCount, errors } = lintPlaybooks(repoRoot);

  if (errors.length > 0) {
    console.error(`Playbook lint FAILED with ${errors.length} error(s):`);
    for (const err of errors) {
      console.error(`  ${err}`);
    }
    process.exit(1);
  }

  console.log(`Playbook lint passed (${checkedCount} playbooks validated, 0 errors).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
