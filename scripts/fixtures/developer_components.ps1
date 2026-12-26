function New-DeveloperComponentsFixture([Diagnostics.ProcessStartInfo] $Start, [string] $ProfileRoot) {
    # Only redirect the native program root in the child processes. Never run an installer.
    if ($Start.Environment['USERPROFILE'] -ne $ProfileRoot -or
        $ProfileRoot -ne (Join-Path $Start.WorkingDirectory 'profile')) {
        throw 'Component smoke tests require the isolated profile.'
    }
    $programs = Join-Path $ProfileRoot 'sample-programs'
    $Start.Environment['ProgramW6432'] = $programs
    $sdk = Join-Path $programs 'dotnet\sdk'
    $older = Join-Path $sdk '987.9.100\dotnet.dll'
    $newer = Join-Path $sdk '987.10.100\dotnet.dll'
    foreach ($file in @($older, $newer)) {
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file)) | Out-Null
    }
    [IO.Directory]::CreateDirectory((Join-Path $sdk '987.11.100')) | Out-Null
    [IO.File]::WriteAllBytes($older, [byte[]]::new(8192))
    New-Item -ItemType HardLink -Path $newer -Target $older -ErrorAction Stop | Out-Null
    return @{ older = $older; newer = $newer }
}

function Assert-ComponentInventory($Report, [hashtable] $Fixture) {
    $sdk = @($Report.items | Where-Object { $_.kind -eq 'dotnet_sdk' -and $_.version -like '987.*' })
    $sum = ($Report.items | Measure-Object accounted_bytes -Sum).Sum
    if ($sdk.Count -ne 2 -or $sdk[0].version -ne '987.10.100' -or
        $sdk[1].newer_version -ne '987.10.100' -or $sdk[0].allocated_bytes -le 0 -or
        $sdk[0].allocated_bytes -ne $sdk[1].allocated_bytes -or $sdk[1].accounted_bytes -ne 0 -or
        $Report.hard_link_aliases -lt 1 -or $sum -ne $Report.allocated_bytes) {
        throw 'The component inventory ranked an empty SDK or miscounted a shared file.'
    }
    foreach ($item in $Report.items) {
        foreach ($app in $item.apps) {
            if (!$app.id -or !$app.display_name -or $item.managed_by_vs -or
                $app.PSObject.Properties.Name -contains 'uninstall_string' -or
                $app.PSObject.Properties.Name -contains 'quiet_uninstall_string') {
                throw 'Only desktop app IDs and names may be offered as navigation targets.'
            }
        }
    }
    foreach ($file in $Fixture.Values) {
        if ((Get-Item -LiteralPath $file).Length -ne 8192) { throw 'A component sample was modified.' }
    }
}

function Test-DeveloperComponents([string] $BaseUrl, [string] $Cli, [Diagnostics.ProcessStartInfo] $Desktop, [hashtable] $Fixture) {
    $started = Invoke-CleanupPost "$BaseUrl/api/scans/start" @{ kind = 'developer_components' }
    Assert-ComponentInventory (Wait-ScanResult $BaseUrl $started.id 120) $Fixture
    if (!$Cli) { return }
    foreach ($command in @('components --json', 'mcp')) {
        $child = [Diagnostics.ProcessStartInfo]::new($Cli, $command)
        $child.WorkingDirectory = $Desktop.WorkingDirectory
        $child.UseShellExecute = $false
        $child.CreateNoWindow = $true
        $child.RedirectStandardInput = $true
        $child.RedirectStandardOutput = $true
        $child.Environment.Clear()
        foreach ($entry in $Desktop.Environment.GetEnumerator()) { $child.Environment[$entry.Key] = $entry.Value }
        $client = [Diagnostics.Process]::Start($child)
        try {
            $output = $client.StandardOutput.ReadToEndAsync()
            if ($command -eq 'mcp') {
                $client.StandardInput.WriteLine('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"dismnext_developer_components","arguments":{}}}')
            }
            $client.StandardInput.Close()
            if (!$client.WaitForExit(120000) -or $client.ExitCode -ne 0) { throw "Component scan failed for $command." }
            $report = $output.GetAwaiter().GetResult() | ConvertFrom-Json
            if ($command -eq 'mcp') { $report = $report.result.content[0].text | ConvertFrom-Json }
            Assert-ComponentInventory $report $Fixture
        } finally {
            if (!$client.HasExited) { Stop-Process -InputObject $client }
            $client.Dispose()
        }
    }
    Write-Output 'Verified read-only component inventory, version ordering and hard-link totals in desktop, CLI and MCP.'
}
