function New-ApplicationCleanupFixture([Diagnostics.ProcessStartInfo] $Start, [string] $ProfileRoot, [hashtable] $AppFixture) {
    # Keep the packaged desktop, CLI and MCP children on the same isolated profile.
    $local = Join-Path $ProfileRoot 'local'
    if ($ProfileRoot -ne (Join-Path $Start.WorkingDirectory 'profile') -or
        $Start.Environment['USERPROFILE'] -ne $ProfileRoot -or $Start.Environment['LOCALAPPDATA'] -ne $local -or
        $AppFixture.targets.Count -ne 14) {
        throw 'Application cleanup tests require the isolated app cache fixture.'
    }
    $programData = Join-Path $ProfileRoot 'ProgramData'
    $Start.Environment['PROGRAMDATA'] = $programData
    $artifacts = Join-Path $programData 'NVIDIA Corporation\NVIDIA app\UpdateFramework\ota-artifacts'
    $hash = '0123456789abcdef0123456789abcdef'
    $codex = Join-Path $local 'Packages\OpenAI.Codex_2p2nqsd0c76g0\LocalCache'
    $packages = @{
        nvidia_driver = @(
            Join-Path $artifacts "grd\$hash\617.14-notebook-win10-win11-64bit-international-dch-whql-g.exe"
            Join-Path $artifacts "grd\post-processing\$hash\file.dll"
        )
        nvidia_app = @(Join-Path $artifacts "nvapp\$hash\NvidiaAppSetupInt_x86_11.0.9.603_OFFICIAL_14A103.exe")
        codex_runtime = @(Join-Path $codex 'codex-windows-runtime-framework-Abc0fd\OpenAI.CodexPrimaryRuntime.v26-1218-836-0.msix')
        codex_update = @(Join-Path $codex 'windows-updates\prepared.msix')
        powertoys = @(Join-Path $local 'Microsoft\PowerToys\Updates\powertoysusersetup-0.103.3551.0-x64.exe')
    }

    # Old timestamps alone must never make an unverified or pending package removable.
    # Register them as protected files in the later Test-AppCache confirmation too.
    $old = [DateTime]::UtcNow.AddDays(-30)
    $bytes = @{}
    foreach ($kind in $packages.Keys) {
        $bytes[$kind] = 0
        foreach ($path in $packages[$kind]) {
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path)) | Out-Null
            $content = [IO.Path]::GetFileName($path)
            [IO.File]::WriteAllText($path, $content)
            [IO.File]::SetLastWriteTimeUtc($path, $old)
            $AppFixture.contents[$path] = $content
            $bytes[$kind] += $content.Length
        }
    }
    $targets = $AppFixture.targets.Clone()
    $targets['clean-105'] = @()
    $fileCount = 0
    $cacheBytes = 0
    foreach ($id in $targets.Keys) {
        $fileCount += $targets[$id].Count
        $cacheBytes += $targets[$id].Count * $id.Length
    }
    return @{
        targets = $targets; contents = $AppFixture.contents; packages = $packages; bytes = $bytes
        fileCount = $fileCount; cacheBytes = $cacheBytes
    }
}

function Test-ApplicationScopeResult($Rules, $Inventory, [hashtable] $Fixture, [string] $Client) {
    if ($Rules.Count -ne $Fixture.targets.Count -or (Compare-Object @($Fixture.targets.Keys) @($Rules.id) -CaseSensitive)) {
        throw "$Client returned unexpected application cleanup rule IDs."
    }
    foreach ($rule in $Rules) {
        $paths = $Fixture.targets[$rule.id]
        if ($rule.cleanable_count -ne $paths.Count -or $rule.cleanable_bytes -ne ($paths.Count * $rule.id.Length) -or
            $rule.is_system_task -ne $false -or $rule.preview_files.Count -ne $paths.Count -or
            ($paths.Count -gt 0 -and (Compare-Object $paths @($rule.preview_files.path)))) {
            throw "$Client returned unexpected application cleanup candidates for $($rule.id)."
        }
    }

    if ($Inventory.partial -ne $false -or !$Inventory.items) { throw "$Client returned an incomplete package inventory." }
    # Installed driver and runtime versions vary by host. Package versions come from the fixture.
    $versions = @{ nvidia_driver = '617.14'; nvidia_app = '11.0.9.603'; codex_runtime = '26.1218.836.0' }
    foreach ($item in $Inventory.items) {
        if (!$Fixture.packages.ContainsKey($item.kind) -or
            ($versions.ContainsKey($item.kind) -and $item.package_version -ne $versions[$item.kind]) -or
            $item.status -cnotin @('older', 'current', 'newer', 'pending', 'unknown') -or
            ($item.kind -eq 'codex_update' -and $item.status -cne 'pending') -or
            ($item.kind -eq 'powertoys' -and $item.status -cnotin @('unknown', 'newer'))) {
            throw "$Client returned unexpected package kind or status for $($item.path)."
        }
    }
    foreach ($kind in $Fixture.packages.Keys) {
        $items = @($Inventory.items | Where-Object kind -CEQ $kind)
        if (!$items.Count -or ($items | Measure-Object file_count -Sum).Sum -ne $Fixture.packages[$kind].Count -or
            ($items | Measure-Object size_bytes -Sum).Sum -ne $Fixture.bytes[$kind]) {
            throw "$Client returned incorrect inventory totals for $kind."
        }
    }
    foreach ($path in $Fixture.contents.Keys) {
        if ([IO.File]::ReadAllText($path) -cne $Fixture.contents[$path]) {
            throw "$Client modified a protected fixture while scanning $path."
        }
    }
}

