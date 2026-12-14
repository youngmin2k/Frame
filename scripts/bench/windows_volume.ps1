[CmdletBinding()]
param(
    [ValidateSet('writing', 'staged')]
    [string]$Phase = 'staged'
)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Run the volume test on a disposable GitHub-hosted Windows runner.'
}

$frameId = [Guid]::NewGuid().ToString('N')
$frameTemp = (Resolve-Path -LiteralPath $env:RUNNER_TEMP).Path
$frameWork = New-Item -Path (Join-Path $frameTemp "frame-vhd-$frameId") -ItemType Directory
$frameVhd = Join-Path $frameWork.FullName 'fixture.vhdx'
$frameScript = Join-Path $frameWork.FullName 'create.txt'
$frameStdout = Join-Path $frameWork.FullName 'volume-stdout.log'
$frameStderr = Join-Path $frameWork.FullName 'volume-stderr.log'
$frameExistingDisks = @((Get-Disk).Number)
$frameChild = $null

function Get-FrameTestDisk {
    $found = @(Get-DiskImage -ImagePath $frameVhd | Get-Disk)
    if ($found.Count -ne 1 -or $found[0].Number -in $frameExistingDisks -or
        $found[0].IsBoot -or $found[0].IsSystem -or $found[0].Size -ne 128MB) {
        throw 'The mounted image did not identify one new disposable disk.'
    }
    return $found[0]
}

function Wait-FrameMarker([string]$name) {
    $marker = Join-Path $frameWork.FullName $name
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    while (-not (Test-Path -LiteralPath $marker -PathType Leaf)) {
        if ($frameChild.HasExited) { throw "The test exited before $name." }
        if ([DateTime]::UtcNow -gt $deadline) { throw "The test did not signal $name." }
        Start-Sleep -Milliseconds 50
    }
}

function Write-FrameMarker([string]$name) {
    [IO.File]::WriteAllText((Join-Path $frameWork.FullName $name), $frameId)
}

cargo test --locked --manifest-path src-tauri/Cargo.toml --no-run
if ($LASTEXITCODE -ne 0) { throw 'Building the volume test failed.' }

try {
    [IO.File]::WriteAllText($frameScript, ('create vdisk file="{0}" maximum=128 type=expandable' -f $frameVhd))
    diskpart.exe /s $frameScript
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $frameVhd -PathType Leaf)) {
        throw 'Could not create the new test image.'
    }
    Mount-DiskImage -ImagePath $frameVhd -Access ReadWrite -NoDriveLetter
    $disk = Get-FrameTestDisk
    if ($disk.PartitionStyle -ne 'RAW') { throw 'The test image must be empty.' }
    Initialize-Disk -InputObject $disk -PartitionStyle GPT -Confirm:$false
    $partition = New-Partition -InputObject (Get-FrameTestDisk) -UseMaximumSize -AssignDriveLetter
    if ($partition.DiskNumber -ne $disk.Number -or $partition.DriveLetter -notmatch '^[D-Z]$') {
        throw 'Windows did not assign a drive letter to the test partition.'
    }
    Format-Volume -Partition $partition -FileSystem NTFS -NewFileSystemLabel 'Frame volume QA' -Confirm:$false
    $frameVolume = '{0}:\' -f $partition.DriveLetter
    $frameFixture = New-Item -Path (Join-Path $frameVolume "Frame-Volume-QA-$frameId") -ItemType Directory
    Write-FrameMarker 'fixture-id'
    [IO.File]::WriteAllText((Join-Path $frameFixture.FullName 'fixture-id'), $frameId)
    $env:FRAME_TEST_VOLUME_QA = $frameWork.FullName
    $env:FRAME_TEST_VOLUME_ROOT = $frameVolume
    $env:FRAME_TEST_VOLUME_PHASE = $Phase
    $frameChild = Start-Process -FilePath (Get-Command cargo.exe).Source -ArgumentList @(
        'test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml',
        'detached_vhd_preserves_board_and_recovers_edits', '--', '--ignored', '--nocapture'
    ) -WindowStyle Hidden -RedirectStandardOutput $frameStdout -RedirectStandardError $frameStderr -PassThru
    Wait-FrameMarker 'interruption-ready'
    $detached = $true
    try {
        Dismount-DiskImage -ImagePath $frameVhd
    } catch {
        Write-Output "Detach refused while the staging file was open. Taking only the test disk offline. $_"
        Set-Disk -InputObject (Get-FrameTestDisk) -IsOffline $true
        $detached = $false
    }
    if ((Test-Path -LiteralPath $frameVolume) -or ($detached -and (Get-DiskImage -ImagePath $frameVhd).Attached)) {
        throw 'The VHD volume is still accessible.'
    }
    Write-Output "VHD stopped responding to filesystem operations. Detached: $detached"
    Write-FrameMarker 'volume-offline'
    Wait-FrameMarker 'local-copy-ready'
    if ($detached) {
        Mount-DiskImage -ImagePath $frameVhd -Access ReadWrite -NoDriveLetter
    } else {
        Set-Disk -InputObject (Get-FrameTestDisk) -IsOffline $false
    }
    $connection = Get-FrameTestDisk
    $connectedPartition = Get-Partition -DiskNumber $connection.Number -PartitionNumber $partition.PartitionNumber
    if ($connectedPartition.Guid -ne $partition.Guid) { throw 'The reconnected partition changed identity.' }
    if ($connectedPartition.DriveLetter -ne $partition.DriveLetter) {
        if (Test-Path -LiteralPath $frameVolume) { throw 'The prior drive letter is already in use.' }
        Set-Partition -InputObject $connectedPartition -NewDriveLetter $partition.DriveLetter
    }
    if ([IO.File]::ReadAllText((Join-Path $frameFixture.FullName 'fixture-id')) -cne $frameId) {
        throw 'The drive letter does not point to the test image.'
    }
    Write-FrameMarker 'volume-online'
    if (-not $frameChild.WaitForExit(75000)) { throw 'The test did not finish after reconnecting.' }
    if ($frameChild.ExitCode -ne 0) { throw "Volume QA failed with exit code $($frameChild.ExitCode)." }
} finally {
    if ($frameChild -and -not $frameChild.HasExited) { $frameChild.Kill($true) }
    if (Test-Path -LiteralPath $frameStdout) { Get-Content -LiteralPath $frameStdout }
    if (Test-Path -LiteralPath $frameStderr) { Get-Content -LiteralPath $frameStderr }
    if ((Test-Path -LiteralPath $frameVhd) -and (Get-DiskImage -ImagePath $frameVhd).Attached) {
        Dismount-DiskImage -ImagePath $frameVhd
    }
}
