# Scheduled-Task Templates for `billcutter`

`billcutter` separates deterministic, zero-token background reminders from AI-assisted discovery runs:

1. **Zero-Token OS Schedulers (Linux systemd, macOS launchd, Windows Task Scheduler)**:
   - Trigger `apps/cost-saver-agent` on a weekly and pre-expiry schedule (15-day / 5-day reminders and weekly savings digests) using **zero LLM tokens**.
2. **AI-Client Scheduled Discovery Runs (Claude Desktop, OpenCode)**:
   - Run the `discount-research` skill weekly in an isolated **`ops` profile** connected only to the loopback `billcutter` Domain MCP (`read` + `propose` scopes).
   - **Security Invariant I7**: Scheduled discovery runs MUST NEVER hold `wa-mcp-gateway` send mandates. They only record structured opportunities and competitor anchors for owner review.

## Placeholders to Replace Before Installing

| Placeholder | Meaning | Example |
| --- | --- | --- |
| `<BILLCUTTER_REPO_DIR>` | Local checkout directory of `billcutter` | `/home/user/billcutter` or `/Users/user/billcutter` |
| `<BILLCUTTER_MCP_URL>` | Loopback URL of `billcutter` Domain MCP | `http://127.0.0.1:8795/mcp` |
| `<BILLCUTTER_LOG_DIR>` | Writable log directory for scheduled runs | `/Users/user/Library/Logs/billcutter` |
| `<IANA_TIMEZONE>` | Local IANA timezone | `America/Argentina/Buenos_Aires` |
| `<NODE_BIN>` | Absolute path to Node.js 24+ / 26 binary | `/usr/local/bin/node` |

## Included Templates

- `claude-desktop-scheduled-task.json` — Weekly promotion research and upcoming expiry check prompt for Claude Desktop scheduled tasks (`ops` profile).
- `opencode-scheduled-task.json` — Weekly loopback `billcutter` + `ops` profile scheduled run for OpenCode.
- `linux-systemd/billcutter-digest.service` & `billcutter-digest.timer` — User-level systemd oneshot service + persistent calendar timer (`~/.config/systemd/user/`).
- `macos-launchd/dev.whatsapp-agents.billcutter-digest.plist` — User-level launchd agent (`~/Library/LaunchAgents/`).
- `windows-task-scheduler/billcutter-digest.xml` — Importable Windows Task Scheduler XML (`schtasks /Create /TN "BillcutterDigest" /XML billcutter-digest.xml`).

## Validation

Validate syntax, required sections, and zero-PII hygiene for all templates:

```bash
npm run lint:schedules
npm run check:pii
```
