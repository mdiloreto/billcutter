import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const CHECK_PII_SCRIPT = join(REPO_ROOT, 'scripts', 'check-pii.mjs');
const LINT_PLAYBOOKS_SCRIPT = join(REPO_ROOT, 'scripts', 'lint-playbooks.mjs');
const LINT_SCHEDULES_SCRIPT = join(REPO_ROOT, 'scripts', 'lint-schedules.mjs');

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runNodeScript(scriptPath: string, rootDir: string): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [scriptPath, '--root', rootDir], {
    encoding: 'utf8',
  });
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

function buildValidPlaybook(overrides?: Partial<{
  country: string;
  timezone: string;
  extraFrontmatter: string;
  omitLastVerified: boolean;
  omitHardStopsSection: boolean;
  extraBodyLine: string;
}>): string {
  const country = overrides?.country ?? 'ar';
  const timezone = overrides?.timezone ?? 'America/Argentina/Buenos_Aires';
  const lastVerifiedLine = overrides?.omitLastVerified ? '' : 'lastVerified: "2026-12-09"\n';
  const extraFrontmatter = overrides?.extraFrontmatter ? `${overrides.extraFrontmatter}\n` : '';
  const hardStopsSection = overrides?.omitHardStopsSection
    ? ''
    : '\n## Hard Stops\n\n- Require explicit owner confirmation before any binding change.\n';
  const extraBodyLine = overrides?.extraBodyLine ? `\n${overrides.extraBodyLine}\n` : '';

  return [
    '---',
    'provider: "Example Provider"',
    `country: "${country}"`,
    'category: "telecom"',
    'recommendedAccountRole: "personal"',
    'businessHours:',
    `  timezone: "${timezone}"`,
    '  windows:',
    '    - days: [Mon, Tue, Wed, Thu, Fri]',
    '      start: "09:00"',
    '      end: "18:00"',
    'verificationRequirement: "Confirm <OFFICIAL_VERIFIED_CHANNEL> badge before outreach."',
    'escalationTriggers:',
    '  - "Bot loops twice"',
    'hardStops:',
    '  - "Never accept binding changes without explicit owner approval"',
    `${extraFrontmatter}${lastVerifiedLine}---`,
    '',
    '# Example Provider Playbook',
    '',
    '## Menu Navigation',
    '',
    '- Use `wa_menu_reply` with deterministic text fallback.',
    '',
    '## Human Escalation Tactics',
    '',
    '- Request a human retention advisor during business hours.',
    '',
    '## Negotiation Anchors',
    '',
    '- Compare public competitor bundles.',
    '',
    '## Written-Terms Checklist',
    '',
    '- Capture `<CASE_NUMBER>` and tax-inclusive monthly total.',
    hardStopsSection,
    '## Fallback Channels',
    '',
    '- Phone fallback: `<OFFICIAL_RETENTION_LINE>`.',
    extraBodyLine,
  ].join('\n');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('scripts/check-pii.mjs', () => {
  it('passes cleanly on the billcutter repository', () => {
    const res = runNodeScript(CHECK_PII_SCRIPT, REPO_ROOT);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Zero-PII hygiene check passed');
  });

  it('allows synthetic WhatsApp JIDs and generic home paths', () => {
    const dir = createTempDir('billcutter-pii-ok-');
    writeFileSync(
      join(dir, 'sample.txt'),
      [
        'synthetic jid: 15551234567@s.whatsapp.net',
        'generic linux path: /home/user/billcutter',
        'generic mac path: /Users/user/billcutter',
        'placeholder phone: <OFFICIAL_SUPPORT_PHONE>',
      ].join('\n'),
      'utf8',
    );

    const res = runNodeScript(CHECK_PII_SCRIPT, dir);
    expect(res.status).toBe(0);
  });

  it('fails on non-synthetic JIDs, regional phones, national IDs, personal paths, emails, and credentials', () => {
    const dir = createTempDir('billcutter-pii-bad-');
    const nonSyntheticJid = ['549', '1144445555', '@s.whatsapp.net'].join('');
    const regionalPhone = ['+', '549', '1155556666'].join('');
    const nationalId = ['20', '-', '30123456', '-', '7'].join('');
    const personalPath = ['/', 'home', '/', 'realperson', '/', 'notes.txt'].join('');
    const personalEmail = ['person.example', '@', 'gmail', '.com'].join('');
    const fakeToken = ['ghp_', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('');

    writeFileSync(
      join(dir, 'leak.txt'),
      [
        nonSyntheticJid,
        regionalPhone,
        nationalId,
        personalPath,
        personalEmail,
        fakeToken,
      ].join('\n'),
      'utf8',
    );

    const res = runNodeScript(CHECK_PII_SCRIPT, dir);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('non-synthetic-phone-jid');
    expect(res.stderr).toContain('non-synthetic-phone-number');
    expect(res.stderr).toContain('national-id');
    expect(res.stderr).toContain('personal-home-path');
    expect(res.stderr).toContain('personal-email');
    expect(res.stderr).toContain('real-credential');
  });
});

describe('scripts/lint-playbooks.mjs', () => {
  it('validates all 5 v1 community playbooks in the repository', () => {
    const res = runNodeScript(LINT_PLAYBOOKS_SCRIPT, REPO_ROOT);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('5 playbooks validated, 0 errors');
  });

  it('fails when a required frontmatter field is missing', () => {
    const dir = createTempDir('billcutter-pb-missing-fm-');
    mkdirSync(join(dir, 'playbooks', 'ar'), { recursive: true });
    writeFileSync(
      join(dir, 'playbooks', 'ar', 'sample.md'),
      buildValidPlaybook({ omitLastVerified: true }),
      'utf8',
    );

    const res = runNodeScript(LINT_PLAYBOOKS_SCRIPT, dir);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('frontmatter.lastVerified');
  });

  it('fails when frontmatter country mismatches parent directory or timezone is invalid', () => {
    const dir = createTempDir('billcutter-pb-mismatch-');
    mkdirSync(join(dir, 'playbooks', 'ar'), { recursive: true });
    writeFileSync(
      join(dir, 'playbooks', 'ar', 'sample.md'),
      buildValidPlaybook({ country: 'uy', timezone: 'Mars/Olympus_Mons' }),
      'utf8',
    );

    const res = runNodeScript(LINT_PLAYBOOKS_SCRIPT, dir);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('must match parent folder');
    expect(res.stderr).toContain('valid IANA timezone');
  });

  it('fails when a required Markdown section is missing or PII is embedded', () => {
    const dir = createTempDir('billcutter-pb-sec-pii-');
    mkdirSync(join(dir, 'playbooks', 'ar'), { recursive: true });
    const badPhone = ['+', '549', '1144445555'].join('');
    writeFileSync(
      join(dir, 'playbooks', 'ar', 'sample.md'),
      buildValidPlaybook({
        omitHardStopsSection: true,
        extraBodyLine: `Do not call ${badPhone}`,
      }),
      'utf8',
    );

    const res = runNodeScript(LINT_PLAYBOOKS_SCRIPT, dir);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('Missing required Markdown section: "## Hard Stops"');
    expect(res.stderr).toContain('non-synthetic-phone-number');
  });

  it('fails when playbook path violates playbooks/<cc>/<provider>.md', () => {
    const dir = createTempDir('billcutter-pb-bad-path-');
    mkdirSync(join(dir, 'playbooks', 'ARG'), { recursive: true });
    writeFileSync(join(dir, 'playbooks', 'ARG', 'Bad_Name.md'), buildValidPlaybook(), 'utf8');

    const res = runNodeScript(LINT_PLAYBOOKS_SCRIPT, dir);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('must match ^playbooks/[a-z]{2}/[a-z0-9-]+\\.md$');
  });
});

describe('scripts/lint-schedules.mjs', () => {
  it('validates all scheduled-task templates in the repository', () => {
    const res = runNodeScript(LINT_SCHEDULES_SCRIPT, REPO_ROOT);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Schedule template lint passed');
  });

  it('fails on invalid JSON, malformed XML, missing systemd sections, and personal paths', () => {
    const dir = createTempDir('billcutter-sched-bad-');
    mkdirSync(join(dir, 'templates', 'schedules', 'linux-systemd'), { recursive: true });
    mkdirSync(join(dir, 'templates', 'schedules', 'macos-launchd'), { recursive: true });

    writeFileSync(join(dir, 'templates', 'schedules', 'broken.json'), '{ invalid json', 'utf8');
    writeFileSync(
      join(dir, 'templates', 'schedules', 'linux-systemd', 'broken.timer'),
      '[Unit]\nDescription=Broken\n',
      'utf8',
    );
    const leakedHome = ['/', 'Users', '/', 'realperson', '/', 'billcutter'].join('');
    writeFileSync(
      join(dir, 'templates', 'schedules', 'macos-launchd', 'broken.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>${leakedHome}</dict></plist>\n`,
      'utf8',
    );

    const res = runNodeScript(LINT_SCHEDULES_SCRIPT, dir);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('Invalid JSON');
    expect(res.stderr).toContain('Missing [Timer] section');
    expect(res.stderr).toContain('Mismatched closing tag');
    expect(res.stderr).toContain('personal-home-path');
  });
});

describe('skills/discount-research/SKILL.md', () => {
  it('declares valid YAML frontmatter and covers all three discovery tiers and I7 anti-homebanking rules', () => {
    const skillPath = join(REPO_ROOT, 'skills', 'discount-research', 'SKILL.md');
    const content = readFileSync(skillPath, 'utf8');

    expect(content.startsWith('---\n')).toBe(true);
    expect(content).toMatch(/^name:\s*discount-research$/m);
    expect(content).toMatch(/^description:\s*.+$/m);
    expect(content).toContain('Tier 0');
    expect(content).toContain('Tier 1');
    expect(content).toContain('Tier 2');
    expect(content).toContain('Anti-Homebanking');
    expect(content).toContain('Invariant I7');
    expect(content).toContain('billcutter_profile_upsert');
    expect(content).toContain('billcutter_opportunity_upsert');
    expect(content).toContain('propose');
  });
});
