# agy-driver.ps1
# Standalone PowerShell bridge for Antigravity CLI (agy).
# Note: The v3 Node.js plugin invokes `agy` directly over `stream-json`; this
# script remains bundled for standalone CLI usage, visible-window runs, and TUI handoff.
#
# Usage:
#   .\agy-driver.ps1 -Prompt "audit parser module and summarize edge cases" -WorkingDirectory C:\repo
#   .\agy-driver.ps1 -Prompt "..." -Model gemini-4-neon-low -JsonSchema .\schemas\re-task.schema.json -PassThru

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Prompt,

    [string]$Model,                    # e.g. gemini-4-neon-xhigh | claude-opus-5-5-high
    [string]$Effort,                   # low | medium | high | xhigh | max
    [string]$Agent,                    # optional specialized agent name
    [string]$Mode,                     # auto | plan | accept-edits
    [string]$ConversationId,           # continue a previous agy conversation by ID (--conversation)
    [switch]$ContinueLast,             # continue the most recent agy conversation (--continue)
    [string[]]$AddDir,                 # extra directories attached via --add-dir
    [string]$Timeout = "0s",           # agy --print-timeout; "0s" = wait until the turn completes
    [string]$JsonSchema,               # path to a JSON schema file (or inline schema) for structured output
    [string]$WorkingDirectory = (Get-Location).Path,
    [switch]$SkipPermissions = $true,  # --dangerously-skip-permissions (pass -SkipPermissions:$false to disable)
    [switch]$IncludeRaw,               # include RawStdout / RawJson in output (omitted by default)
    [switch]$PassThru,                 # print the JSON result to stdout for the caller to consume
    [switch]$NoLastResult,             # do not write .agy-last-result.json
    [switch]$ShowWindow,               # open a visible CLI window streaming the agy run
    [switch]$AgyTui,                   # open the interactive agy CLI TUI (fire-and-forget)
    [string]$LogPath                   # NDJSON run log; defaults to <script dir>\agy-runs.log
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
        [string]$Effort,
        [string]$Agent,
        [string]$Mode,
        [string]$ConversationId,
        [switch]$ContinueLast,
        [string[]]$AddDir,
        [string]$Timeout = "0s",
        [string]$JsonSchema,
        [string]$WorkingDirectory = (Get-Location).Path,
        [switch]$SkipPermissions,
        [switch]$IncludeRaw
    )

    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = "agy"
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.CreateNoWindow = $true

    $psi.ArgumentList.Add("-p")
    $psi.ArgumentList.Add($Prompt)
    $psi.ArgumentList.Add("--output-format")
    $psi.ArgumentList.Add("json")
    $psi.ArgumentList.Add("--print-timeout")
    $psi.ArgumentList.Add($Timeout)

    if ($Model)                            { $psi.ArgumentList.Add("--model"); $psi.ArgumentList.Add($Model) }
    if ($Effort -and $Effort -ne 'auto')   { $psi.ArgumentList.Add("--effort"); $psi.ArgumentList.Add($Effort) }
    if ($Agent)                            { $psi.ArgumentList.Add("--agent"); $psi.ArgumentList.Add($Agent) }
    if ($Mode)                             { $psi.ArgumentList.Add("--mode");  $psi.ArgumentList.Add($Mode) }
    if ($ConversationId)                   { $psi.ArgumentList.Add("--conversation"); $psi.ArgumentList.Add($ConversationId) }
    elseif ($ContinueLast)                 { $psi.ArgumentList.Add("--continue") }
    if ($JsonSchema)                       { $psi.ArgumentList.Add("--json-schema"); $psi.ArgumentList.Add($JsonSchema) }
    if ($AddDir) {
        foreach ($d in $AddDir) {
            if ($d) { $psi.ArgumentList.Add("--add-dir"); $psi.ArgumentList.Add($d) }
        }
    }
    if ($SkipPermissions)                  { $psi.ArgumentList.Add("--dangerously-skip-permissions") }

    $proc = [System.Diagnostics.Process]::Start($psi)
    $stdout = $proc.StandardOutput.ReadToEnd()
    $stderr = $proc.StandardError.ReadToEnd()
    $proc.WaitForExit()

    $json = Parse-AgyStdout -Stdout $stdout
    $obj = [ordered]@{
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
    }
    if ($IncludeRaw) {
        $obj.RawStdout = $stdout
        $obj.RawJson   = $json
    }
    return [pscustomobject]$obj
}

