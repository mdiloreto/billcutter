# Scheduled-Task Templates for `billcutter`

`billcutter` separates deterministic, zero-token background reminders from AI-assisted discovery runs:

1. **Zero-Token OS Schedulers (Linux systemd, macOS launchd, Windows Task Scheduler)**:
   - Run `digest --check-expiries` on Monday mornings and daily at 10:00 local time. Each run checks due items and produces a digest using **zero LLM tokens**. Set the renewal lead time with `BILLCUTTER_RENEWAL_LEAD_DAYS` (15 days by default).
2. **AI-Client Scheduled Discovery Runs (Claude Desktop, OpenCode)**:
   - Run the `discount-research` skill weekly in an isolated **`ops` profile** connected only to the loopback `billcutter` Domain MCP (`read` + `propose` scopes).
   - **Security Invariant I7**: Scheduled discovery runs MUST NEVER hold `wa-mcp-gateway` send mandates. They only record structured opportunities and competitor anchors for owner review.

## Placeholders to Replace Before Installing

| Placeholder | Meaning | Example |
| --- | --- | --- |
| `<BILLCUTTER_REPO_DIR>` | Local checkout directory of `billcutter` | `/home/user/billcutter` or `/Users/user/billcutter` |
| `<BILLCUTTER_MCP_URL>` | Loopback URL of `billcutter` Domain MCP | `http://127.0.0.1:8796/mcp` |
| `<BILLCUTTER_LOG_DIR>` | Writable log directory for scheduled runs | `/Users/user/Library/Logs/billcutter` |
| `<IANA_TIMEZONE>` | Local IANA timezone | `America/Argentina/Buenos_Aires` |
| `<NODE_BIN>` | Absolute path to Node.js 24+ / 26 binary | `/usr/local/bin/node` |

## Included Templates

- `claude-desktop-scheduled-task.json` — Weekly promotion research and upcoming expiry check prompt for Claude Desktop scheduled tasks (`ops` profile).
- `opencode-scheduled-task.json` — Weekly loopback `billcutter` + `ops` profile scheduled run for OpenCode.
- `linux-systemd/billcutter-digest.service` & `billcutter-digest.timer` — User-level systemd oneshot service + persistent calendar timer (`~/.config/systemd/user/`).
- `macos-launchd/dev.whatsapp-agents.billcutter-digest.plist` — User-level launchd agent (`~/Library/LaunchAgents/`).
- `windows-task-scheduler/billcutter-digest.xml` — Importable Windows Task Scheduler XML.

## Install the native templates

Build the checkout with `npm ci --ignore-scripts` and `npm run build` before installing a task. The digest uses `data/billcutter.sqlite` relative to its working directory by default. If the ledger lives elsewhere, configure `BILLCUTTER_DB_PATH` in the task's launch environment. The scheduler process needs write access to the ledger and must run separately from a server using that same database.

- **Windows.** Save the XML as UTF-8. Set `Command` to the absolute path to `node.exe` and `WorkingDirectory` to the checkout. The template defaults to `%USERPROFILE%\billcutter`. Register it under the account that should run it with `schtasks /Create /TN "BillcutterDigest" /XML billcutter-digest.xml`. The interactive principal runs while that account is signed in.
- **macOS.** Fill the plist placeholders with absolute paths and create the configured log directory. From the user's graphical session, load the rendered LaunchAgent with `launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/dev.whatsapp-agents.billcutter-digest.plist`.

## Validation

Validate syntax, required sections, and zero-PII hygiene for all templates:

```bash
npm run lint:schedules
npm run check:pii
```

CI also registers and starts the Windows and macOS tasks on demand in disposable checkouts. The jobs verify completion and a persisted digest. Calendar wakeups and login behavior need verification on the target machine.
