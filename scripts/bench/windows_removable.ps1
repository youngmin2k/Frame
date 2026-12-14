[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^[A-Za-z]$')]
    [string]$DriveLetter,
    [Parameter(Mandatory)]
    [ValidateSet('writing', 'staged')]
    [string]$Phase
)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -eq 'true') { throw 'This test requires manual access to a spare NTFS USB drive.' }
$frameVolumeRoot = '{0}:\' -f $DriveLetter.ToUpperInvariant()

function Get-FrameUsbFixtureDisk {
    $partition = Get-Partition -DriveLetter $DriveLetter
    $disk = Get-Disk -Number $partition.DiskNumber
    $volume = Get-Volume -DriveLetter $DriveLetter
    if ($disk.BusType -ne 'USB' -or $disk.IsBoot -or $disk.IsSystem -or
        -not $disk.UniqueId -or $volume.FileSystem -ne 'NTFS' -or -not $volume.UniqueId) {
        throw 'Choose a spare NTFS USB disk with a stable identity and a drive letter.'
    }
    $dataPartitions = @(Get-Partition -DiskNumber $disk.Number | Where-Object { $_.Type -ne 'Reserved' })
    if ($dataPartitions.Count -ne 1 -or @(Get-Disk | Where-Object UniqueId -EQ $disk.UniqueId).Count -ne 1) {
        throw 'The fixture requires one data partition and a unique USB disk identity.'
    }
    if (Get-ChildItem -LiteralPath $frameVolumeRoot -Force |
        Where-Object { $_.Name -notin @('System Volume Information', '$RECYCLE.BIN') }) {
        throw 'Use a spare NTFS USB drive with no files. This test disconnects it during a write.'
    }
    [pscustomobject]@{ DiskId = $disk.UniqueId; DiskNumber = $disk.Number; VolumeId = $volume.UniqueId }
}

$frameIdentity = Get-FrameUsbFixtureDisk
$frameTempRoot = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path
$frameTempDrive = [IO.Path]::GetPathRoot($frameTempRoot)
if ($frameTempDrive -notmatch '^[A-Za-z]:\\$' -or
    (Get-Partition -DriveLetter ($frameTempDrive[0])).DiskNumber -eq $frameIdentity.DiskNumber) {
    throw 'The temporary folder for Recovery must be on a separate local disk.'
}

# Detect a redirected TEMP path before putting Recovery there.
for ($frameParent = Get-Item -LiteralPath $frameTempRoot; $frameParent; $frameParent = $frameParent.Parent) {
    if ($frameParent.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
        throw 'Use a local temporary folder without a junction or mount point for the QA profile.'
    }
}

$frameCargo = (Get-Command cargo.exe).Source
& $frameCargo test --locked --manifest-path src-tauri/Cargo.toml --no-run
if ($LASTEXITCODE -ne 0) { throw 'Building the volume test failed.' }
$frameReadyDisk = Get-FrameUsbFixtureDisk
if ($frameReadyDisk.DiskId -cne $frameIdentity.DiskId -or $frameReadyDisk.VolumeId -cne $frameIdentity.VolumeId) {
    throw 'The USB volume changed during the build.'
}

$frameId = [Guid]::NewGuid().ToString('N')
$frameWork = New-Item -Path (Join-Path $frameTempRoot "frame-usb-$frameId") -ItemType Directory
$frameFixture = New-Item -Path (Join-Path $frameVolumeRoot "Frame-Volume-QA-$frameId") -ItemType Directory
$frameMarker = Join-Path $frameFixture.FullName 'fixture-id'
$frameStdout = Join-Path $frameWork.FullName 'volume-stdout.log'
$frameStderr = Join-Path $frameWork.FullName 'volume-stderr.log'
$frameChild = $null

function Wait-FrameSignal([string]$waitingFor, [scriptblock]$condition) {
    $deadline = [DateTime]::UtcNow.AddSeconds(120)
    while (-not (& $condition)) {
        if ($frameChild.HasExited) { throw "The worker exited while waiting for $waitingFor." }
        if ([DateTime]::UtcNow -gt $deadline) { throw "Timed out waiting for $waitingFor." }
        Start-Sleep -Milliseconds 300
    }
}