# ---------------------------------------------------------------------------
# Window mode: run a single-shot agy turn inside a visible CLI window.
# ---------------------------------------------------------------------------
function Invoke-AgyWindow {
    param(
        [string]$Prompt,
        [string]$Model,
        [string]$Effort,
        [string]$Agent,
        [string]$Mode,
        [string]$ConversationId,
        [switch]$ContinueLast,
        [string]$Timeout = "0s",
        [string]$JsonSchema,
        [string]$WorkingDirectory = (Get-Location).Path,
        [switch]$SkipPermissions,
        [switch]$IncludeRaw
    )

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $tmpDir = [System.IO.Path]::GetTempPath()
    $promptFile = Join-Path $tmpDir "agy-prompt-$stamp.txt"
    $logFile    = Join-Path $WorkingDirectory "agy-window-$stamp.log"
    $scriptFile = Join-Path $tmpDir "agy-win-$stamp.ps1"

    Set-Content -Path $promptFile -Value $Prompt -Encoding utf8

    $preview = ($Prompt -replace "`r?`n", ' ') -replace '"', "'"
    if ($preview.Length -gt 80) { $preview = $preview.Substring(0, 80) + '...' }
    $title = if ($preview.Length -gt 40) { $preview.Substring(0, 40) + '...' } else { $preview }

    $agyArgs = @()
    $agyArgs += "--output-format"; $agyArgs += "json"
    $agyArgs += "--print-timeout"; $agyArgs += $Timeout
    if ($Model)                          { $agyArgs += "--model";  $agyArgs += $Model }
    if ($Effort -and $Effort -ne 'auto') { $agyArgs += "--effort"; $agyArgs += $Effort }
    if ($Agent)                          { $agyArgs += "--agent";  $agyArgs += $Agent }
    if ($Mode)                           { $agyArgs += "--mode";   $agyArgs += $Mode }
    if ($ConversationId)                 { $agyArgs += "--conversation"; $agyArgs += $ConversationId }
    elseif ($ContinueLast)               { $agyArgs += "--continue" }
    if ($JsonSchema)                     { $agyArgs += "--json-schema"; $agyArgs += $JsonSchema }
    if ($SkipPermissions)                { $agyArgs += "--dangerously-skip-permissions" }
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
    $obj = [ordered]@{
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
        WindowLog       = $logFile
    }
    if ($IncludeRaw) {
        $obj.RawStdout = [string]$output
        $obj.RawJson   = $json
    }
    return [pscustomobject]$obj
}

# ---------------------------------------------------------------------------
# TUI mode: launch the interactive agy CLI terminal UI (fire-and-forget).
# ---------------------------------------------------------------------------
function Invoke-AgyTui {
    param(
        [string]$Prompt,
        [string]$Model,
        [string]$Effort,
        [string]$Agent,
        [string]$Mode,
        [string]$ConversationId,
        [switch]$ContinueLast,
        [string]$WorkingDirectory = (Get-Location).Path,
        [switch]$SkipPermissions
    )

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $tmpDir = [System.IO.Path]::GetTempPath()
    $promptFile = Join-Path $tmpDir "agy-tui-prompt-$stamp.txt"
    $scriptFile = Join-Path $tmpDir "agy-tui-$stamp.ps1"

    Set-Content -Path $promptFile -Value $Prompt -Encoding utf8

    $preview = ($Prompt -replace "`r?`n", ' ') -replace '"', "'"
    if ($preview.Length -gt 60) { $preview = $preview.Substring(0, 60) + '...' }
    $title = if ($preview.Length -gt 40) { $preview.Substring(0, 40) + '...' } else { $preview }

    $extra = @()
    if ($Model)                          { $extra += "--model";  $extra += "'$Model'" }
    if ($Effort -and $Effort -ne 'auto') { $extra += "--effort"; $extra += "'$Effort'" }
    if ($Agent)                          { $extra += "--agent";  $extra += "'$Agent'" }
    if ($Mode)                           { $extra += "--mode";   $extra += "'$Mode'" }
    if ($ConversationId)                 { $extra += "--conversation"; $extra += "'$ConversationId'" }
    elseif ($ContinueLast)               { $extra += "--continue" }
    if ($SkipPermissions)                { $extra += "--dangerously-skip-permissions" }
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
        Mode    = 'TUI'
        Title   = "agy TUI: $title"
        Started = $true
    }
}

