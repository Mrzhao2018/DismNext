function New-AppCacheFixture([Diagnostics.ProcessStartInfo] $Start, [string] $ProfileRoot) {
    # Reuse the isolated child environment set up by New-DeveloperCacheFixture.
    $scratch = Get-Item -LiteralPath $Start.WorkingDirectory
    $profileDir = Get-Item -LiteralPath $ProfileRoot
    $local = Join-Path $ProfileRoot 'local'
    $roaming = Join-Path $ProfileRoot 'roaming'
    if ($scratch.Name -notlike 'dismnext-portable-*' -or $profileDir.FullName -ne (Join-Path $scratch.FullName 'profile') -or
        ($profileDir.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $Start.Environment['USERPROFILE'] -ne $ProfileRoot -or $Start.Environment['LOCALAPPDATA'] -ne $local -or
        $Start.Environment['APPDATA'] -ne $roaming) {
        throw 'App cache tests require an isolated portable profile.'
    }

    $codex = Join-Path $local 'Packages\OpenAI.Codex_2p2nqsd0c76g0\LocalCache\Roaming\Codex\web\Codex\Default'
    $steam = Join-Path $local 'Steam\htmlcache\Default'
    $baidu = Join-Path $roaming 'baidunetdisk'
    $heybox = Join-Path $roaming 'heybox-acc-electron'
    $unity = Join-Path $roaming 'UnityHub'
    $cherry = Join-Path $roaming 'CherryStudio'
    $roots = @{
        'clean-098' = @(Join-Path $ProfileRoot 'AppData\LocalLow\NVIDIA\DXCache')
        'clean-099' = @(Join-Path $roaming 'NVIDIA\ComputeCache')
    }
    $profiles = @{
        'clean-100' = @($codex, (Join-Path $codex 'Partitions\codex-browser-app'))
        'clean-101' = @($steam)
        'clean-102' = @($baidu)
        'clean-103' = @($heybox)
        'clean-104' = @($unity)
        'clean-106' = @(Join-Path $roaming 'ichat\CefLocalStorage')
        'clean-107' = @(Join-Path $local 'Doubao\User Data\Default')
        'clean-108' = @(Join-Path $roaming 'qq_guild')
        'clean-109' = @(Join-Path $roaming 'obsidian')
        'clean-110' = @($cherry, (Join-Path $cherry 'Partitions\webview'))
        'clean-111' = @(Join-Path $local 'Electronic Arts\EA Desktop\CEF\BrowserCache\EADesktop')
        'clean-112' = @(Join-Path $local 'Paradox Interactive\launcher-v2\chromium-data')
    }
    $protected = @(
        Join-Path $ProfileRoot 'AppData\LocalLow\NVIDIA\settings.bin'
        Join-Path $roaming 'NVIDIA\GLCache\keep.bin'
        Join-Path $codex 'Partitions\other\Cache\keep.bin'
        Join-Path $codex 'Partitions\codex-browser-app-2\GPUCache\keep.bin'
        Join-Path $local 'Packages\OpenAI.Codex_other\LocalCache\Roaming\Codex\web\Codex\Default\Cache\keep.bin'
        Join-Path $local 'Steam\htmlcache\Profile 1\Cache\keep.bin'
        Join-Path $local 'Steam\userdata\save.bin'
        Join-Path $baidu 'Downloads\document.pdf'
        Join-Path $baidu 'Downloads\photo.jpg'
        Join-Path $heybox 'Store\account.json'
        Join-Path $unity 'projects.json'
        Join-Path $unity 'pending\update.exe'
        Join-Path $roaming 'UnityHub-updater\pending\installer.exe'
        Join-Path $roaming 'ichat\CefLocalStorage\messages.db'
        Join-Path $roaming 'ichat\Cache\keep.bin'
        Join-Path $local 'Doubao\User Data\Profile 1\Code Cache\keep.bin'
        Join-Path $roaming 'qq_guild\FileRecv\meeting.docx'
        Join-Path $roaming 'obsidian\vault\notes.md'
        Join-Path $cherry 'Partitions\webview-2\Cache\keep.bin'
        Join-Path $cherry 'Partitions\other\GPUCache\keep.bin'
        Join-Path $local 'Electronic Arts\EA Desktop\CEF\BrowserCache\other\Cache\keep.bin'
        Join-Path $local 'Paradox Interactive\launcher-v2\mods\mod.json'
    )
    foreach ($id in $profiles.Keys) {
        $roots[$id] = foreach ($dir in $profiles[$id]) {
            foreach ($name in @('Cache', 'Code Cache', 'GPUCache')) { Join-Path $dir $name }
            foreach ($file in @('Cookies', 'Network\Cookies', 'Sessions\session.bin', 'Local Storage\leveldb\data.ldb',
                    'Session Storage\data.ldb', 'IndexedDB\keep.bin', 'Service Worker\CacheStorage\keep.bin',
                    'Store\keep.bin', 'CacheBackup\keep.bin', 'Preferences')) {
                $protected += Join-Path $dir $file
            }
        }
    }

    $contents = @{}
    $targets = @{}
    foreach ($path in $protected) { $contents[$path] = 'protected' }
    foreach ($id in $roots.Keys) {
        $targets[$id] = @(
            foreach ($dir in $roots[$id]) {
                $old = Join-Path $dir 'data\old.bin'
                $contents[$old] = $id
                $contents[(Join-Path $dir 'data\recent.bin')] = 'recent'
                foreach ($file in @('data\old.sqlite', 'Login Data', 'Cookies-journal', 'Sessions\keep.bin')) {
                    $contents[(Join-Path $dir $file)] = 'protected'
                }
                $old
            }
        )
    }
    foreach ($path in $contents.Keys) {
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path)) | Out-Null
        [IO.File]::WriteAllText($path, $contents[$path])
        $days = if ($contents[$path] -eq 'recent') { 6 } else { 8 }
        [IO.File]::SetLastWriteTimeUtc($path, [DateTime]::UtcNow.AddDays(-$days))
    }
    # Both ends of every link stay in the synthetic profile.
    $alias = Join-Path $roots['clean-098'][0] 'shared.bin'
    $document = Join-Path $baidu 'Downloads\document.pdf'
    New-Item -ItemType HardLink -Path $alias -Target $document -ErrorAction Stop | Out-Null
    $contents[$alias] = $contents[$document]
    $junction = Join-Path $roots['clean-099'][0] 'redirect'
    New-Item -ItemType Junction -Path $junction -Target (Join-Path $baidu 'Downloads') -ErrorAction Stop | Out-Null
    $contents[(Join-Path $junction 'photo.jpg')] = 'protected'
    return @{ targets = $targets; contents = $contents; newLink = Join-Path $ProfileRoot 'shared-after-review.bin' }
}

