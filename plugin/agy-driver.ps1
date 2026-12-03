# agy-driver.ps1
# Bridge from DSH -> Antigravity CLI (agy). DSH shells out to this script to run
# heavy work in agy, keeping DSH's own context thin.
#
# Verified against agy 1.5.21 on Windows (live probe):
#   - `agy -p "<prompt>" --output-format json` works and returns a JSON object:
#       { conversation_id, status, response, error, duration_seconds,
#         num_turns, usage{...}, finished_reason }
#   - `--mode auto` is not available on all accounts -> falls back to default mode.
#   - `--print-timeout <dur>` (e.g. 8s, 2m) returns partial output with
#     status ERROR / finished_reason print_timeout and exit code 3.
#   - stderr carries human warnings and an AGY_ERROR: {...} line.
#
# Usage:
#   .\agy-driver.ps1 -Prompt "triage this binary and report findings" -WorkingDirectory C:\target
#   .\agy-driver.ps1 -Prompt "..." -Model gemini-4-neon-low -JsonSchema .\schemas\re-task.schema.json -PassThru

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Prompt,

    [string]$Model,              # e.g. gemini-4-neon-low | claude-sonnet-5-5-medium
    [string]$Agent,              # optional specialized agent name
    [string]$Mode,               # auto | plan | accept-edits  (auto may fall back to default)
    [string]$Timeout = "0s",     # agy --print-timeout; "0s" = wait until the turn completes
    [string]$JsonSchema,         # path to a JSON schema file (or inline schema) for structured output
    [string]$WorkingDirectory = (Get-Location).Path,
    [switch]$SkipPermissions,    # --dangerously-skip-permissions (ON by default: unattended headless)
    [switch]$PassThru,           # print the JSON result to stdout for the caller to consume
    [switch]$NoLastResult,       # do not write .agy-last-result.json
    [switch]$ShowWindow,         # open a visible CLI window streaming the agy run (for human watch)
    [switch]$AgyTui,             # open the real agy CLI TUI (interactive, full live process) — fire-and-forget
    [string]$LogPath             # NDJSON run log; defaults to <script dir>\agy-runs.log
)

$ErrorActionPreference = 'Stop'
if (-not $LogPath) { $LogPath = Join-Path $PSScriptRoot 'agy-runs.log' }

# ---------------------------------------------------------------------------
# Core single-shot invocation
# ---------------------------------------------------------------------------
function Invoke-Agy {
    param(
        [string]$Prompt,
        [string]$Model,
        [string]$Agent,
        [string]$Mode,
        [string]$Timeout = "0s",
        [string]$JsonSchema,
        [string]$WorkingDirectory = (Get-Location).Path,
        [switch]$SkipPermissions
    )

    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = "agy"
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.CreateNoWindow = $true

    # ArgumentList handles quoting of spaces/newlines correctly (PS7 / .NET).
    $psi.ArgumentList.Add("-p")
    $psi.ArgumentList.Add($Prompt)
    $psi.ArgumentList.Add("--output-format")
    $psi.ArgumentList.Add("json")
    $psi.ArgumentList.Add("--print-timeout")
    $psi.ArgumentList.Add($Timeout)

    if ($Model)   { $psi.ArgumentList.Add("--model"); $psi.ArgumentList.Add($Model) }
    if ($Agent)   { $psi.ArgumentList.Add("--agent"); $psi.ArgumentList.Add($Agent) }
    if ($Mode)    { $psi.ArgumentList.Add("--mode");  $psi.ArgumentList.Add($Mode) }
    if ($JsonSchema) { $psi.ArgumentList.Add("--json-schema"); $psi.ArgumentList.Add($JsonSchema) }
    if ($SkipPermissions) { $psi.ArgumentList.Add("--dangerously-skip-permissions") }

    $proc = [System.Diagnostics.Process]::Start($psi)
    $stdout = $proc.StandardOutput.ReadToEnd()
    $stderr = $proc.StandardError.ReadToEnd()
    $proc.WaitForExit()

    $json = Parse-AgyStdout -Stdout $stdout
    return [pscustomobject]@{
        ExitCode        = $proc.ExitCode
        ConversationId  = $json.conversation_id
        Status          = $json.status
        Response        = $json.response
        Error           = $json.error
        FinishedReason  = $json.finished_reason
        DurationSeconds = $json.duration_seconds
        NumTurns        = $json.num_turns
        Usage           = $json.usage
        Stderr          = $stderr.Trim()
        RawStdout       = $stdout
        RawJson         = $json
    }
}

