function New-AppSpaceFixture([Diagnostics.ProcessStartInfo] $Start, [string] $ProfileRoot) {
    $base = Join-Path $Start.WorkingDirectory 'profile'
    if ($ProfileRoot -ne $base -or $Start.Environment['USERPROFILE'] -ne $base -or
        $Start.Environment['ProgramFiles'] -ne (Join-Path $base 'sample-programs') -or
        $Start.Environment['ProgramFiles(x86)'] -ne (Join-Path $base 'sample-programs') -or
        $Start.Environment['ProgramW6432'] -ne (Join-Path $base 'sample-programs') -or
        $Start.Environment['PROGRAMDATA'] -ne (Join-Path $base 'ProgramData') -or
        $Start.Environment['LOCALAPPDATA'] -ne (Join-Path $base 'local') -or
        $Start.Environment['APPDATA'] -ne (Join-Path $base 'roaming')) {
        throw 'App storage tests require isolated roots.'
    }
    $paths = @(
        'local\Google\Chrome\User Data\Default\Cache\sample.bin'
        'local\Google\Chrome\User Data\Default\Login Data'
        'local\Microsoft\Edge\User Data\Profile 1\GPUCache\sample.bin'
        'roaming\Tencent\WeChat\Msg\sample.db'
        'roaming\Tencent\QQ\sample.db'
        'roaming\Code\User\settings.json'
        'local\JetBrains\IntelliJIdea2025.2\log\sample.log'
        'local\NVIDIA\DXCache\sample.bin'
        '.codex\sessions\sample.jsonl'
    )
    $bytes = [byte[]]::new(65536)
    $random = [Random]::new(38)
    $hashes = @{}
    foreach ($leaf in $paths) {
        $path = Join-Path $ProfileRoot $leaf
        if (Test-Path -LiteralPath $path) { throw 'App storage fixture already exists.' }
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path)) | Out-Null
        $random.NextBytes($bytes)
        [IO.File]::WriteAllBytes($path, $bytes)
        $hashes[$path] = (Get-FileHash -LiteralPath $path).Hash
    }
    $alias = Join-Path $ProfileRoot 'roaming\Code\User\chrome-alias'
    New-Item -ItemType HardLink -Path $alias -Target (Join-Path $ProfileRoot $paths[0]) | Out-Null
    $cross = Join-Path $ProfileRoot 'local\Google\Chrome\User Data\Default\Cache\same-app-link'
    New-Item -ItemType HardLink -Path $cross -Target (Join-Path $ProfileRoot $paths[1]) | Out-Null
    return @{ root = $ProfileRoot; hashes = $hashes; alias = $alias; cross = $cross }
}

function Assert-AppSpaceInventory($Report, [hashtable] $Fixture) {
    if ($Report.apps.Count -ne 8 -or $Report.shared_bytes -lt 65536 -or $Report.hard_link_aliases -lt 1) {
        throw 'App storage did not account for all eight profiles and their shared file.'
    }
    $sum = [long]$Report.shared_bytes
    $previous = [long]::MaxValue
    foreach ($app in $Report.apps) {
        if ($app.exclusive_bytes -gt $previous -or $app.allocated_bytes -ne ($app.exclusive_bytes + $app.shared_bytes) -or
            $app.rule_ids -contains 'clean-092' -or ($app.id -in @('chrome','vscode') -and $app.shared_bytes -lt 65536)) {
            throw "Incorrect storage ranking, footprint or unsafe recommendation for $($app.id)."
        }
        foreach ($row in $app.locations) {
            if (!$row.path.StartsWith($Fixture.root + '\', [StringComparison]::OrdinalIgnoreCase)) {
                throw 'Unexpected folder outside the isolated profile.'
            }
        }
        $locations = [long]($app.locations | Measure-Object -Property allocated_bytes -Sum).Sum
        if (($locations + $app.cross_category_bytes) -ne $app.exclusive_bytes) {
            throw 'App exclusive size must include each cross-category file once.'
        }
        $sum += $app.exclusive_bytes
        $previous = $app.exclusive_bytes
    }
    if ($sum -ne $Report.allocated_bytes) { throw 'App totals counted shared bytes more than once.' }
    $chrome = $Report.apps | Where-Object id -EQ 'chrome'
    if ($chrome.cross_category_bytes -lt 65536 -or !(Test-Path -LiteralPath $Fixture.cross)) {
        throw 'Cross-category hard links in one app must stay exclusive to that app.'
    }
    if ('protected' -notin $chrome.locations.category -or 'cache' -notin $chrome.locations.category) {
        throw 'Browser credentials must be reported separately from cache.'
    }
    foreach ($file in $Fixture.hashes.Keys) {
        if ((Get-FileHash -LiteralPath $file).Hash -ne $Fixture.hashes[$file]) { throw 'An app storage fixture changed.' }
    }
    if (!(Test-Path -LiteralPath $Fixture.alias)) { throw 'App storage removed the shared link.' }
}