function Test-AppCache([string] $BaseUrl, [hashtable] $Fixture) {
    $api = "$BaseUrl/api/cleanup"
    $targets = $Fixture.targets
    $expected = @{}
    foreach ($id in $targets.Keys) {
        # Refuse confirmation on any extra or missing path.
        $scan = Invoke-RestMethod -Uri "$api/preview?id=$id" -Headers $sessionHeaders -TimeoutSec 10
        $paths = $targets[$id]
        if ($scan.id -cne $id -or $scan.source -cne 'app-cache' -or $scan.level -ne 1 -or $scan.is_system_task -ne $false -or
            $scan.cleanable_count -ne $paths.Count -or $scan.cleanable_bytes -ne ($paths.Count * $id.Length) -or
            $scan.preview_files.Count -ne $paths.Count -or $scan.preview_files.status -cne 'Ready' -or
            (Compare-Object $paths @($scan.preview_files.path))) {
            throw "Unexpected app cache preview for $id. Refusing to clean."
        }
        foreach ($path in $paths) { $expected[$path] = $id }
    }

    $selection = @{ rule_ids = @($targets.Keys) }
    $simulation = Invoke-CleanupPost "$api/execute" ($selection + @{ dry_run = $true })
    $plan = Invoke-CleanupPost "$api/review" $selection
    if (!$plan.plan_id) { throw 'App cache review did not create a plan.' }
    foreach ($report in @($simulation.report, $plan.report)) {
        if (!$report.dry_run -or $report.total_deleted_files -ne $expected.Count -or
            $report.outcomes.Count -ne $targets.Count -or $report.total_skipped_files -ne 0) {
            throw 'App cache simulation and review must match the exact preview.'
        }
        foreach ($id in $targets.Keys) {
            $outcome = $report.outcomes | Where-Object id -CEQ $id
            if ($outcome.failed_files -ne 0 -or $outcome.deleted_files -ne $targets[$id].Count -or
                $outcome.deleted_bytes -ne ($targets[$id].Count * $id.Length)) {
                throw "Unexpected app cache review for $id."
            }
        }
    }
    foreach ($path in $Fixture.contents.Keys) {
        if ([IO.File]::ReadAllText($path) -cne $Fixture.contents[$path]) {
            throw "App cache preview, simulation or review changed $path."
        }
    }

    # Recheck link count and sharing at confirmation, after both files were reviewed as ready.
    $locked = $targets['clean-100'][0]
    $linked = $targets['clean-101'][0]
    New-Item -ItemType HardLink -Path $Fixture.newLink -Target $linked -ErrorAction Stop | Out-Null
    $Fixture.contents[$Fixture.newLink] = $Fixture.contents[$linked]
    $expected.Remove($linked)
    $expected.Remove($locked)
    $lock = [IO.File]::Open($locked, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
    try {
        $result = Invoke-CleanupPost "$api/confirm" @{ plan_id = $plan.plan_id }
    } finally {
        $lock.Dispose()
    }
    $report = $result.report
    $codex = $report.outcomes | Where-Object id -CEQ 'clean-100'
    $steam = $report.outcomes | Where-Object id -CEQ 'clean-101'
    if ($report.dry_run -ne $false -or $report.total_deleted_files -ne $expected.Count -or
        $report.total_skipped_files -ne 2 -or $codex.skipped_locked_files -ne 1 -or $steam.review.skipped_changed -ne 1) {
        throw 'App cache confirmation must skip the locked and newly linked files.'
    }
    foreach ($path in $Fixture.contents.Keys) {
        if ($expected.ContainsKey($path)) {
            if ([IO.File]::Exists($path)) { throw "App cache cleanup missed $path." }
        } elseif ([IO.File]::ReadAllText($path) -cne $Fixture.contents[$path]) {
            throw "App cache cleanup changed a protected file at $path."
        }
    }
    Write-Output "Verified $($targets.Count) manual app cache rules, age limits, protected data, links and locked files."
}
