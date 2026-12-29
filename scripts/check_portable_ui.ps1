#Requires -Version 7.0
param(
    [Parameter(Mandatory)]
    [string] $Executable,
    [string] $Cli,
    [switch] $VerifyCleanup
)

$ErrorActionPreference = 'Stop'

function Invoke-CleanupPost([string] $Uri, [hashtable] $Body, [int] $ExpectedStatus = 200) {
    $response = Invoke-RestMethod -Uri $Uri -Method Post -TimeoutSec 10 `
        -Headers $sessionHeaders -ContentType 'application/json' `
        -Body (ConvertTo-Json -InputObject $Body -Compress) -SkipHttpErrorCheck -StatusCodeVariable status
    if ($status -ne $ExpectedStatus) {
        throw "$Uri returned $status (expected $ExpectedStatus)."
    }
    return $response
}

function Test-EmbeddedEncoding([string] $Uri) {
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AutomaticDecompression = [Net.DecompressionMethods]::None
    $client = [Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(5)
    try {
        $client.DefaultRequestHeaders.AcceptEncoding.ParseAdd('gzip')
        $compressed = $client.GetAsync($Uri).GetAwaiter().GetResult()
        $null = $compressed.EnsureSuccessStatusCode()
        if ($compressed.Content.Headers.ContentEncoding -notcontains 'gzip' -or
            $compressed.Headers.Vary -notcontains 'Accept-Encoding') {
            throw 'The embedded JavaScript response did not advertise gzip and Vary.'
        }
        $gzipBytes = $compressed.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()

        $client.DefaultRequestHeaders.AcceptEncoding.Clear()
        $client.DefaultRequestHeaders.AcceptEncoding.ParseAdd('gzip;q=0, identity')
        $identity = $client.GetAsync($Uri).GetAwaiter().GetResult()
        $null = $identity.EnsureSuccessStatusCode()
        if ($identity.Content.Headers.ContentEncoding.Count -ne 0 -or
            $identity.Headers.Vary -notcontains 'Accept-Encoding') {
            throw 'The embedded JavaScript response did not respect gzip;q=0.'
        }
        $plainBytes = $identity.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
        $inputStream = [IO.MemoryStream]::new($gzipBytes)
        $decoder = [IO.Compression.GZipStream]::new($inputStream, [IO.Compression.CompressionMode]::Decompress)
        $decoded = [IO.MemoryStream]::new()
        try {
            $decoder.CopyTo($decoded)
            if ($gzipBytes.Length -ge $plainBytes.Length -or
                [Convert]::ToBase64String($decoded.ToArray()) -cne [Convert]::ToBase64String($plainBytes)) {
                throw 'The compressed JavaScript must be smaller and decode to the same asset.'
            }
        } finally {
            $decoded.Dispose()
            $decoder.Dispose()
        }
    } finally {
        if ($compressed) { $compressed.Dispose() }
        if ($identity) { $identity.Dispose() }
        $client.Dispose()
    }
    Write-Output 'Portable JavaScript served equivalent gzip and identity responses.'
}

function Wait-ScanResult([string] $BaseUrl, [long] $Id, [int] $TimeoutSec = 10) {
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSec)
    do {
        $status = Invoke-RestMethod -Uri "$BaseUrl/api/scans/status?id=$Id" -Headers $sessionHeaders -TimeoutSec 5
        if ($status.state -eq 'completed') { return $status.result }
        if ($status.state -notin @('running', 'cancelling')) {
            throw "Scan job ended as $($status.state)."
        }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'Scan job did not finish.'
}

function Test-InventoryClients(
    [string] $BaseUrl, [string] $Cli, [Diagnostics.ProcessStartInfo] $Desktop,
    [hashtable] $Fixture, [string] $Kind, [string] $CliArguments, [scriptblock] $AssertReport
) {
    $request = @{ kind = $Kind }
    if ($Fixture.hints) { $request.package_hints = $Fixture.hints }
    $started = Invoke-CleanupPost "$BaseUrl/api/scans/start" $request
    $desktopResult = Wait-ScanResult $BaseUrl $started.id 120
    if ($Fixture.hints -and $desktopResult.hints_matched -ne 1) {
        throw 'Only the single existing, valid package name should match the CSV hints.'
    }
    & $AssertReport $desktopResult $Fixture
    if (!$Cli) { return }

    $child = [Diagnostics.ProcessStartInfo]::new($Cli)
    $child.WorkingDirectory = $Desktop.WorkingDirectory
    $child.UseShellExecute = $false
    $child.CreateNoWindow = $true
    $child.RedirectStandardInput = $true
    $child.RedirectStandardOutput = $true
    $child.StandardOutputEncoding = [Text.Encoding]::UTF8
    $child.Environment.Clear()
    foreach ($entry in $Desktop.Environment.GetEnumerator()) { $child.Environment[$entry.Key] = $entry.Value }
    foreach ($command in @($CliArguments, 'mcp')) {
        $child.Arguments = $command
        $client = [Diagnostics.Process]::Start($child)
        try {
            $output = $client.StandardOutput.ReadToEndAsync()
            if ($command -eq 'mcp') {
                $request = @{
                    jsonrpc = '2.0'; id = 1; method = 'tools/call'
                    params = @{ name = "dismnext_$Kind"; arguments = @{} }
                }
                $client.StandardInput.WriteLine((ConvertTo-Json -InputObject $request -Compress -Depth 4))
            }
            $client.StandardInput.Close()
            if (!$client.WaitForExit(120000) -or $client.ExitCode -ne 0) { throw "$Kind scan failed for $command." }
            $report = $output.GetAwaiter().GetResult() | ConvertFrom-Json
            if ($command -eq 'mcp') {
                if ($report.error -or $report.result.isError) { throw "MCP rejected the $Kind scan." }
                $report = $report.result.content[0].text | ConvertFrom-Json
            }
            & $AssertReport $report $Fixture
        } finally {
            if (!$client.HasExited) { Stop-Process -InputObject $client }
            $client.Dispose()
        }
    }
    Write-Output "Verified read-only $Kind inventory and hard-link accounting in desktop, CLI and MCP."
}

function Test-BackgroundRecycleReview([string] $BaseUrl, [string] $Directory) {
    $scanApi = "$BaseUrl/api/scans/start"
    $started = Invoke-CleanupPost $scanApi @{
        kind = 'recycle_review'
        path = $Directory
        is_dir = $true
        scan_started_at = [DateTime]::UtcNow.ToFileTimeUtc().ToString()
    }
    $review = Wait-ScanResult $BaseUrl $started.id
    if ($review.status -ne 'ready' -or !$review.stamp -or $review.file_count -ne 4) {
        throw 'Background recycle review did not inspect the four fixture files.'
    }
    $started = Invoke-CleanupPost $scanApi @{
        kind = 'recycle_path'
        path = $Directory
        stamp = 'invalid fixture stamp'
    }
    $recycle = Wait-ScanResult $BaseUrl $started.id
    if ($recycle.item.status -ne 'skipped' -or $recycle.item.reason -ne 'changed' -or
        [IO.Directory]::GetFiles($Directory).Count -ne 4) {
        throw 'Background recycle did not preserve the fixture after revision verification failed.'
    }
    Write-Output 'Packaged desktop reviewed a directory in the background and skipped a mismatched revision.'
}

function Test-DiskHistory([string] $BaseUrl, [string] $Directory, [string] $HistoryDir, [hashtable] $DiskFiles) {
    $api = "$BaseUrl/api/diskmap/history"
    $scanApi = "$BaseUrl/api/scans/start"
    $request = @{ kind = 'disk_analysis'; path = $Directory; max_depth = 1 }
    [IO.File]::WriteAllText($DiskFiles.sample, 'one')
    $started = Invoke-CleanupPost $scanApi $request
    $ordinary = Wait-ScanResult $BaseUrl $started.id
    $history = Invoke-RestMethod -Uri $api -Headers $sessionHeaders -TimeoutSec 5
    if ($ordinary.total_bytes -ne 3 -or $ordinary.history_item -or $null -eq $history.items -or $history.items.Count -ne 0) {
        throw 'An ordinary disk scan must not save a history record.'
    }

    $request.save_history = $true
    $before, $after = foreach ($content in @('one', 'one-more')) {
        [IO.File]::WriteAllText($DiskFiles.sample, $content)
        $started = Invoke-CleanupPost $scanApi $request
        $report = Wait-ScanResult $BaseUrl $started.id
        $item = $report.history_item
        if (!$item.id -or $item.id -cnotmatch '\A[0-9a-f]{32}\z') {
            throw 'The saved scan did not identify the isolated disk history fixture.'
        }
        # Keep exact fixture paths for the outer cleanup even if a later assertion fails.
        $DiskFiles[$item.id] = Join-Path $HistoryDir "$($item.id).dnh"
        if (![IO.File]::Exists($DiskFiles[$item.id]) -or !$item.root_id -or
            $item.root_path -ne $report.root_path -or [IO.Path]::GetFileName($item.root_path) -ne [IO.Path]::GetFileName($Directory) -or
            $item.total_bytes -ne $content.Length -or $item.total_files -ne 1 -or $item.total_dirs -ne 1) {
            throw 'The recorded scan did not persist the expected fixture totals in portable data.'
        }
        $item
    }
    $history = Invoke-RestMethod -Uri $api -Headers $sessionHeaders -TimeoutSec 5
    if ($before.root_id -cne $after.root_id -or $before.id -ceq $after.id -or
        $history.items.Count -ne 2 -or $history.items[0].id -cne $after.id -or $history.items[1].id -cne $before.id) {
        throw 'Disk history must list the two scans of the same root newest first.'
    }

    $diff = Invoke-CleanupPost "$api/compare" @{ before_id = $before.id; after_id = $after.id }
    if ($diff.directory_changes -ne 1 -or $diff.directories.Count -ne 1 -or
        $diff.directories[0].path -cne 'cache' -or $diff.directories[0].before_bytes -ne 3 -or
        $diff.directories[0].after_bytes -ne 8 -or $diff.large_file_changes -ne 0) {
        throw 'Disk comparison did not report the expected directory growth.'
    }
    $trend = Invoke-CleanupPost "$api/trend" @{ root_id = $before.root_id; path = 'cache' }
    if ($trend.points.Count -ne 2 -or $trend.points[0].id -cne $before.id -or $trend.points[0].bytes -ne 3 -or
        $trend.points[1].id -cne $after.id -or $trend.points[1].bytes -ne 8) {
        throw 'The directory trend must include both scans in chronological order.'
    }
    $null = Invoke-CleanupPost "$api/compare" @{ before_id = $after.id; after_id = $before.id } 400
    foreach ($id in @($before.id, $after.id)) {
        $deleted = Invoke-CleanupPost "$api/delete" @{ id = $id }
        if (!$deleted.ok -or [IO.File]::Exists($DiskFiles[$id]) -or
            [IO.File]::ReadAllText($DiskFiles.sample) -cne 'one-more') {
            throw 'Deleting disk history must remove only the saved record and preserve the sample.'
        }
    }
    $history = Invoke-RestMethod -Uri $api -Headers $sessionHeaders -TimeoutSec 5
    if ($null -eq $history.items -or $history.items.Count -ne 0) { throw 'Deleted disk scans still appear in history.' }
    Write-Output 'Packaged desktop verified opt-in disk history, comparison, trend, ordering and deletion.'
}

. (Join-Path $PSScriptRoot 'fixtures/developer_cache.ps1')
. (Join-Path $PSScriptRoot 'fixtures/app_cache.ps1')
. (Join-Path $PSScriptRoot 'fixtures/application_cleanup.ps1')
. (Join-Path $PSScriptRoot 'fixtures/developer_components.ps1')
. (Join-Path $PSScriptRoot 'fixtures/windows_apps.ps1')
. (Join-Path $PSScriptRoot 'fixtures/app_space.ps1')
. (Join-Path $PSScriptRoot 'fixtures/updater.ps1')
. (Join-Path $PSScriptRoot 'fixtures/session_safety.ps1')

function Test-DeveloperCache([string] $BaseUrl, [hashtable] $Fixture) {
    $api = "$BaseUrl/api/cleanup"
    $targets = $Fixture.targets
    $started = Invoke-CleanupPost "$BaseUrl/api/scans/start" @{ kind = 'cleanup_rules'; scope = 'developer' }
    $scan = Wait-ScanResult $BaseUrl $started.id
    if ($scan.items.Count -ne $targets.Count) {
        throw "Developer scan returned unexpected rules: $($scan.items.id -join ', ')."
    }
    $expectedBytes = 0
    foreach ($id in $targets.Keys) {
        $rule = $scan.items | Where-Object id -CEQ $id
        $expectedBytes += $id.Length
        if (!$rule -or $rule.level -ne 1 -or $rule.cleanable_count -ne 1 -or $rule.cleanable_bytes -ne $id.Length -or
            $rule.preview_files.Count -ne 1 -or $rule.preview_files[0].path -ne $targets[$id]) {
            throw "Developer rule $id must select only its old cache file and remain manual."
        }
    }
    $all = Invoke-RestMethod -Uri "$api/rules" -Headers $sessionHeaders -TimeoutSec 10
    if ($scan.summary.cleanable_bytes -ne $expectedBytes -or $null -ne $all.summary -or
        $all.items.rule.id -cnotcontains 'custom-release-smoke') {
        throw 'Developer scan must report its own totals and leave the general cleanup list intact.'
    }

    $ids = @($targets.Keys)
    $mixed = @{ rule_ids = @('clean-085', 'custom-release-smoke'); scope = 'developer' }
    $null = Invoke-CleanupPost "$api/review" $mixed 400
    $null = Invoke-CleanupPost "$api/execute" ($mixed + @{ dry_run = $true }) 400
    $simulation = Invoke-CleanupPost "$api/execute" @{ rule_ids = $ids; dry_run = $true; scope = 'developer' }
    $review = Invoke-CleanupPost "$api/review" @{ rule_ids = $ids; scope = 'developer' }
    if (!$review.plan_id) { throw 'Developer review did not create a plan.' }
    $discarded = Invoke-CleanupPost "$api/discard-review" @{ plan_id = $review.plan_id }
    if (!$discarded.ok) { throw 'Developer review could not be discarded.' }
    foreach ($report in @($simulation.report, $review.report)) {
        if (!$report.dry_run -or $report.total_deleted_files -ne $targets.Count -or
            $report.total_deleted_bytes -ne $expectedBytes -or $report.outcomes.Count -ne $targets.Count) {
            throw 'Developer dry run and review must both match the isolated scan.'
        }
        foreach ($id in $ids) {
            $outcome = $report.outcomes | Where-Object id -CEQ $id
            if ($outcome.deleted_files -ne 1 -or $outcome.failed_files -ne 0) {
                throw "Developer rule $id did not review exactly one cache file."
            }
        }
    }
    foreach ($path in $Fixture.contents.Keys) {
        if ([IO.File]::ReadAllText($path) -cne $Fixture.contents[$path]) {
            throw "Developer scan, dry run or review changed the fixture at $path."
        }
    }
    # The two previews above resolved to these exact isolated files. Change
    # one after review to verify the same protection on the new cache action.
    $selection = @{ rule_ids = @('clean-071', 'clean-095'); scope = 'developer' }
    $plan = Invoke-CleanupPost "$api/review" $selection
    if (!$plan.plan_id -or $plan.report.total_deleted_files -ne 2) { throw 'Unexpected developer review.' }
    [IO.File]::SetLastWriteTimeUtc($targets['clean-071'], [DateTime]::UtcNow)
    $result = Invoke-CleanupPost "$api/confirm" @{ plan_id = $plan.plan_id }
    $changed = $result.report.outcomes | Where-Object id -CEQ 'clean-071'
    if ($result.report.total_deleted_files -ne 1 -or $changed.review.skipped_changed -ne 1 -or
        [IO.File]::Exists($targets['clean-095'])) { throw 'Developer confirmation did not honor the reviewed selection.' }
    foreach ($path in $Fixture.contents.Keys) {
        if ($path -ne $targets['clean-095'] -and [IO.File]::ReadAllText($path) -cne $Fixture.contents[$path]) {
            throw 'The developer confirmation changed an unrelated fixture.'
        }
    }
    Write-Output 'Packaged desktop verified developer scope, age filtering, dry run, review and changed-target protection.'
    # Recreate the deleted fixture only. The same content crossing the age limit
    # must not appear as new data. A later write must be measured independently.
    $target = $targets['clean-095']
    if ([IO.File]::Exists($target)) { throw 'Expected the reviewed test file to be absent.' }
    [IO.File]::WriteAllText($target, 'synthetic')
    foreach ($age in @(6, 8)) {
        [IO.File]::SetLastWriteTimeUtc($target, [DateTime]::UtcNow.AddDays(-$age))
        $job = Invoke-CleanupPost "$BaseUrl/api/scans/start" @{ kind = 'cleanup_rules'; scope = 'developer' }
        $scan = Wait-ScanResult $BaseUrl $job.id
        $item = $scan.items | Where-Object id -CEQ 'clean-095'
        $expected = if ($age -eq 6) { 0 } else { 9 }
        if ($item.matched_bytes -ne 9 -or $item.cleanable_bytes -ne $expected) {
            throw 'Cache measurements must separate the age filter from the matched file size.'
        }
    }
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        [IO.File]::AppendAllText($target, 'New')
        $job = Invoke-CleanupPost "$BaseUrl/api/scans/start" @{ kind = 'cleanup_rules'; scope = 'developer' }
        $null = Wait-ScanResult $BaseUrl $job.id
        $history = Invoke-RestMethod -Uri "$api/history" -Headers $sessionHeaders -TimeoutSec 10
        $pair = $history.growth | Where-Object id -CEQ 'clean-095'
        if ($pair.baseline_bytes -ne 9 -or $pair.latest_bytes -ne 12 -or $pair.latest_cleanable_bytes -ne 0) {
            throw 'Only the three bytes added after the baseline should count as regrowth.'
        }
    }
    Write-Output 'Matched file sizes and cleanup eligibility were measured independently.'
}