function Test-ApplicationCleanupClients([string] $Cli, [Diagnostics.ProcessStartInfo] $Desktop, [hashtable] $Fixture) {
    $child = [Diagnostics.ProcessStartInfo]::new($Cli)
    $child.WorkingDirectory = $Desktop.WorkingDirectory
    $child.UseShellExecute = $false
    $child.CreateNoWindow = $true
    $child.RedirectStandardInput = $true
    $child.RedirectStandardOutput = $true
    $child.Environment.Clear()
    foreach ($entry in $Desktop.Environment.GetEnumerator()) { $child.Environment[$entry.Key] = $entry.Value }

    foreach ($command in @('scan --apps --json', 'mcp')) {
        $child.Arguments = $command
        $client = [Diagnostics.Process]::Start($child)
        try {
            $output = $client.StandardOutput.ReadToEndAsync()
            if ($command -eq 'mcp') {
                $client.StandardInput.WriteLine('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"dismnext_scan_cleanup","arguments":{"scope":"apps"}}}')
            }
            $client.StandardInput.Close()
            if (!$client.WaitForExit(30000) -or $client.ExitCode -ne 0) { throw "Application scan failed for $command." }
            $response = $output.GetAwaiter().GetResult() | ConvertFrom-Json
            if ($command -eq 'mcp') {
                if ($response.error -or $response.result.isError) { throw 'MCP rejected the application scope.' }
                $response = $response.result.content[0].text | ConvertFrom-Json
            }
            Test-ApplicationScopeResult $response.rules $response.inventory $Fixture $command
        } finally {
            if (!$client.HasExited) { Stop-Process -InputObject $client }
            $client.Dispose()
        }
    }
    Write-Output 'CLI and MCP application scans matched the isolated cache and package fixtures.'
}

function Test-ApplicationCleanup([string] $BaseUrl, [hashtable] $Fixture) {
    $api = "$BaseUrl/api/cleanup"
    $started = Invoke-CleanupPost "$BaseUrl/api/scans/start" @{ kind = 'cleanup_rules'; scope = 'apps' }
    $scan = Wait-ScanResult $BaseUrl $started.id
    Test-ApplicationScopeResult $scan.items $scan.inventory $Fixture 'HTTP'
    if ($scan.summary.cleanable_bytes -ne $Fixture.cacheBytes) {
        throw 'Application cleanup totals must exclude read-only packages.'
    }

    $mixed = @{ rule_ids = @('clean-098', 'clean-071'); scope = 'apps' }
    $null = Invoke-CleanupPost "$api/review" $mixed 400
    $null = Invoke-CleanupPost "$api/execute" ($mixed + @{ dry_run = $true }) 400
    $selection = @{ rule_ids = @($Fixture.targets.Keys); scope = 'apps' }
    $simulation = Invoke-CleanupPost "$api/execute" ($selection + @{ dry_run = $true })
    $review = Invoke-CleanupPost "$api/review" $selection
    if (!$review.plan_id) { throw 'Application review did not create a plan.' }
    $discarded = Invoke-CleanupPost "$api/discard-review" @{ plan_id = $review.plan_id }
    if (!$discarded.ok) { throw 'Could not discard the application review.' }
    foreach ($report in @($simulation.report, $review.report)) {
        if (!$report.dry_run -or $report.total_deleted_files -ne $Fixture.fileCount -or
            $report.total_deleted_bytes -ne $Fixture.cacheBytes -or $report.outcomes.Count -ne $Fixture.targets.Count) {
            throw 'Application simulation and review must count only eligible cache files.'
        }
        foreach ($id in $Fixture.targets.Keys) {
            $outcome = $report.outcomes | Where-Object id -CEQ $id
            if ($outcome.failed_files -ne 0 -or $outcome.deleted_files -ne $Fixture.targets[$id].Count -or
                $outcome.deleted_bytes -ne ($Fixture.targets[$id].Count * $id.Length)) {
                throw "Unexpected application cleanup review for $id."
            }
        }
    }
    foreach ($path in $Fixture.contents.Keys) {
        if ([IO.File]::ReadAllText($path) -cne $Fixture.contents[$path]) {
            throw "Application simulation or review modified $path."
        }
    }
    Write-Output 'Verified application scope isolation, read-only inventory, dry run and review cancellation.'
}