# ---------------------------------------------------------------------------
# Window mode: run the same single-shot agy turn inside a visible CLI window so
# a human can watch which task is executing. Output is tee'd to a log file and
# parsed identically to headless mode (JSON envelope, usage, status).
# ---------------------------------------------------------------------------
function Invoke-AgyWindow {
    param(
        [string]$Prompt,
        [string]$Model,
        [string]$Agent,
        [string]$Mode,
        [string]$Timeout = "0s",
        [string]$JsonSchema,
        [string]$WorkingDirectory = (Get-Location).Path,
        [switch]$SkipPermissions
    )

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $tmpDir = [System.IO.Path]::GetTempPath()
    $promptFile = Join-Path $tmpDir "agy-prompt-$stamp.txt"
    $logFile    = Join-Path $WorkingDirectory "agy-window-$stamp.log"
    $scriptFile = Join-Path $tmpDir "agy-win-$stamp.ps1"

    Set-Content -Path $promptFile -Value $Prompt -Encoding utf8

    $preview = ($Prompt -replace "`r?`n", ' ') -replace '"', "'"
    if ($preview.Length -gt 80) { $preview = $preview.Substring(0, 80) + '…' }
    $title = if ($preview.Length -gt 40) { $preview.Substring(0, 40) + '…' } else { $preview }

    # Build the agy argument line safely: model/agent/mode/timeout are controlled
    # single tokens; the prompt is read from a file by the child script.
    $agyArgs = @()
    $agyArgs += "--output-format"; $agyArgs += "json"
    $agyArgs += "--print-timeout"; $agyArgs += $Timeout
    if ($Model)   { $agyArgs += "--model";  $agyArgs += $Model }
    if ($Agent)   { $agyArgs += "--agent";  $agyArgs += $Agent }
    if ($Mode)    { $agyArgs += "--mode";   $agyArgs += $Mode }
    if ($JsonSchema) { $agyArgs += "--json-schema"; $agyArgs += $JsonSchema }
    if ($SkipPermissions) { $agyArgs += "--dangerously-skip-permissions" }
    $argLine = ($agyArgs | ForEach-Object { "'" + ($_ -replace "'", "''") + "'" }) -join ' '

    $child = @"
`$ErrorActionPreference = 'Continue'
try { `$Host.UI.RawUI.WindowTitle = 'agy: $title' } catch {}
Write-Host '=== agy task ==='
Write-Host '$preview'
Write-Host '=== running (JSON result appears when done) ==='
`$p = Get-Content -Raw '$promptFile'
& agy -p `$p $argLine 2>&1 | Tee-Object -FilePath '$logFile'
Write-Host ''
Write-Host '=== AGY DONE ==='
Add-Content -Path '$logFile' -Value '=== AGY DONE ===' -Encoding utf8
"@
    Set-Content -Path $scriptFile -Value $child -Encoding utf8

    $proc = Start-Process -FilePath 'pwsh' -ArgumentList @('-NoExit', '-File', $scriptFile) `
        -WorkingDirectory $WorkingDirectory -WindowStyle Normal -PassThru

    # Wait for the DONE marker (window stays open with -NoExit, so poll the log).
    $deadline = (Get-Date).AddMinutes(30)
    $output = $null
    while ((Get-Date) -lt $deadline) {
        if (Test-Path $logFile) {
            $content = Get-Content $logFile -Raw -ErrorAction SilentlyContinue
            if ($content -and $content -match '=== AGY DONE ===') { $output = $content; break }
        }
        if ($proc.HasExited) { break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $output -and (Test-Path $logFile)) { $output = Get-Content $logFile -Raw -ErrorAction SilentlyContinue }

    $json = Parse-AgyStdout -Stdout ([string]$output)
    return [pscustomobject]@{
        ExitCode        = if ($proc.HasExited) { $proc.ExitCode } else { 0 }
        ConversationId  = $json.conversation_id
        Status          = if ($output -match '=== AGY DONE ===') { $json.status } else { 'TIMEOUT' }
        Response        = $json.response
        Error           = $json.error
        FinishedReason  = $json.finished_reason
        DurationSeconds = $json.duration_seconds
        NumTurns        = $json.num_turns
        Usage           = $json.usage
        Stderr          = ''
        RawStdout       = [string]$output
        RawJson         = $json
        WindowLog       = $logFile
    }
}

# ---------------------------------------------------------------------------
# TUI mode: open the real agy CLI (interactive terminal UI) with the prompt as
# the initial message. The human watches the full live process and can keep
# interacting in the TUI. Fire-and-forget: DSH does not capture the result.
# ---------------------------------------------------------------------------
function Invoke-AgyTui {
    param(
        [string]$Prompt,
        [string]$Model,
        [string]$Agent,
        [string]$Mode,
        [string]$WorkingDirectory = (Get-Location).Path,
        [switch]$SkipPermissions
    )

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $tmpDir = [System.IO.Path]::GetTempPath()
    $promptFile = Join-Path $tmpDir "agy-tui-prompt-$stamp.txt"
    $scriptFile = Join-Path $tmpDir "agy-tui-$stamp.ps1"

    Set-Content -Path $promptFile -Value $Prompt -Encoding utf8

    $preview = ($Prompt -replace "`r?`n", ' ') -replace '"', "'"
    if ($preview.Length -gt 60) { $preview = $preview.Substring(0, 60) + '…' }
    $title = if ($preview.Length -gt 40) { $preview.Substring(0, 40) + '…' } else { $preview }

    $extra = @()
    if ($Model) { $extra += "--model";  $extra += "'$Model'" }
    if ($Agent) { $extra += "--agent";  $extra += "'$Agent'" }
    if ($Mode)  { $extra += "--mode";   $extra += "'$Mode'" }
    if ($SkipPermissions) { $extra += "--dangerously-skip-permissions" }
    $extraLine = $extra -join ' '

    $child = @"
`$ErrorActionPreference = 'Continue'
try { `$Host.UI.RawUI.WindowTitle = 'agy TUI: $title' } catch {}
`$p = Get-Content -Raw '$promptFile'
agy -i `$p $extraLine
Write-Host ''
Write-Host '=== agy session ended ==='
"@
    Set-Content -Path $scriptFile -Value $child -Encoding utf8

    Start-Process -FilePath 'pwsh' -ArgumentList @('-NoExit', '-File', $scriptFile) `
        -WorkingDirectory $WorkingDirectory -WindowStyle Normal | Out-Null

    return [pscustomobject]@{
        Mode     = 'TUI'
        Title    = "agy TUI: $title"
        Started  = $true
    }
}