# ---------------------------------------------------------------------------
# Parse the JSON result envelope out of agy stdout (tolerates stray lines).
# ---------------------------------------------------------------------------
function Parse-AgyStdout {
    param([string]$Stdout)
    $lines = @($Stdout -split "`r?`n" | Where-Object { $_.Trim() })
    for ($i = $lines.Count - 1; $i -ge 0; $i--) {
        $l = $lines[$i].Trim()
        if ($l.StartsWith("{") -and $l -match '"status"') {
            try { return ($l | ConvertFrom-Json -Depth 20) } catch { }
        }
    }
    foreach ($l in $lines) {
        $t = $l.Trim()
        if ($t.StartsWith("{") -and $t.EndsWith("}")) {
            try { return ($t | ConvertFrom-Json -Depth 20) } catch { }
        }
    }
    return $null
}

# ---------------------------------------------------------------------------
# Batch mode: send NDJSON turns over stdin using stream-json protocol.
# ---------------------------------------------------------------------------
function Send-AgyBatch {
    param(
        [string[]]$Prompts,
        [string]$Model,
        [string]$Effort,
        [string]$Agent,
        [string]$Mode,
        [string]$Timeout = "0s",
        [string]$JsonSchema,
        [string]$WorkingDirectory = (Get-Location).Path,
        [switch]$SkipPermissions = $true,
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
    if ($Model)                          { $psi.ArgumentList.Add("--model"); $psi.ArgumentList.Add($Model) }
    if ($Effort -and $Effort -ne 'auto') { $psi.ArgumentList.Add("--effort"); $psi.ArgumentList.Add($Effort) }
    if ($Agent)                          { $psi.ArgumentList.Add("--agent"); $psi.ArgumentList.Add($Agent) }
    if ($Mode)                           { $psi.ArgumentList.Add("--mode");  $psi.ArgumentList.Add($Mode) }
    if ($JsonSchema)                     { $psi.ArgumentList.Add("--json-schema"); $psi.ArgumentList.Add($JsonSchema) }
    if ($SkipPermissions)                { $psi.ArgumentList.Add("--dangerously-skip-permissions") }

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
# Discovery helpers
# ---------------------------------------------------------------------------
function Add-AgyMcp {
    param([Parameter(Mandatory = $true)][string]$Name, [Parameter(Mandatory = $true)][string]$Endpoint)
    & agy mcp add $Name $Endpoint 2>&1
}

function Get-AgyModels {
    & agy models 2>&1
}

# ---------------------------------------------------------------------------
# Decline detection: flags empty or declined responses so the caller can
# narrow scope or handle the step directly.
# ---------------------------------------------------------------------------
function Test-AgyRefusal {
    param([object]$Result)
    $text = [string]$Result.Response
    if (-not $text) {
        return ($Result.Status -eq 'SUCCESS')
    }
    $strong = @(
        'blocked by .*filters', 'try rephrasing your prompt', 'use-policy',
        'cannot fulfill this request', 'cannot assist with this request',
        'not able to help with that', "i can't help with that",
        'i cannot help with that', 'i am unable to help with that'
    )
    foreach ($p in $strong) {
        if ($text -match $p) { return $true }
    }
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
# Append one NDJSON line per run to the audit log.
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
    $short = if ($Prompt.Length -gt 200) { $Prompt.Substring(0, 200) + '...' } else { $Prompt }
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
    Invoke-AgyTui -Prompt $Prompt -Model $Model -Effort $Effort -Agent $Agent -Mode $Mode `
        -ConversationId $ConversationId -ContinueLast:$ContinueLast `
        -WorkingDirectory $WorkingDirectory -SkipPermissions:$SkipPermissions
    return
}

$result = if ($ShowWindow) {
    Invoke-AgyWindow -Prompt $Prompt -Model $Model -Effort $Effort -Agent $Agent -Mode $Mode `
        -ConversationId $ConversationId -ContinueLast:$ContinueLast `
        -Timeout $Timeout -JsonSchema $JsonSchema -WorkingDirectory $WorkingDirectory `
        -SkipPermissions:$SkipPermissions -IncludeRaw:$IncludeRaw
} else {
    Invoke-Agy -Prompt $Prompt -Model $Model -Effort $Effort -Agent $Agent -Mode $Mode `
        -ConversationId $ConversationId -ContinueLast:$ContinueLast -AddDir $AddDir `
        -Timeout $Timeout -JsonSchema $JsonSchema -WorkingDirectory $WorkingDirectory `
        -SkipPermissions:$SkipPermissions -IncludeRaw:$IncludeRaw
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
        Write-Warning "AGY_DECLINED: handle step directly or narrow scope"
    }
    if ($result.Status -eq "ERROR" -or $result.ExitCode -ne 0) {
        Write-Warning ("agy exit={0} status={1} reason={2}" -f $result.ExitCode, $result.Status, $result.FinishedReason)
        if ($result.Stderr) { Write-Warning $result.Stderr }
    }
    $result
}
