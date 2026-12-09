#!/usr/bin/env node
/**
 * Generic zero-PII repository hygiene gate.
 *
 * Scans tracked text files (and unstaged non-ignored files locally) for
 * non-synthetic phone JIDs, real phone numbers, national IDs, personal host
 * home paths, personal email addresses, and real credential patterns.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SELF_PATH = 'scripts/check-pii.mjs';
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'coverage', '.worktrees']);

export const PII_RULES = [
  {
    id: 'non-synthetic-phone-jid',
    description: 'Non-synthetic phone JID (only 1555...@s.whatsapp.net is permitted)',
    regex: /\b(?!1555)\d{10,15}(?::\d+)?@s\.whatsapp\.net\b/gi,
  },
  {
    id: 'non-synthetic-phone-number',
    description: 'Non-synthetic E.164 or regional phone number',
    regex: /(?:\+54\s*9[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?\d{4}|\b54911\d{8}\b|\+598\s*9\d[\s-]?\d{3}[\s-]?\d{3}|\b5989\d{7}\b)/g,
  },
  {
    id: 'national-id',
    description: 'Potential national ID (DNI / CUIT / CUIL / CI)',
    regex: /(?:\b(?:DNI|CUIT|CUIL|C\.?I\.?)\s*[:#-]?\s*\d{2}[.-]?\d{3}[.-]?\d{3}(?:-\d)?\b|\b(?:20|23|24|27|30|33|34)-\d{8}-\d\b)/gi,
  },
  {
    id: 'personal-home-path',
    description: 'Personal host home directory path',
    regex: /(?:\/home\/(?!wa-agent\b|agent\b|user\b|runner\b|billcutter\b)[a-z0-9._-]+\/|\/Users\/(?!user\b|runner\b|billcutter\b)[a-z0-9._-]+\/|C:\\Users\\(?!user\b|runner\b|billcutter\b|Public\b|Default\b|YourUser\b)[A-Za-z0-9._-]+\\)/g,
  },
  {
    id: 'personal-email',
    description: 'Personal email address',
    regex: /[a-z0-9._%+-]+@(?:gmail|hotmail|outlook|yahoo|live|icloud|protonmail)\.[a-z]{2,}\b/gi,
  },
  {
    id: 'real-credential',
    description: 'Potential real private key, API token, or bearer secret',
    regex: /(?:-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----|\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9-]{20,}|AIza[0-9A-Za-z_-]{35}|AKIA[0-9A-Z]{16}|xox[baprs]-[0-9A-Za-z-]{10,})\b|\bBearer\s+(?!<|\$|YOUR_|EXAMPLE|REDACTED|TOKEN)[A-Za-z0-9._-]{24,}\b)/g,
  },
];

function walkFiles(rootDir, currentDir = rootDir, acc = []) {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      walkFiles(rootDir, join(currentDir, entry.name), acc);
    } else if (entry.isFile()) {
      const rel = relative(rootDir, join(currentDir, entry.name)).replace(/\\/g, '/');
      acc.push(rel);
    }
  }
  return acc.sort();
}

export function listRepoFiles(repoRoot) {
  if (existsSync(join(repoRoot, '.git'))) {
    try {
      const raw = execFileSync(
        'git',
        ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
        { cwd: repoRoot, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
      );
      const files = new Set();
      for (const entry of raw.toString('utf8').split('\0')) {
        if (entry.length > 0) {
          files.add(entry);
        }
      }
      return [...files].sort();
    } catch {
      // Fall back to filesystem traversal if git metadata is unavailable
    }
  }
  return walkFiles(repoRoot);
}

export function scanText(text, fileLabel, rules = PII_RULES) {
  const lines = text.split(/\r?\n/);
  const findings = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) continue;
    for (const rule of rules) {
      rule.regex.lastIndex = 0;
      let match = rule.regex.exec(line);
      while (match !== null) {
        findings.push({
          file: fileLabel,
          line: i + 1,
          ruleId: rule.id,
          description: rule.description,
          match: match[0],
        });
        match = rule.regex.exec(line);
      }
    }
  }

  return findings;
}

export function scanFile(repoRoot, relPath, rules = PII_RULES) {
  const absPath = resolve(repoRoot, relPath);
  if (!existsSync(absPath) || !statSync(absPath).isFile()) {
    return [];
  }
  const buf = readFileSync(absPath);
  if (buf.includes(0)) {
    return [];
  }
  return scanText(buf.toString('utf8'), relPath, rules);
}

export function runPiiCheck(repoRoot) {
  const files = listRepoFiles(repoRoot);
  const findings = [];
  let scannedCount = 0;

  for (const relPath of files) {
    if (relPath === SELF_PATH) {
      continue;
    }
    scannedCount += 1;
    findings.push(...scanFile(repoRoot, relPath));
  }

  return { scannedCount, findings };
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
  const { scannedCount, findings } = runPiiCheck(repoRoot);

  if (findings.length > 0) {
    console.error(`Zero-PII hygiene check FAILED with ${findings.length} finding(s):`);
    for (const finding of findings) {
      console.error(
        `  ${finding.file}:${finding.line} [${finding.ruleId}] matched "${finding.match}" (${finding.description})`,
      );
    }
    process.exit(1);
  }

  console.log(`Zero-PII hygiene check passed (${scannedCount} files scanned, 0 findings).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
