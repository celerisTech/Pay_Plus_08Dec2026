param(
    [Parameter(Mandatory = $true)][string]$Ip,
    [Parameter(Mandatory = $true)][int]$Port,
    [int]$CommKey = 0,
    [switch]$InfoOnly
)

# Read-only device inspection through the official zkemkeeper.dll COM SDK.
# Used by Find Device when the pure-TCP path cannot talk to a device.
# Never clears or writes anything on the device; passwords are reported as
# present/absent only.

$ErrorActionPreference = "Stop"
$m = 1

function Write-Result($obj) {
    Write-Output ($obj | ConvertTo-Json -Depth 6 -Compress)
}

# Initialize zkemkeeper.dll via Registration-Free COM (primary) or Registered COM (fallback)
$initHelperPath = Join-Path $PSScriptRoot "init-zkemkeeper.ps1"
if (-not (Test-Path $initHelperPath)) {
    Write-Result @{ success = $false; message = "SDK initializer script not found at '$initHelperPath'" }
    exit 0
}
. $initHelperPath

$sdkInit = Initialize-ZkemkeeperSdk -LocalSdkDir (Join-Path $PSScriptRoot "sdk")
if (-not $sdkInit.success) {
    Write-Result @{ success = $false; message = $sdkInit.message }
    exit 0
}
$zk = $sdkInit.zk
$sdkDir = $sdkInit.sdkDir
$sdkActCtx = $sdkInit.actCtx

$users = New-Object System.Collections.ArrayList
$logs = New-Object System.Collections.ArrayList
$device = @{}

try {
    if ($CommKey -ne 0) {
        try { $zk.SetCommPassword($CommKey) | Out-Null } catch { }
    }

    if (-not $zk.Connect_Net($Ip, $Port)) {
        $errorCode = 0
        try { $zk.GetLastError([ref]$errorCode) | Out-Null } catch { }
        Write-Result @{ success = $false; message = "Connect_Net failed for $Ip`:$Port (GetLastError=$errorCode)" }
        exit 0
    }

    $s = ""; if ($zk.GetSerialNumber($m, [ref]$s)) { $device.serialNumber = $s }
    $s = ""; if ($zk.GetFirmwareVersion($m, [ref]$s)) { $device.firmware = $s }
    $s = ""; if ($zk.GetProductCode($m, [ref]$s)) { $device.model = $s }
    $s = ""; if ($zk.GetDeviceMAC($m, [ref]$s)) { $device.mac = $s }
    $s = ""; if ($zk.GetPlatform($m, [ref]$s)) { $device.platform = $s }

    # GetDeviceStatus indexes: 2 users, 3 fingerprints, 6 att logs, 7 fp capacity,
    # 8 user capacity, 9 log capacity, 21 faces, 22 face capacity
    foreach ($k in 2, 3, 6, 7, 8, 9, 21, 22) {
        $v = 0
        try { if ($zk.GetDeviceStatus($m, $k, [ref]$v)) { $device["s$k"] = $v } } catch { }
    }

    $y = 0; $mo = 0; $d = 0; $h = 0; $mi = 0; $se = 0
    try {
        if ($zk.GetDeviceTime($m, [ref]$y, [ref]$mo, [ref]$d, [ref]$h, [ref]$mi, [ref]$se)) {
            $device.deviceTime = ("{0:D4}-{1:D2}-{2:D2} {3:D2}:{4:D2}:{5:D2}" -f $y, $mo, $d, $h, $mi, $se)
        }
    } catch { }

    if (-not $InfoOnly) {
        try { $zk.EnableDevice($m, $false) | Out-Null } catch { }

        $zk.ReadAllTemplate($m) | Out-Null
        if ($zk.ReadAllUserID($m)) {
            $enroll = ""; $name = ""; $password = ""; $privilege = 0; $enabled = $false
            while ($zk.SSR_GetAllUserInfo($m, [ref]$enroll, [ref]$name, [ref]$password, [ref]$privilege, [ref]$enabled)) {
                $card = ""
                try { $zk.GetStrCardNumber([ref]$card) | Out-Null } catch { }
                $fp = 0
                for ($f = 0; $f -lt 10; $f++) {
                    $tmp = ""; $len = 0
                    try { if ($zk.SSR_GetUserTmpStr($m, $enroll, $f, [ref]$tmp, [ref]$len)) { $fp++ } } catch { }
                }
                $face = ""; $faceLen = 0; $hasFace = $false
                try { $hasFace = [bool]$zk.GetUserFaceStr($m, $enroll, 50, [ref]$face, [ref]$faceLen) } catch { }
                [void]$users.Add(@{
                    userId      = $enroll
                    name        = $name
                    hasPassword = ($password.Length -gt 0)
                    privilege   = $privilege
                    enabled     = $enabled
                    cardNo      = $card
                    fingerprints = $fp
                    hasFace     = $hasFace
                })
            }
        }

        if ($zk.ReadGeneralLogData($m)) {
            $enroll = ""; $verifyMode = 0; $inOutMode = 0
            $year = 0; $month = 0; $day = 0; $hour = 0; $minute = 0; $second = 0; $workCode = 0
            while ($zk.SSR_GetGeneralLogData($m, [ref]$enroll, [ref]$verifyMode, [ref]$inOutMode, [ref]$year, [ref]$month, [ref]$day, [ref]$hour, [ref]$minute, [ref]$second, [ref]$workCode)) {
                $recordTime = "{0:D4}-{1:D2}-{2:D2} {3:D2}:{4:D2}:{5:D2}" -f $year, $month, $day, $hour, $minute, $second
                [void]$logs.Add(@{
                    userId   = $enroll
                    time     = $recordTime
                    verify   = $verifyMode
                    punch    = $inOutMode
                    workCode = $workCode
                })
            }
        }

        # Older (non-SSR) firmware only answers the legacy call that fetch-attendance.ps1 uses.
        if ($logs.Count -eq 0 -and $zk.ReadGeneralLogData($m)) {
            $enroll = ""; $verifyMode = 0; $inOutMode = 0
            $year = 0; $month = 0; $day = 0; $hour = 0; $minute = 0; $second = 0; $workCode = 0
            while ($zk.GetGeneralLogData($m, [ref]$enroll, [ref]$verifyMode, [ref]$inOutMode, [ref]$year, [ref]$month, [ref]$day, [ref]$hour, [ref]$minute, [ref]$second, [ref]$workCode)) {
                $recordTime = "{0:D4}-{1:D2}-{2:D2} {3:D2}:{4:D2}:{5:D2}" -f $year, $month, $day, $hour, $minute, $second
                [void]$logs.Add(@{
                    userId   = $enroll
                    time     = $recordTime
                    verify   = $verifyMode
                    punch    = $inOutMode
                    workCode = $workCode
                })
            }
        }

        try { $zk.EnableDevice($m, $true) | Out-Null } catch { }
    }

    Write-Result @{
        success = $true
        message = "OK"
        device  = $device
        users   = @($users.ToArray())
        logs    = @($logs.ToArray())
    }
} catch {
    try { $zk.EnableDevice($m, $true) | Out-Null } catch { }
    Write-Result @{ success = $false; message = $_.Exception.Message }
} finally {
    try { $zk.Disconnect() | Out-Null } catch { }
}
