function New-DeveloperCacheFixture([Diagnostics.ProcessStartInfo] $Start, [string] $ProfileRoot) {
    # Only the child processes should see the synthetic developer profile.
    $child = $Start.Environment
    $local = Join-Path $ProfileRoot 'local'
    $cargo = Join-Path $ProfileRoot '.cargo'
    $child['USERPROFILE'] = $ProfileRoot
    $child['HOME'] = $ProfileRoot
    $child['HOMEDRIVE'] = [IO.Path]::GetPathRoot($ProfileRoot).TrimEnd('\')
    $child['HOMEPATH'] = $ProfileRoot.Substring($child['HOMEDRIVE'].Length)
    $child['LOCALAPPDATA'] = $local
    $child['APPDATA'] = Join-Path $ProfileRoot 'roaming'
    $child['CARGO_HOME'] = $cargo
    $child['TEMP'] = Join-Path $ProfileRoot 'temp'
    $child['TMP'] = $child['TEMP']
    $child['TMPDIR'] = $child['TEMP']
    foreach ($key in @('npm_config_cache', 'npm_config_cache_dir', 'PNPM_HOME', 'PNPM_CACHE_DIR',
            'PNPM_STORE_DIR', 'PIP_CACHE_DIR', 'UV_CACHE_DIR', 'GOCACHE', 'GOPATH', 'GOMODCACHE',
            'XDG_CACHE_HOME', 'CARGO_TARGET_DIR')) {
        $null = $child.Remove($key)
    }
    [IO.Directory]::CreateDirectory($child['APPDATA']) | Out-Null
    [IO.Directory]::CreateDirectory($child['TEMP']) | Out-Null

    $targets = @{
        'clean-071' = Join-Path $cargo 'registry\cache\index.crates.io-example\sample-1.0.0.crate'
        'clean-085' = Join-Path $local ('npm-cache\_cacache\content-v2\sha512\ab\cd\' + 'a' * 124)
        'clean-086' = Join-Path $local ('pip\Cache\http-v2\a\b\c\d\e\abcde' + 'f' * 51 + '.body')
        'clean-095' = Join-Path $local 'pnpm-cache\v11\metadata-full\registry.npmjs.org\@scope\foo.jsonl'
        'clean-096' = Join-Path $local ('pip\Cache\wheels\ab\cd\ef\' + 'a' * 50 + '\demo-1.0-py3-none-any.whl')
        'clean-097' = Join-Path $local ('go-build\ab\ab' + '1' * 62 + '-d')
    }
    $protected = @(
        Join-Path $local 'npm-cache\_npx\example\node_modules\demo\index.js'
        Join-Path $local 'pnpm-cache\v11\metadata\private.example\foo.jsonl'
        Join-Path $local 'pnpm-cache\v11\metadata\registry.npmjs.org\foo.lock.jsonl'
        Join-Path $local 'pnpm\store\v11\files\foo.jsonl'
        Join-Path $local 'uv\cache\archive-v0\keep.bin'
        Join-Path $ProfileRoot 'project\package.json'
        Join-Path $ProfileRoot 'project\node_modules\demo\index.js'
        Join-Path $cargo 'bin\tool.exe'
    )
    $recent = Join-Path $cargo 'registry\cache\index.crates.io-example\sample-2.0.0.crate'
    $contents = @{ $recent = 'recent download' }
    foreach ($id in $targets.Keys) { $contents[$targets[$id]] = $id }
    foreach ($path in $protected) { $contents[$path] = 'keep this file' }
    $old = [DateTime]::UtcNow.AddDays(-30)
    foreach ($path in $contents.Keys) {
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path)) | Out-Null
        [IO.File]::WriteAllText($path, $contents[$path])
        if ($path -ne $recent) { [IO.File]::SetLastWriteTimeUtc($path, $old) }
    }
    return @{ targets = $targets; contents = $contents }
}

function Test-DeveloperClients([string] $Cli, [Diagnostics.ProcessStartInfo] $Desktop, [hashtable] $Fixture) {
    $child = [Diagnostics.ProcessStartInfo]::new($Cli)
    $child.WorkingDirectory = $Desktop.WorkingDirectory
    $child.UseShellExecute = $false
    $child.CreateNoWindow = $true
    $child.RedirectStandardInput = $true
    $child.RedirectStandardOutput = $true
    $child.Environment.Clear()
    foreach ($entry in $Desktop.Environment.GetEnumerator()) { $child.Environment[$entry.Key] = $entry.Value }

    foreach ($command in @('scan --developer --json', 'mcp')) {
        $child.Arguments = $command
        $client = [Diagnostics.Process]::Start($child)
        try {
            $output = $client.StandardOutput.ReadToEndAsync()
            if ($command -eq 'mcp') {
                $client.StandardInput.WriteLine('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"dismnext_scan_cleanup","arguments":{"scope":"developer"}}}')
            }
            $client.StandardInput.Close()
            if (!$client.WaitForExit(30000) -or $client.ExitCode -ne 0) { throw "Developer scan failed for $command." }
            $response = $output.GetAwaiter().GetResult() | ConvertFrom-Json
            $rules = if ($command -eq 'mcp') {
                ($response.result.content[0].text | ConvertFrom-Json).rules
            } else { $response }
            if ($rules.Count -ne $Fixture.targets.Count) { throw "Unexpected developer rule count for $command." }
            foreach ($rule in $rules) {
                if ($rule.cleanable_count -ne 1 -or $rule.preview_files[0].path -ne $Fixture.targets[$rule.id]) {
                    throw "Unexpected developer candidate for $command and $($rule.id)."
                }
            }
        } finally {
            if (!$client.HasExited) { Stop-Process -InputObject $client }
            $client.Dispose()
        }
    }
    Write-Output 'CLI and MCP developer scans matched the isolated fixtures.'
}