function Test-CleanupReview([string] $BaseUrl, [string] $Scratch, [hashtable] $Files, [string] $LocalData) {
    $api = "$BaseUrl/api/cleanup"
    # Elevated instances reject a redirected LocalAppData. Only inspect the
    # isolated profile established for the standard-user portable process.
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    $testHistory = !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if ($testHistory) {
        $initial = Invoke-RestMethod -Uri "$api/history" -Headers $sessionHeaders -TimeoutSec 10
        if (!$initial.enabled -or !$initial.samples.Count -or
            !($initial.records.rules.id -contains 'clean-095')) {
            throw 'The completed developer scan and cleanup should appear in isolated history.'
        }
    }
    $rules = (Invoke-RestMethod -Uri "$api/rules" -Headers $sessionHeaders -TimeoutSec 10).items.rule
    $manualIds = @('clean-003', 'clean-005', 'clean-006', 'clean-007', 'clean-014', 'clean-043', 'clean-051', 'clean-094')
    foreach ($id in $manualIds) {
        $rule = $rules | Where-Object id -CEQ $id
        if (!$rule) {
            # A rule can be absent from the list when its app or directory is missing.
            $rule = Invoke-RestMethod -Uri "$api/preview?id=$id" -Headers $sessionHeaders -TimeoutSec 10
        }
        if ($rule.id -cne $id -or $null -eq $rule.level -or $rule.level -gt 1) {
            throw "Built-in rule $id must remain outside automatic cleanup presets."
        }
    }

    $ruleId = 'custom-release-smoke'
    $selection = @{ rule_ids = @($ruleId) }
    $preview = Invoke-RestMethod -Uri "$api/preview?id=$ruleId" -Headers $sessionHeaders -TimeoutSec 10
    $initialPaths = @($Files.ready, $Files.replace, $Files.lock, $Files.move)
    $previewPaths = @($preview.preview_files | ForEach-Object { [IO.Path]::GetFullPath($_.path, $Scratch) })
    if ($preview.id -cne $ruleId -or $preview.source -cne 'custom' -or
        $preview.cleanable_count -ne $initialPaths.Count -or
        $null -ne (Compare-Object $initialPaths $previewPaths)) {
        throw 'Cleanup test rule must select exactly the four isolated fixture files.'
    }

    $null = Invoke-CleanupPost "$api/execute" @{ rule_ids = @($ruleId); dry_run = $false } 400
    $cancelled = Invoke-CleanupPost "$api/review" $selection
    if (!$cancelled.plan_id) { throw 'The desktop did not create a cleanup plan to cancel.' }
    $cancelledPlan = @{ plan_id = $cancelled.plan_id }
    $discarded = Invoke-CleanupPost "$api/discard-review" $cancelledPlan
    if (!$discarded.ok) { throw 'The desktop did not acknowledge cleanup cancellation.' }
    $null = Invoke-CleanupPost "$api/confirm" $cancelledPlan 409
    foreach ($path in $initialPaths) {
        if ([IO.File]::ReadAllText($path) -cne 'original') {
            throw 'An unconfirmed cleanup modified a fixture file.'
        }
    }

    $prepared = Invoke-CleanupPost "$api/review" $selection
    if (!$prepared.plan_id -or !$prepared.report.dry_run -or
        $prepared.report.total_deleted_files -ne $initialPaths.Count) {
        throw 'The cleanup plan did not review exactly the original four files.'
    }
    $plan = @{ plan_id = $prepared.plan_id }
    [IO.File]::Move($Files.replace, $Files.originalReplacement)
    [IO.File]::Move($Files.move, $Files.originalMoved)
    [IO.File]::WriteAllText($Files.replace, 'replaced')
    [IO.File]::WriteAllText($Files.add, 'new')
    $lock = [IO.File]::Open($Files.lock, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
    try {
        $result = Invoke-CleanupPost "$api/confirm" $plan
        $report = $result.report
        if (!$result.before_disk.root -or $result.before_disk.root -ne $result.system.system_disk.root -or
            $null -eq $result.before_disk.free_bytes -or $null -eq $result.system.system_disk.free_bytes) {
            throw 'The cleanup result must measure the system drive before and after execution.'
        }
    } finally {
        $lock.Dispose()
    }
    $outcome = $report.outcomes | Where-Object id -CEQ $ruleId
    if ($report.dry_run -ne $false -or @($report.outcomes).Count -ne 1 -or
        $report.total_deleted_files -ne 1 -or $report.total_skipped_files -ne 3 -or
        $outcome.actions.permanent_delete.count -ne 1 -or $outcome.failed_files -ne 0 -or
        $outcome.skipped_locked_files -ne 1 -or $outcome.review.skipped_changed -ne 1 -or
        $outcome.review.skipped_missing -ne 1) {
        throw "Unexpected cleanup result: $(ConvertTo-Json -InputObject $report -Depth 8 -Compress)"
    }
    if ([IO.File]::Exists($Files.ready) -or [IO.File]::Exists($Files.move) -or
        [IO.File]::ReadAllText($Files.replace) -cne 'replaced' -or
        [IO.File]::ReadAllText($Files.add) -cne 'new' -or
        [IO.File]::ReadAllText($Files.lock) -cne 'original' -or
        [IO.File]::ReadAllText($Files.originalReplacement) -cne 'original' -or
        [IO.File]::ReadAllText($Files.originalMoved) -cne 'original') {
        throw 'Cleanup did not preserve the expected file contents.'
    }

    [IO.File]::WriteAllText($Files.ready, 'created after cleanup')
    $null = Invoke-CleanupPost "$api/confirm" $plan 409
    if ([IO.File]::ReadAllText($Files.ready) -cne 'created after cleanup') {
        throw 'Confirming a consumed cleanup plan changed a file.'
    }
    if ($testHistory) {
        $history = Invoke-RestMethod -Uri "$api/history" -Headers $sessionHeaders -TimeoutSec 10
        $entry = $history.records[0]
        if (!$report.history_saved -or $history.records.Count -ne ($initial.records.Count + 1) -or
            $entry.rules.Count -ne 1 -or $null -ne $entry.rules[0].id -or
            $entry.estimated_bytes -ne $prepared.report.total_deleted_bytes -or
            $entry.deleted_bytes -ne $report.total_deleted_bytes -or $entry.skipped_files -ne 3 -or
            $entry.disk.before_bytes -ne $result.before_disk.free_bytes -or
            $entry.disk.after_bytes -ne $result.system.system_disk.free_bytes) {
            throw 'History must record only the consumed plan with the exact measured change.'
        }
        $file = Join-Path $LocalData 'DismNext/cleanup-history/history.json'
        if ([IO.File]::ReadAllText($file) -match 'release-smoke|compatibility test|\.txt|[a-z]:\\\\[^"]') {
            throw 'History persisted a private identifier, label or file path.'
        }
        Write-Output 'Packaged desktop verified history measurements, privacy and exactly one confirmed record.'
    }
    Write-Output 'Packaged desktop verified cleanup scope, cancellation, single use, and manual-only rule levels.'
}

$source = (Resolve-Path -LiteralPath $Executable).ProviderPath
$scratch = Join-Path ([IO.Path]::GetTempPath()) "dismnext-portable-$([Guid]::NewGuid())"
$portable = Join-Path $scratch 'dism-app.exe'
$inputDir = Join-Path $scratch 'release-smoke-files'
$dataDir = Join-Path $scratch 'data'
$diskRoot = Join-Path $scratch 'disk-history-input'
$diskSampleDir = Join-Path $diskRoot 'cache'
$diskFiles = @{ sample = Join-Path $diskSampleDir 'sample.bin' }
$historyDir = Join-Path $dataDir 'disk-history'
$snapshotDir = Join-Path $dataDir 'snapshots'
$snapshotFile = Join-Path $snapshotDir 'release-smoke-snapshot.json'
$profileDir = Join-Path $scratch 'profile'
$customRules = Join-Path $dataDir 'custom_rules.json'
$catalogDir = Join-Path $scratch 'catalog'
$implicitCatalog = Join-Path $catalogDir 'rules.json'
$files = @{
    ready = Join-Path $inputDir 'ready.txt'
    replace = Join-Path $inputDir 'replace.txt'
    lock = Join-Path $inputDir 'lock.txt'
    move = Join-Path $inputDir 'move.txt'
    add = Join-Path $inputDir 'added.txt'
    originalReplacement = Join-Path $scratch 'original-replacement.txt'
    originalMoved = Join-Path $scratch 'original-moved.txt'
}
$process = $null
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start()
try {
    $port = $listener.LocalEndpoint.Port
} finally {
    $listener.Stop()
}

try {
    [IO.Directory]::CreateDirectory($scratch) | Out-Null
    [IO.Directory]::CreateDirectory($catalogDir) | Out-Null
    [IO.File]::WriteAllText($implicitCatalog, 'An implicit catalog must never be read.')
    if ($VerifyCleanup) {
        [IO.Directory]::CreateDirectory($inputDir) | Out-Null
        [IO.Directory]::CreateDirectory($diskSampleDir) | Out-Null
        [IO.Directory]::CreateDirectory($dataDir) | Out-Null
        [IO.Directory]::CreateDirectory($snapshotDir) | Out-Null
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'fixtures/v2.0.0/release-smoke-snapshot.json') -Destination $snapshotFile
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'fixtures/v2.0.0/custom_rules.json') -Destination $customRules
        foreach ($file in @($files.ready, $files.replace, $files.lock, $files.move)) {
            [IO.File]::WriteAllText($file, 'original')
        }
    }
    Copy-Item -LiteralPath $source -Destination $portable
    $start = [Diagnostics.ProcessStartInfo]::new($portable)
    $start.WorkingDirectory = $scratch
    $start.Environment['LOCALAPPDATA'] = $profileDir
    if ($VerifyCleanup) {
        $developerFixture = New-DeveloperCacheFixture $start $profileDir
        $appFixture = New-AppCacheFixture $start $profileDir
        $updaterFixture = New-UpdaterFixture $start $profileDir
        $sessionFixture = New-SessionSafetyFixture $start $profileDir
        $applicationFixture = New-ApplicationCleanupFixture $start $profileDir $appFixture
        $componentsFixture = New-DeveloperComponentsFixture $start $profileDir
        $windowsAppsFixture = New-WindowsAppsFixture $start $profileDir
        $start.Environment['ProgramFiles'] = $start.Environment['ProgramW6432']
        $start.Environment['ProgramFiles(x86)'] = $start.Environment['ProgramW6432']
    }
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    if ($VerifyCleanup -and $Cli) { Test-DeveloperClients $Cli $start $developerFixture }
    if ($VerifyCleanup -and $Cli) { Test-ApplicationCleanupClients $Cli $start $applicationFixture }
    foreach ($argument in @('--no-window', '--port', $port)) { $start.ArgumentList.Add([string]$argument) }
    $process = [Diagnostics.Process]::Start($start)
    $startupLine = $process.StandardOutput.ReadLineAsync()
    $baseUrl = "http://127.0.0.1:$port"
    $index = $null
    $sessionHeaders = $null
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    while ([DateTime]::UtcNow -lt $deadline) {
        if ($process.HasExited) { throw "Portable desktop host exited with code $($process.ExitCode)." }
        if (!$sessionHeaders -and $startupLine.IsCompleted) {
            $line = $startupLine.GetAwaiter().GetResult()
            if ($null -eq $line) { throw 'The portable host closed stdout before announcing a session.' }
            if ($line -match 'DismNext session URL: http://127\.0\.0\.1:\d+/#token=([0-9a-f]{64})') {
                $sessionHeaders = @{ 'X-DismNext-Token' = $Matches[1] }
            } else {
                $startupLine = $process.StandardOutput.ReadLineAsync()
            }
        }
        if (!$sessionHeaders) {
            Start-Sleep -Milliseconds 100
            continue
        }
        try {
            $index = Invoke-WebRequest -Uri "$baseUrl/" -TimeoutSec 2
            break
        } catch {
            Start-Sleep -Milliseconds 250
        }
    }

    if (!$index -or $index.Content -notmatch '<title>[^<]*DismNext' -or
        $index.Content -notmatch '<script\b[^>]*\bsrc="(?<entry>/assets/[^"<>]+\.js)"') {
        throw 'The portable EXE did not serve its embedded DismNext HTML and JavaScript entry.'
    }
    $entryUrl = "$baseUrl$($Matches.entry)"
    $entry = Invoke-WebRequest -Uri $entryUrl -TimeoutSec 5
    if ($entry.Headers['Content-Type'] -notmatch 'javascript' -or $entry.RawContentLength -le 0) {
        throw 'The portable EXE did not serve the embedded JavaScript asset.'
    }
    Test-EmbeddedEncoding $entryUrl
    $stylesheets = [regex]::Matches($index.Content, '<link\b[^>]*\bhref="(?<css>/assets/[^"<>]+\.css)"')
    if (!$stylesheets.Count) { throw 'The portable EXE did not link the desktop stylesheet.' }
    foreach ($link in $stylesheets) {
        $style = Invoke-WebRequest -Uri "$baseUrl$($link.Groups['css'].Value)" -TimeoutSec 5
        if ($style.Headers['Content-Type'] -notmatch 'text/css' -or $style.RawContentLength -le 0) {
            throw 'The portable EXE did not serve its embedded desktop stylesheet as CSS.'
        }
    }
    Write-Output 'Portable desktop stylesheets loaded successfully.'
    foreach ($headers in @(
        @{},
        @{ 'X-DismNext-Token' = ('0' * 64) },
        @{ 'X-DismNext-Token' = $sessionHeaders['X-DismNext-Token']; Origin = 'http://127.0.0.1:5173' }
    )) {
        $denied = Invoke-WebRequest -Uri "$baseUrl/api/sysinfo" -Headers $headers -TimeoutSec 5 -SkipHttpErrorCheck
        if ($denied.StatusCode -ne 403) { throw 'The portable API accepted an untrusted request.' }
    }
    $info = Invoke-RestMethod -Uri "$baseUrl/api/sysinfo" -Headers $sessionHeaders -TimeoutSec 5
    if (!$info.catalog.base_version -or $info.catalog.cleanup_rules_total -lt 1) {
        throw 'The portable EXE could not load the embedded rule catalog.'
    }
    $oversized = Invoke-WebRequest -Uri "$baseUrl/api/lockcheck/inspect" -Method Post `
        -Headers $sessionHeaders -ContentType 'application/json' -Body (' ' * (4MB + 1)) `
        -TimeoutSec 10 -SkipHttpErrorCheck
    if ($oversized.StatusCode -ne 413) { throw 'The portable API did not enforce the request body limit.' }
    Write-Output 'Standalone EXE served embedded assets and enforced API session authentication.'
    $job = Invoke-CleanupPost "$baseUrl/api/maintenance/start" @{ kind = 'rescue'; action_id = 'smoke-invalid-action' }
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
        $status = Invoke-RestMethod -Uri "$baseUrl/api/maintenance/status?id=$($job.id)" -Headers $sessionHeaders -TimeoutSec 5
        if ($status.state -ne 'running') { break }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($status.state -ne 'failed' -or $status.error -notmatch 'Unknown rescue action') {
        throw 'The portable host did not report the maintenance worker failure.'
    }
    $jobs = Invoke-RestMethod -Uri "$baseUrl/api/maintenance/active" -Headers $sessionHeaders -TimeoutSec 5
    if ($null -ne $jobs.active -or $jobs.recent.Count -ne 1 -or $jobs.recent[0].id -ne $job.id -or
        $jobs.recent[0].title -ne 'smoke-invalid-action' -or !$jobs.recent[0].request_id) {
        throw 'The portable host did not retain the completed maintenance job for reconnection.'
    }
    Write-Output 'Packaged desktop reported the maintenance failure and retained its job identity for reconnection.'
    if ($VerifyCleanup) {
        $snapshotRequest = @{ snapshot_id = 'release-smoke-snapshot' }
        $preview = Invoke-CleanupPost "$baseUrl/api/snapshots/preview" $snapshotRequest
        if (!$preview.fingerprint -or $preview.entries.Count -ne 1 -or
            $preview.entries[0].status -notin @('unverified', 'unchanged')) {
            throw 'A legacy registry snapshot did not return a reviewable comparison.'
        }
        $snapshotRequest.fingerprint = 'invalid-preview'
        $null = Invoke-CleanupPost "$baseUrl/api/snapshots/restore" $snapshotRequest 409
        if ((Get-Content -LiteralPath $snapshotFile -Raw | ConvertFrom-Json).restored) {
            throw 'The desktop accepted an invalid restore preview.'
        }
        Write-Output 'Packaged desktop previewed a legacy registry snapshot and rejected a mismatched confirmation.'
        Test-DeveloperCache $baseUrl $developerFixture
        Test-UpdaterProtection $baseUrl $updaterFixture
        Test-SessionSafety $baseUrl $sessionFixture
        Test-ApplicationCleanup $baseUrl $applicationFixture
        Test-InventoryClients $baseUrl $Cli $start $componentsFixture 'developer_components' 'components --json' `
            ${function:Assert-ComponentInventory}
        Test-InventoryClients $baseUrl $Cli $start $windowsAppsFixture 'windows_apps' 'appx inventory --json' `
            ${function:Assert-WindowsAppsInventory}
        Test-AppCache $baseUrl $appFixture
        Test-DiskHistory $baseUrl $diskRoot $historyDir $diskFiles
        Test-BackgroundRecycleReview $baseUrl $inputDir
        Test-CleanupReview $baseUrl $scratch $files $start.Environment['LOCALAPPDATA']
        $null = Invoke-CleanupPost "$baseUrl/api/scans/start" @{kind='system_space'; path=$scratch} 400
        $null = Invoke-CleanupPost "$baseUrl/api/scans/start" @{kind='system_space'; execute=$true} 400
        $storage = New-AppSpaceFixture $start $profileDir
        $null = Invoke-CleanupPost "$baseUrl/api/scans/start" @{kind='app_space'; path=$scratch} 400
        $extra = Invoke-CleanupPost "$baseUrl/api/scans/start" @{
            kind='app_space'; package_hints=@('OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0')
        }
        Assert-AppSpaceInventory (Wait-ScanResult $baseUrl $extra.id 120) $storage
        Test-InventoryClients $baseUrl $Cli $start $storage 'app_space' 'app-space --json' `
            ${function:Assert-AppSpaceInventory}
    }
} finally {
    if ($process) {
        if (!$process.HasExited) { Stop-Process -InputObject $process }
        $process.WaitForExit()
        $process.Dispose()
    }
    # Windows utilities started during desktop pre-warm can briefly hold the working directory.
    $cleanupDeadline = [DateTime]::UtcNow.AddSeconds(15)
    while ($true) {
        try {
            foreach ($file in @($portable, $implicitCatalog, $customRules, $snapshotFile) + @($files.Values) + @($diskFiles.Values)) {
                if ([IO.File]::Exists($file)) { [IO.File]::Delete($file) }
            }
            if (Test-Path -LiteralPath $profileDir) {
                # Shell recycle verification can initialize directories in the isolated profile.
                $profile = Get-Item -LiteralPath $profileDir -Force
                $resolvedScratch = (Resolve-Path -LiteralPath $scratch).ProviderPath
                if (!$profile.PSIsContainer -or $profile.Parent.FullName -ne $resolvedScratch -or
                    ($profile.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                    throw 'The isolated profile does not resolve to a normal directory inside the fixture.'
                }
                Remove-Item -LiteralPath $profile.FullName -Recurse -Force
            }
            foreach ($dir in @($inputDir, $diskSampleDir, $diskRoot, $historyDir, $snapshotDir, $dataDir, $catalogDir, $scratch)) {
                if ([IO.Directory]::Exists($dir)) { [IO.Directory]::Delete($dir, $false) }
            }
            break
        } catch {
            if ([DateTime]::UtcNow -ge $cleanupDeadline) { throw }
            Start-Sleep -Milliseconds 250
        }
    }
}