function Write-FrameSignal([string]$name) {
    [IO.File]::WriteAllText((Join-Path $frameWork.FullName $name), $frameId)
}

Write-Output "Logs: $($frameWork.FullName)"
try {
    Write-FrameSignal 'fixture-id'
    [IO.File]::WriteAllText($frameMarker, $frameId)
    $frameChild = Start-Process -FilePath $frameCargo -ArgumentList @(
        'test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml',
        'detached_usb_preserves_board_and_recovers_edits', '--', '--ignored', '--nocapture'
    ) -Environment @{
        FRAME_TEST_VOLUME_QA = $frameWork.FullName
        FRAME_TEST_VOLUME_ROOT = $frameVolumeRoot
        FRAME_TEST_VOLUME_PHASE = $Phase
    } -WindowStyle Hidden -RedirectStandardOutput $frameStdout -RedirectStandardError $frameStderr -PassThru
    Wait-FrameSignal 'the save checkpoint' { Test-Path -LiteralPath (Join-Path $frameWork.FullName 'interruption-ready') -PathType Leaf }
    Write-Host "Unplug the test USB disk at $frameVolumeRoot now. Keep it disconnected until the reconnect prompt."
    Wait-FrameSignal 'physical USB disconnection' {
        -not (Test-Path -LiteralPath $frameVolumeRoot) -and
        -not (Get-Disk | Where-Object UniqueId -CEQ $frameIdentity.DiskId)
    }
    Write-FrameSignal 'volume-offline'
    Wait-FrameSignal 'the local Recovery copy' { Test-Path -LiteralPath (Join-Path $frameWork.FullName 'local-copy-ready') -PathType Leaf }
    Write-Host "Reconnect the same USB disk at $frameVolumeRoot now."
    Wait-FrameSignal 'the original USB volume and fixture' {
        if (-not (Test-Path -LiteralPath $frameVolumeRoot)) { return $false }
        $partition = Get-Partition -DriveLetter $DriveLetter
        $disk = Get-Disk -Number $partition.DiskNumber
        $volume = Get-Volume -DriveLetter $DriveLetter
        if ($disk.BusType -ne 'USB' -or $disk.UniqueId -cne $frameIdentity.DiskId -or
            $volume.UniqueId -cne $frameIdentity.VolumeId -or
            [IO.File]::ReadAllText($frameMarker) -cne $frameId) {
            throw 'The drive letter no longer points to the original USB fixture.'
        }
        return $true
    }
    Write-FrameSignal 'volume-online'
    if (-not $frameChild.WaitForExit(75000)) { throw 'The worker did not finish after reconnection.' }
    if ($frameChild.ExitCode -ne 0) { throw "USB QA failed with exit code $($frameChild.ExitCode)." }
    $frameFixture = Get-Item -LiteralPath $frameFixture.FullName
    if ($frameFixture.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or
        (Split-Path -Parent $frameFixture.FullName) -ine $frameVolumeRoot -or
        $frameFixture.Name -cne "Frame-Volume-QA-$frameId") {
        throw 'The fixture directory changed before cleanup.'
    }
    $frameGenerated = @(Get-ChildItem -LiteralPath $frameFixture.FullName -Force)
    if ($frameGenerated.Count -ne 2 -or ($frameGenerated | Where-Object {
        $_.PSIsContainer -or $_.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or
        $_.Name -cnotin @('board.frame', 'fixture-id')
    })) { throw "Unexpected fixture content. The test files remain at $($frameFixture.FullName)." }
    foreach ($frameFile in $frameGenerated) {
        Remove-Item -LiteralPath $frameFile.FullName
    }
    [IO.Directory]::Delete($frameFixture.FullName)
    Write-Output "USB QA passed ($Phase). The synthetic fixture was removed."
} finally {
    if ($frameChild -and -not $frameChild.HasExited) { $frameChild.Kill($true) }
    if (Test-Path -LiteralPath $frameStdout) { Get-Content -LiteralPath $frameStdout }
    if (Test-Path -LiteralPath $frameStderr) { Get-Content -LiteralPath $frameStderr }
}
