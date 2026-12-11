$ErrorActionPreference = 'Stop'
$repository = (Get-Location).Path
$node = & node -p 'process.execPath'
if ($LASTEXITCODE -ne 0) { throw 'Could not locate Node.js' }

$database = Join-Path $repository 'data/billcutter.sqlite'
if (Test-Path -LiteralPath $database) { throw 'The test checkout already contains a Billcutter ledger' }

$template = Join-Path $repository 'templates/schedules/windows-task-scheduler/billcutter-digest.xml'
$task = [System.Xml.XmlDocument]::new()
$task.PreserveWhitespace = $true
$task.Load($template)
$namespace = $task.DocumentElement.NamespaceURI
$names = [System.Xml.XmlNamespaceManager]::new($task.NameTable)
$names.AddNamespace('task', $namespace)

$task.SelectSingleNode('//task:Exec/task:Command', $names).InnerText = $node
$task.SelectSingleNode('//task:Exec/task:WorkingDirectory', $names).InnerText = $repository
$principal = $task.SelectSingleNode('//task:Principal', $names)
$user = $task.CreateElement('UserId', $namespace)
$user.InnerText = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
[void]$principal.PrependChild($user)

# Prevent a scheduled run during registration. This check triggers the task on demand.
foreach ($boundary in $task.SelectNodes('//task:StartBoundary', $names)) {
    $boundary.InnerText = $boundary.InnerText -replace '^\d{4}-\d{2}-\d{2}', '2099-01-01'
}

$name = "Billcutter-QA-$([Guid]::NewGuid().ToString('N'))"
$rendered = Join-Path ([IO.Path]::GetTempPath()) "$name.xml"
$registered = $false
try {
    $task.Save($rendered)
    & schtasks.exe /Create /TN $name /XML $rendered
    if ($LASTEXITCODE -ne 0) { throw 'Task Scheduler rejected the rendered template' }
    $registered = $true
    Write-Output "Windows image $env:ImageOS $env:ImageVersion ($env:PROCESSOR_ARCHITECTURE), logon type $($principal.LogonType)"

    $before = (Get-ScheduledTaskInfo -TaskPath '\' -TaskName $name).LastRunTime
    Start-ScheduledTask -TaskPath '\' -TaskName $name
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        Start-Sleep -Milliseconds 500
        $info = Get-ScheduledTaskInfo -TaskPath '\' -TaskName $name
        $state = (Get-ScheduledTask -TaskPath '\' -TaskName $name).State
        $finished = $info.LastRunTime -gt $before -and
            $state -notin @('Running', 'Queued') -and
            $info.LastTaskResult -notin @(0x41301, 0x41303)
    } until ($finished -or [DateTime]::UtcNow -ge $deadline)
    if (-not $finished -or $info.LastTaskResult -ne 0) {
        throw "Task did not complete successfully (state $state, result $($info.LastTaskResult))"
    }

    @'
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.argv[2], { readOnly: true });
const digest = db.prepare('SELECT event_id FROM sdk_delivery_feed WHERE event_type = ? LIMIT 1').get('savings_digest');
db.close();
if (!digest) throw new Error('Scheduled digest is missing from the test ledger');
console.log('Task Scheduler ran Billcutter. Result 0, persisted digest', digest.event_id);
'@ | & $node --input-type=module - $database
    if ($LASTEXITCODE -ne 0) { throw 'Could not verify the test ledger' }
} finally {
    if ($registered) {
        if ((Get-ScheduledTask -TaskPath '\' -TaskName $name).State -in @('Running', 'Queued')) {
            Stop-ScheduledTask -TaskPath '\' -TaskName $name
        }
        Unregister-ScheduledTask -TaskPath '\' -TaskName $name -Confirm:$false
        if (Get-ScheduledTask -TaskPath '\' -TaskName $name -ErrorAction SilentlyContinue) {
            throw 'The test task is still registered'
        }
    }
    if (Test-Path -LiteralPath $rendered) { Remove-Item -LiteralPath $rendered }
}
