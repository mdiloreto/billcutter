#!/usr/bin/env bash
set -euo pipefail

repository="$(pwd -P)"
node_bin="$(node -p 'process.execPath')"
database="$repository/data/billcutter.sqlite"
if [[ -e "$database" ]]; then
  echo 'The test checkout already contains a Billcutter ledger' >&2
  exit 1
fi

uid="$(id -u)"
domain="gui/$uid"
if ! launchctl print "$domain" >/dev/null 2>&1; then
  domain="user/$uid"
  launchctl print "$domain" >/dev/null
fi
echo "macOS $(sw_vers -productVersion) ($(uname -m)), image ${ImageOS:-unknown} ${ImageVersion:-unknown}, launchd domain ${domain%/*}"

umask 077
scratch="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/billcutter-launchd.XXXXXXXX")"
template="$repository/templates/schedules/macos-launchd/dev.whatsapp-agents.billcutter-digest.plist"
plist="$scratch/task.plist"
label="dev.whatsapp-agents.billcutter-digest.qa.${scratch##*.}"
service="$domain/$label"
stdout_log="$scratch/digest.out"

cleanup() {
  local result=$?
  trap - EXIT
  if launchctl print "$service" >/dev/null 2>&1; then
    launchctl bootout "$service" || result=1
  fi
  if launchctl print "$service" >/dev/null 2>&1; then
    echo 'The test launch agent is still registered' >&2
    result=1
  fi
  find "$scratch" -depth -delete || result=1
  exit "$result"
}
trap cleanup EXIT

plutil -lint "$template"
python3 - "$template" "$plist" "$node_bin" "$repository" "$scratch" "$label" "$database" <<'PY'
import datetime
import pathlib
import plistlib
import sys

template, plist, node, repository, scratch, label, database = sys.argv[1:]
with open(template, "rb") as source:
    job = plistlib.load(source)
job["Label"] = label
job["ProgramArguments"][0] = node
job["ProgramArguments"][1] = str(pathlib.Path(repository) / "apps/cost-saver-agent/dist/cli.js")
job["WorkingDirectory"] = repository
job["EnvironmentVariables"]["TZ"] = "UTC"
job["EnvironmentVariables"]["BILLCUTTER_DB_PATH"] = database
job["StandardOutPath"] = str(pathlib.Path(scratch) / "digest.out")
job["StandardErrorPath"] = str(pathlib.Path(scratch) / "digest.err")
# Keep calendar triggers in the job and prevent them from racing the on-demand check.
for trigger in job["StartCalendarInterval"]:
    trigger["Hour"] = (datetime.datetime.now().hour + 2) % 24
with open(plist, "wb") as rendered:
    plistlib.dump(job, rendered)
PY

plutil -lint "$plist"
launchctl bootstrap "$domain" "$plist"
launchctl kickstart "$service"

deadline=$((SECONDS + 45))
while (( SECONDS < deadline )); do
  state="$(launchctl print "$service")"
  last_exit="$(awk -F ' = ' '/^[[:space:]]*last exit code = / { print $2 }' <<< "$state")"
  if [[ "$last_exit" =~ ^[0-9]+$ ]]; then
    if [[ "$last_exit" != 0 ]]; then
      echo "launchd digest returned $last_exit" >&2
      cat "$scratch/digest.err" >&2
      exit 1
    fi
    break
  fi
  sleep 1
done
if [[ "${last_exit:-}" != 0 ]]; then
  echo 'launchd did not report a successful exit before the deadline' >&2
  exit 1
fi

"$node_bin" --input-type=module - "$database" "$stdout_log" <<'JS'
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const result = JSON.parse(readFileSync(process.argv[3], 'utf8'));
if (result.ok !== true) throw new Error('Scheduled digest did not report success');
const db = new DatabaseSync(process.argv[2], { readOnly: true });
const digest = db.prepare('SELECT event_id FROM sdk_delivery_feed WHERE event_type = ? AND event_id = ?')
  .get('savings_digest', result.eventId);
db.close();
if (!digest) throw new Error('Scheduled digest is missing from the test ledger');
console.log('launchd ran Billcutter. Result 0, persisted digest', digest.event_id);
JS
