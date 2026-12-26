function New-WindowsAppsFixture([Diagnostics.ProcessStartInfo] $Start, [string] $ProfileRoot) {
    $local = Join-Path $ProfileRoot 'local'
    $programs = Join-Path $ProfileRoot 'sample-programs'
    if ($ProfileRoot -ne (Join-Path $Start.WorkingDirectory 'profile') -or
        $Start.Environment['USERPROFILE'] -ne $ProfileRoot -or
        $Start.Environment['LOCALAPPDATA'] -ne $local -or $Start.Environment['ProgramW6432'] -ne $programs) {
        throw 'WindowsApps tests require the isolated profile and program roots.'
    }

    # No package is installed or registered. Resource folders are not separate app versions.
    $root = Join-Path $programs 'WindowsApps'
    $newer = Join-Path $root 'Example.App_10.0.0.0_x64__123456789abcd'
    $older = Join-Path $root 'Example.App_9.0.0.0_x64__123456789abcd'
    $family = 'Example.App_123456789abcd'
    $data = Join-Path $local "Packages\$family"
    $files = @(
        Join-Path $newer 'shared.bin'
        Join-Path $older 'private.bin'
        Join-Path $root 'Example.App_10.0.0.0_neutral_resources.en_123456789abcd\resource.bin'
        Join-Path $data 'LocalState\state.db'
        Join-Path $data 'LocalState\download.msix'
        Join-Path $data 'LocalCache\windows-updates\test.msix'
    )
    # Equally sized non-resident files make the ratios independent of NTFS cluster size.
    $bytes = [byte[]]::new(65536)
    $random = [Random]::new(724)
    foreach ($path in $files) {
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path)) | Out-Null
        $random.NextBytes($bytes)
        [IO.File]::WriteAllBytes($path, $bytes)
    }
    $alias = Join-Path $older 'shared.bin'
    New-Item -ItemType HardLink -Path $alias -Target $files[0] -ErrorAction Stop | Out-Null
    $hashes = Get-FileHash -LiteralPath ($files + $alias) -Algorithm SHA256
    $hints = @(
        [IO.Path]::GetFileName($older)
        'Example.App_1.0.0.0_x64__123456789abcd'
        '..\Example.App_10.0.0.0_x64__123456789abcd'
        'Example.App_10.0.0.0_neutral_resources.en_123456789abcd'
    )
    return @{ family = $family; newer = $newer; older = $older; hashes = $hashes; hints = $hints }
}

function Assert-WindowsAppsInventory($Report, [hashtable] $Fixture) {
    $groups = @($Report.groups | Where-Object family_name -CEQ $Fixture.family)
    $group = $groups[0]
    if ($groups.Count -ne 1 -or $group.name -cne 'Example.App' -or $group.multi_version -ne $true -or
        $group.partial -ne $false -or $group.versions.Count -ne 2 -or
        $group.versions[0].version -cne '10.0.0.0' -or $group.versions[1].version -cne '9.0.0.0') {
        throw 'WindowsApps must group the two main packages in numeric version order.'
    }
    foreach ($version in $group.versions) {
        $path = if ($version.version -eq '10.0.0.0') { $Fixture.newer } else { $Fixture.older }
        if ($version.install_location -ne $path -or $version.package_full_name -cne [IO.Path]::GetFileName($path) -or
            $version.arch -cne 'x64' -or $version.partial -ne $false -or $version.current_user -eq $true -or
            $version.protected -ne $true -or $version.can_manage -ne $false) {
            throw 'Unregistered WindowsApps versions must be measured and protected from removal.'
        }
    }
    $unit = $group.versions[0].allocated_bytes
    if ($unit -le 0 -or $group.versions[0].exclusive_bytes -ne 0 -or
        $group.versions[1].allocated_bytes -ne (2 * $unit) -or $group.versions[1].exclusive_bytes -ne $unit -or
        $group.install_bytes -ne (2 * $unit) -or $group.user_data_bytes -ne (2 * $unit) -or
        $group.update_bytes -ne $unit -or $group.allocated_bytes -ne (5 * $unit) -or $Report.hard_link_aliases -lt 1) {
        throw 'WindowsApps must count shared files once and separate app data from staged updates.'
    }
    foreach ($file in $Fixture.hashes) {
        if ((Get-FileHash -LiteralPath $file.Path -Algorithm SHA256).Hash -cne $file.Hash) {
            throw 'A WindowsApps sample changed during the read-only inventory.'
        }
    }
}
