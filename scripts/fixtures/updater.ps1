function New-UpdaterFixture([Diagnostics.ProcessStartInfo] $Start, [string] $ProfileRoot) {
    $local = Join-Path $ProfileRoot 'local'
    if ($Start.Environment['LOCALAPPDATA'] -ne $local -or
        $ProfileRoot -ne (Join-Path $Start.WorkingDirectory 'profile') -or
        (Split-Path -Leaf $Start.WorkingDirectory) -notlike 'dismnext-portable-*') {
        throw 'Updater fixtures must stay inside the isolated portable profile.'
    }
    $sample = 'SquirrelTemp\SquirrelSetup.log'
    $contents = @{}
    foreach ($relative in @(
        $sample, 'SquirrelTemp\pending\SquirrelSetup.log', 'SquirrelTemp\setup.exe',
        'SquirrelTemp\pending\update-info.json', 'SquirrelTemp\custom.log', 'SquirrelTemp\setup.zip',
        '@example-tool-updater\pending\app-win64.exe', '@example-tool-updater\installer.exe',
        '@example-tool-updater\pending\update-info.json', '@example-tool-updater\current.blockmap',
        'another-updater\pending\temp-update.exe', 'another-updater\SquirrelSetup.log'
    )) {
        $path = Join-Path $local $relative
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path)) | Out-Null
        [IO.File]::WriteAllText($path, $relative)
        [IO.File]::SetLastWriteTimeUtc($path, [DateTime]::UtcNow.AddDays(-60))
        $contents[$path] = $relative
    }
    return @{ log = Join-Path $local $sample; contents = $contents }
}

function Test-UpdaterProtection([string] $BaseUrl, [hashtable] $Fixture) {
    $api = "$BaseUrl/api/cleanup"
    $preview = "$api/preview?id=clean-080"
    $rule = Invoke-RestMethod -Uri $preview -Headers $sessionHeaders -TimeoutSec 10
    if ($rule.level -ne 1 -or $rule.cleanable_count -ne 1 -or $rule.preview_files.Count -ne 1 -or
        $rule.preview_files[0].path -ne $Fixture.log) {
        throw 'Only the old top-level SquirrelSetup.log may be offered for manual cleanup.'
    }
    $review = Invoke-CleanupPost "$api/review" @{ rule_ids = @('clean-080') }
    if (!$review.plan_id -or $review.report.total_deleted_files -ne 1 -or
        $review.report.total_deleted_bytes -ne $Fixture.contents[$Fixture.log].Length) {
        throw 'The updater review must only include the isolated setup log.'
    }
    $null = Invoke-CleanupPost "$api/discard-review" @{ plan_id = $review.plan_id }
    [IO.File]::SetLastWriteTimeUtc($Fixture.log, [DateTime]::UtcNow)
    $recent = Invoke-RestMethod -Uri $preview -Headers $sessionHeaders -TimeoutSec 10
    if ($recent.cleanable_count -ne 0) { throw 'The recent setup log must be preserved.' }
    foreach ($path in $Fixture.contents.Keys) {
        if ([IO.File]::ReadAllText($path) -cne $Fixture.contents[$path]) { throw 'An updater file changed.' }
    }
    Write-Output 'Verified manual Squirrel log review and exclusion of pending updates, installers and metadata.'
}
