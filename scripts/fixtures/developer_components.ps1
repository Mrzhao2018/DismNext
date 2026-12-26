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