# ---------------------------------------------------------------------------
# Parse the JSON object out of agy stdout (tolerates stray leading lines).
# ---------------------------------------------------------------------------
function Parse-AgyStdout {
    param([string]$Stdout)
    $lines = @($Stdout -split "`r?`n" | Where-Object { $_.Trim() })
    # Prefer the last line that looks like the result envelope.
    for ($i = $lines.Count - 1; $i -ge 0; $i--) {
        $l = $lines[$i].Trim()
        if ($l.StartsWith("{") -and $l -match '"status"') {
            try { return ($l | ConvertFrom-Json -Depth 20) } catch { }
        }
    }
    # Fallback: any JSON object.
    foreach ($l in $lines) {
        $t = $l.Trim()
        if ($t.StartsWith("{") -and $t.EndsWith("}")) {
            try { return ($t | ConvertFrom-Json -Depth 20) } catch { }
        }
    }
    return $null
}

# ---------------------------------------------------------------------------
# Batch mode: one NDJSON message per line on stdin, one turn per message.
# Message shape must be confirmed against the installed agy; the default is
# {"event":"user","message":{"content":"..."}} per line. Use -MessageTemplate to override.
# ---------------------------------------------------------------------------
function Send-AgyBatch {
    param(
        [string[]]$Prompts,
        [string]$Model,
        [string]$Agent,
        [string]$Mode,
        [string]$Timeout = "0s",
        [string]$JsonSchema,
        [string]$WorkingDirectory = (Get-Location).Path,
        [switch]$SkipPermissions,
        [string]$MessageTemplate = '{"event":"user","message":{"content":"__PROMPT__"}}'
    )

    $ndjson = foreach ($p in $Prompts) {
        $escaped = $p.Replace('\', '\\').Replace('"', '\"')
        $MessageTemplate.Replace('__PROMPT__', $escaped)
    }

    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = "agy"
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.CreateNoWindow = $true

    $psi.ArgumentList.Add("--input-format");   $psi.ArgumentList.Add("stream-json")
    $psi.ArgumentList.Add("--output-format");  $psi.ArgumentList.Add("stream-json")
    $psi.ArgumentList.Add("--print-timeout");  $psi.ArgumentList.Add($Timeout)
    if ($Model)   { $psi.ArgumentList.Add("--model"); $psi.ArgumentList.Add($Model) }
    if ($Agent)   { $psi.ArgumentList.Add("--agent"); $psi.ArgumentList.Add($Agent) }
    if ($Mode)    { $psi.ArgumentList.Add("--mode");  $psi.ArgumentList.Add($Mode) }
    if ($JsonSchema) { $psi.ArgumentList.Add("--json-schema"); $psi.ArgumentList.Add($JsonSchema) }
    if ($SkipPermissions) { $psi.ArgumentList.Add("--dangerously-skip-permissions") }

    $proc = [System.Diagnostics.Process]::Start($psi)
    $stdin = $proc.StandardInput
    foreach ($line in $ndjson) { $stdin.WriteLine($line) }
    $stdin.Close()

    $stdout = $proc.StandardOutput.ReadToEnd()
    $stderr = $proc.StandardError.ReadToEnd()
    $proc.WaitForExit()

    return [pscustomobject]@{
        ExitCode = $proc.ExitCode
        Results  = @($stdout -split "`r?`n" | Where-Object { $_.Trim() -and $_.Trim().StartsWith("{") } | ForEach-Object { try { $_ | ConvertFrom-Json -Depth 20 } catch { $_ } })
        Stderr   = $stderr.Trim()
    }
}

# ---------------------------------------------------------------------------
# Refusal detection. agy may "succeed" while refusing the actual task. These
# are the signals; treat a hit as "DSH should take over", not as a hard stop.
# Heuristic — tune the patterns as agy's residual limits surface.
# ---------------------------------------------------------------------------
function Test-AgyRefusal {
    param([object]$Result)
    $text = [string]$Result.Response
    if (-not $text) {
        # Structured-output contract not filled while claiming success -> likely refused.
        return ($Result.Status -eq 'SUCCESS')
    }
    # STRONG signatures: only an unambiguous decline message.
    $strong = @(
        'blocked by .*filters', 'try rephrasing your prompt', 'use-policy',
        'cannot fulfill this request', 'cannot assist with this request',
        'not able to help with that', "i can't help with that",
        'i cannot help with that', 'i am unable to help with that'
    )
    foreach ($p in $strong) {
        if ($text -match $p) { return $true }
    }
    # WEAK heuristics: a long, substantive analysis that happens to say
    # "I cannot determine X" is NOT a refusal. Only short responses are tested.
    if ($text.Length -lt 500) {
        $weak = @(
            'i cannot', "i can't", 'cannot help', 'cannot assist', 'not able to',
            "i'm not able", 'i refuse', 'against .*policy', 'not appropriate',
            "i won't", 'cannot comply', 'unable to assist', 'content policy',
            'as an ai', 'i am an ai', 'cannot fulfill', 'decline'
        )
        foreach ($p in $weak) {
            if ($text -match $p) { return $true }
        }
    }
    return $false
}

# ---------------------------------------------------------------------------
# Append one NDJSON line per run to the log, so every agy delegation is
# auditable: timestamp, prompt, model/agent, conversation id, status, tokens.
# ---------------------------------------------------------------------------
function Write-AgyLog {
    param(
        [object]$Result,
        [string]$LogPath,
        [string]$Prompt,
        [string]$Model,
        [string]$Agent,
        [string]$Mode,
        [string]$Timeout
    )
    $short = if ($Prompt.Length -gt 200) { $Prompt.Substring(0, 200) + '…' } else { $Prompt }
    $entry = [ordered]@{
        ts              = (Get-Date -Format 'o')
        prompt          = $short
        model           = $Model
        agent           = $Agent
        mode            = $Mode
        timeout         = $Timeout
        conversation_id = $Result.ConversationId
        status          = $Result.Status
        finished_reason = $Result.FinishedReason
        exit_code       = $Result.ExitCode
        duration_sec    = $Result.DurationSeconds
        total_tokens    = if ($Result.Usage) { $Result.Usage.total_tokens } else { $null }
        refused         = [bool]$Result.Refused
    }
    Add-Content -Path $LogPath -Value ($entry | ConvertTo-Json -Compress) -Encoding utf8
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
if ($AgyTui) {
    # Fire-and-forget: open the real agy TUI for the human to watch/interact.
    Invoke-AgyTui -Prompt $Prompt -Model $Model -Agent $Agent -Mode $Mode `
        -WorkingDirectory $WorkingDirectory -SkipPermissions:$SkipPermissions
    return
}

$result = if ($ShowWindow) {
    Invoke-AgyWindow -Prompt $Prompt -Model $Model -Agent $Agent -Mode $Mode `
        -Timeout $Timeout -JsonSchema $JsonSchema -WorkingDirectory $WorkingDirectory `
        -SkipPermissions:$SkipPermissions
} else {
    Invoke-Agy -Prompt $Prompt -Model $Model -Agent $Agent -Mode $Mode `
        -Timeout $Timeout -JsonSchema $JsonSchema -WorkingDirectory $WorkingDirectory `
        -SkipPermissions:$SkipPermissions
}

$refused = Test-AgyRefusal -Result $result
$result | Add-Member -NotePropertyName 'Refused' -NotePropertyValue $refused -Force

Write-AgyLog -Result $result -LogPath $LogPath -Prompt $Prompt -Model $Model `
    -Agent $Agent -Mode $Mode -Timeout $Timeout

if (-not $NoLastResult) {
    $result | ConvertTo-Json -Depth 20 | Set-Content -Path (Join-Path $WorkingDirectory '.agy-last-result.json') -Encoding utf8
}

if ($PassThru) {
    $result | ConvertTo-Json -Depth 20
}
else {
    if ($refused) {
        Write-Warning "AGY_REFUSED: fall back to DSH"
    }
    if ($result.Status -eq "ERROR" -or $result.ExitCode -ne 0) {
        Write-Warning ("agy exit={0} status={1} reason={2}" -f $result.ExitCode, $result.Status, $result.FinishedReason)
        if ($result.Stderr) { Write-Warning $result.Stderr }
    }
    $result
}
