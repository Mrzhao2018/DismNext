function New-SessionSafetyFixture([Diagnostics.ProcessStartInfo] $Start, [string] $ProfileRoot) {
    if ($Start.Environment['USERPROFILE'] -ne $ProfileRoot -or
        $ProfileRoot -ne (Join-Path $Start.WorkingDirectory 'profile') -or
        (Split-Path -Leaf $Start.WorkingDirectory) -notlike 'dismnext-portable-*') {
        throw 'Session fixtures require the isolated portable profile.'
    }
    $temporary = @('.codex\cache\old.bin', '.codex\state.tmp-123')
    $archive = @('.codex\archived_sessions\old.jsonl', '.claude\transcripts\old.jsonl')
    $protected = @(
        '.codex\config.toml.bak', '.codex\auth.json', '.codex\config.toml',
        '.codex\state.tmp-123.BAK', '.codex\.tmp\keep.backup', '.codex\tmp\file.bak.1',
        '.codex\state.tmp-directory\keep', '.codex\cache\new.bin',
        '.codex\archived_sessions\keep.bak.jsonl', '.codex\archived_sessions\sub\keep.jsonl',
        '.claude\transcripts\keep.md', '.claude\file-history\keep.jsonl'
    )
    $contents = @{}
    foreach ($relative in ($temporary + $archive + $protected)) {
        $path = Join-Path $ProfileRoot $relative
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path)) | Out-Null
        [IO.File]::WriteAllText($path, $relative)
        if ($relative -ne '.codex\cache\new.bin') {
            [IO.File]::SetLastWriteTimeUtc($path, [DateTime]::UtcNow.AddDays(-30))
        }
        $contents[$path] = $relative
    }
    return @{
        contents = $contents
        'clean-088' = @($temporary | ForEach-Object { Join-Path $ProfileRoot $_ })
        'clean-092' = @($archive | ForEach-Object { Join-Path $ProfileRoot $_ })
    }
}

function Test-SessionSafety([string] $BaseUrl, [hashtable] $Fixture) {
    $api = "$BaseUrl/api/cleanup"
    foreach ($id in @('clean-088', 'clean-092')) {
        $preview = Invoke-RestMethod -Uri "$api/preview?id=$id" -Headers $sessionHeaders -TimeoutSec 10
        if ($preview.cleanable_count -ne 2 -or $preview.preview_files.Count -ne 2 -or
            (Compare-Object $Fixture[$id] $preview.preview_files.path)) {
            throw "Unexpected archive or temporary file selection for $id."
        }
    }
    $mixed = @{rule_ids = @('clean-088', 'clean-092')}
    $null = Invoke-CleanupPost "$api/review" $mixed 400
    $null = Invoke-CleanupPost "$api/execute" ($mixed + @{dry_run = $true}) 400
    $selection = @{rule_ids = @('clean-092')}
    $review = Invoke-CleanupPost "$api/review" $selection
    if (!$review.requires_archive_ack -or !$review.plan_id -or $review.report.total_deleted_files -ne 2) {
        throw 'The transcript review must require explicit acknowledgement.'
    }
    $null = Invoke-CleanupPost "$api/confirm" @{plan_id = $review.plan_id} 400
    foreach ($path in $Fixture.contents.Keys) {
        if ([IO.File]::ReadAllText($path) -cne $Fixture.contents[$path]) {
            throw 'Unacknowledged cleanup changed a fixture.'
        }
    }
    $review = Invoke-CleanupPost "$api/review" $selection
    if (!$review.requires_archive_ack -or !$review.plan_id -or $review.report.total_deleted_files -ne 2) {
        throw 'Unexpected transcript review.'
    }
    $confirmed = Invoke-CleanupPost "$api/confirm" @{plan_id = $review.plan_id; acknowledge_archive_loss = $true}
    if ($confirmed.report.total_deleted_files -ne 2) { throw 'Explicit transcript cleanup failed.' }
    foreach ($path in $Fixture.contents.Keys) {
        if ($path -in $Fixture['clean-092']) {
            if ([IO.File]::Exists($path)) { throw 'Acknowledged transcript was not removed.' }
        } elseif ([IO.File]::ReadAllText($path) -cne $Fixture.contents[$path]) {
            throw 'Transcript cleanup changed an unrelated fixture.'
        }
    }
    Write-Output 'Verified Codex backup protection, isolated transcript review and explicit consent.'
}
