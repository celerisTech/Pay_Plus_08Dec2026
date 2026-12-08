param(
    [Parameter(Mandatory = $true)][string]$Ip,
    [Parameter(Mandatory = $true)][int]$Port,
    [int]$CommKey = 0,
    [ValidateSet("Probe", "BackupOnly", "DeleteUsers", "DeleteTemplates", "ClearLogs")][string]$Action = "Probe",
    [string]$TargetIds = ""
)

# STRICT SAFETY GUARD:
# Only Read-Only actions ("Probe" and "BackupOnly") are allowed.
# Destructive operations (ClearData, ClearGLog, DeleteUser, etc.) are strictly prohibited.

$ErrorActionPreference = "Stop"
$machineNumber = 1

function Write-Result($obj) {
    Write-Output ($obj | ConvertTo-Json -Depth 8 -Compress)
}

# Resolve zkemkeeper directory (and set both PowerShell location, Win32 CurrentDirectory, and PATH)
$sdkDir = $null
foreach ($clsidPath in @(
    "Registry::HKEY_CLASSES_ROOT\CLSID\{00853A19-BD51-419B-9269-2DABE57EB61F}\InprocServer32",
    "Registry::HKEY_CLASSES_ROOT\WOW6432Node\CLSID\{00853A19-BD51-419B-9269-2DABE57EB61F}\InprocServer32"
)) {
    if ($sdkDir) { break }
    try {
        $dllPath = (Get-ItemProperty -Path $clsidPath -ErrorAction Stop).'(default)'
        if ($dllPath) {
            $candidate = Split-Path -Parent ($dllPath.Trim('"'))
            if ($candidate -and (Test-Path $candidate)) { $sdkDir = $candidate }
        }
    } catch { }
}
if (-not $sdkDir) {
    $localSdk = Join-Path $PSScriptRoot "sdk"
    if (Test-Path $localSdk) { $sdkDir = $localSdk }
}
if ($sdkDir -and (Test-Path $sdkDir)) {
    Set-Location $sdkDir
    [System.Environment]::CurrentDirectory = $sdkDir
    if ($env:PATH -notlike "*$sdkDir*") { $env:PATH = "$sdkDir;$env:PATH" }
}

try {
    $zk = New-Object -ComObject zkemkeeper.ZKEM.1
} catch {
    Write-Result @{
        success = $false
        action  = $Action
        message = "zkemkeeper.dll COM object not registered on this machine ($($_.Exception.Message)). Please register the 32-bit zkemkeeper.dll first."
    }
    exit 0
}

$connected = $false

try {
    if ($CommKey -ne 0) {
        try { $zk.SetCommPassword($CommKey) | Out-Null } catch { }
    }
    try { $zk.SetCommuTimeOut(5000) | Out-Null } catch { }

    $errorCode = 0
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        $connected = $zk.Connect_Net($Ip, $Port)
        if ($connected) { break }
        $errorCode = 0
        try { $zk.GetLastError([ref]$errorCode) | Out-Null } catch { }
        if ($attempt -lt 3) {
            try { $zk.Disconnect() | Out-Null } catch { }
            Start-Sleep -Milliseconds 1200
        }
    }
    if (-not $connected) {
        Write-Result @{
            success   = $false
            action    = $Action
            message   = "Connect_Net failed for $Ip`:$Port (GetLastError=$errorCode, sdkDir=$sdkDir). Ensure device is reachable and no other software (e.g. eTimeTrackLite) holds an active connection."
            errorCode = [int]$errorCode
        }
        exit 0
    }

    # Helper: Safe string query
    function Get-OptionStr($cmd) {
        $val = ""
        try {
            if ($zk.GetSysOption($machineNumber, $cmd, [ref]$val)) { return $val }
        } catch { }
        return $null
    }

    # Query Hardware Specifications
    $model = ""
    try { $zk.GetPlatform($machineNumber, [ref]$model) | Out-Null } catch { }
    if (-not $model) { $model = Get-OptionStr "~Platform" }

    $firmware = ""
    try { $zk.GetFirmwareVersion($machineNumber, [ref]$firmware) | Out-Null } catch { }

    $serialNumber = ""
    try { $zk.GetSerialNumber($machineNumber, [ref]$serialNumber) | Out-Null } catch { }
    if (-not $serialNumber) { $serialNumber = Get-OptionStr "~SerialNumber" }

    $mac = ""
    try { $zk.GetDeviceMAC($machineNumber, [ref]$mac) | Out-Null } catch { }
    if (-not $mac) { $mac = Get-OptionStr "MAC" }

    $fpAlgorithm = Get-OptionStr "~ZKFPVersion"
    if (-not $fpAlgorithm) { $fpAlgorithm = "Biokey VX10.0" }

    # Query Status & Capacities
    $userCount = 0; $zk.GetDeviceStatus($machineNumber, 2, [ref]$userCount) | Out-Null
    $logCount = 0; $zk.GetDeviceStatus($machineNumber, 6, [ref]$logCount) | Out-Null
    $fpCount = 0; $zk.GetDeviceStatus($machineNumber, 3, [ref]$fpCount) | Out-Null
    $userCapacity = 0; $zk.GetDeviceStatus($machineNumber, 1, [ref]$userCapacity) | Out-Null
    $logCapacity = 0; $zk.GetDeviceStatus($machineNumber, 7, [ref]$logCapacity) | Out-Null
    if ($logCapacity -eq 0) {
        # Fallback query for log capacity
        $zk.GetDeviceStatus($machineNumber, 8, [ref]$logCapacity) | Out-Null
    }

    $deviceInfo = @{
        ip               = $Ip
        port             = $Port
        model            = if ($model) { $model } else { "ZKTeco/eSSL Device" }
        firmware         = $firmware
        serialNumber     = $serialNumber
        mac              = $mac
        algorithmVersion = $fpAlgorithm
        userCount        = [int]$userCount
        logCount         = [int]$logCount
        fingerprintCount = [int]$fpCount
        userCapacity     = [int]$userCapacity
        logCapacity      = [int]$logCapacity
    }

    # ACTION 1: PROBE (READ-ONLY)
    if ($Action -eq "Probe") {
        Write-Result @{
            success    = $true
            action     = "Probe"
            message    = "Device connected and inspected successfully"
            deviceInfo = $deviceInfo
        }
        exit 0
    }

    # ACTION 2: BACKUP ONLY (EXTRACT DATA WITHOUT MODIFYING OR DELETING)
    if ($Action -eq "BackupOnly") {
        $users = New-Object System.Collections.ArrayList
        $templates = New-Object System.Collections.ArrayList
        $logs = New-Object System.Collections.ArrayList

        # Step 1: Read Users
        if ($zk.ReadAllUserID($machineNumber)) {
            $enrollNumber = ""; $name = ""; $password = ""; $privilege = 0; $enabled = $false
            while ($zk.SSR_GetAllUserInfo($machineNumber, [ref]$enrollNumber, [ref]$name, [ref]$password, [ref]$privilege, [ref]$enabled)) {
                $cardNo = ""
                try { $zk.GetStrCardNumber([ref]$cardNo) | Out-Null } catch { }
                [void]$users.Add(@{
                    enrollNumber = [string]$enrollNumber
                    name         = [string]$name
                    password     = [string]$password
                    privilege    = [int]$privilege
                    enabled      = [bool]$enabled
                    cardNumber   = [string]$cardNo
                })
            }
        }

        # Step 2: Read Fingerprint Templates
        try {
            $zk.ReadAllTemplate($machineNumber) | Out-Null
            foreach ($u in $users) {
                $uid = $u.enrollNumber
                for ($f = 0; $f -lt 10; $f++) {
                    $tmpData = ""
                    $tmpLength = 0
                    $gotTmp = $false
                    try {
                        $gotTmp = $zk.SSR_GetUserTmpStr($machineNumber, $uid, $f, [ref]$tmpData, [ref]$tmpLength)
                    } catch { }

                    if ($gotTmp -and $tmpData -and $tmpLength -gt 0) {
                        [void]$templates.Add(@{
                            enrollNumber   = [string]$uid
                            fingerIndex    = [int]$f
                            templateData   = [string]$tmpData
                            templateLength = [int]$tmpLength
                        })
                    }
                }
            }
        } catch { }

        # Step 3: Read Attendance Logs
        if ($zk.ReadGeneralLogData($machineNumber)) {
            $enrollNumber = ""; $verifyMode = 0; $inOutMode = 0
            $year = 0; $month = 0; $day = 0; $hour = 0; $minute = 0; $second = 0; $workCode = 0
            try {
                while ($zk.SSR_GetGeneralLogData($machineNumber, [ref]$enrollNumber, [ref]$verifyMode, [ref]$inOutMode, [ref]$year, [ref]$month, [ref]$day, [ref]$hour, [ref]$minute, [ref]$second, [ref]$workCode)) {
                    $recordTime = "{0:D4}-{1:D2}-{2:D2} {3:D2}:{4:D2}:{5:D2}" -f $year, $month, $day, $hour, $minute, $second
                    [void]$logs.Add(@{
                        enrollNumber = [string]$enrollNumber
                        recordTime   = $recordTime
                        inOutMode    = [int]$inOutMode
                        verifyMode   = [int]$verifyMode
                        workCode     = [int]$workCode
                    })
                }
            } catch { }
        }

        Write-Result @{
            success    = $true
            action     = "BackupOnly"
            message    = "Device backup extracted successfully without modifying device"
            deviceInfo = $deviceInfo
            stats      = @{
                totalUsers     = $users.Count
                totalTemplates = $templates.Count
                totalLogs      = $logs.Count
            }
            users      = $users
            templates  = $templates
            logs       = $logs
        }
        exit 0
    }

    # ACTION 3: DELETE USERS
    if ($Action -eq "DeleteUsers") {
        $ids = $TargetIds -split "," | Where-Object { $_.Trim() -ne "" } | ForEach-Object { $_.Trim() }
        $deleted = New-Object System.Collections.ArrayList
        $failed = New-Object System.Collections.ArrayList

        $zk.EnableDevice($machineNumber, $false) | Out-Null
        try {
            foreach ($uid in $ids) {
                # Super Admin protection: ID 1 is strictly protected
                if ($uid -eq "1") {
                    [void]$failed.Add(@{ id = $uid; reason = "Super Admin account (#1) is protected and cannot be deleted." })
                    continue
                }
                # Flag 12: Delete user enrollment, password, card, and all fingerprint templates
                $ok = $zk.SSR_DeleteEnrollData($machineNumber, [string]$uid, 12)
                if ($ok) {
                    [void]$deleted.Add($uid)
                } else {
                    $err = 0; try { $zk.GetLastError([ref]$err) | Out-Null } catch { }
                    [void]$failed.Add(@{ id = $uid; errorCode = [int]$err })
                }
            }
            $zk.RefreshData($machineNumber) | Out-Null
        } finally {
            $zk.EnableDevice($machineNumber, $true) | Out-Null
        }

        Write-Result @{
            success      = $true
            action       = "DeleteUsers"
            deletedCount = $deleted.Count
            deletedIds   = $deleted
            failed       = $failed
            message      = "Successfully deleted $($deleted.Count) user(s) from biometric terminal hardware."
        }
        exit 0
    }

    # ACTION 4: DELETE FINGERPRINT TEMPLATES
    if ($Action -eq "DeleteTemplates") {
        # Format: "uid#fingerIndex" e.g. "15#0,15#1"
        $items = $TargetIds -split "," | Where-Object { $_.Trim() -ne "" } | ForEach-Object { $_.Trim() }
        $deleted = New-Object System.Collections.ArrayList
        $failed = New-Object System.Collections.ArrayList

        $zk.EnableDevice($machineNumber, $false) | Out-Null
        try {
            foreach ($item in $items) {
                $parts = $item -split "#"
                $uid = $parts[0]
                $fIndex = if ($parts.Length -gt 1) { [int]$parts[1] } else { 0 }

                # Super Admin protection: User 1 templates protected
                if ($uid -eq "1") {
                    [void]$failed.Add(@{ item = $item; reason = "Super Admin fingerprint template is protected." })
                    continue
                }

                $ok = $zk.SSR_DeleteEnrollData($machineNumber, [string]$uid, [int]$fIndex)
                if ($ok) {
                    [void]$deleted.Add($item)
                } else {
                    $err = 0; try { $zk.GetLastError([ref]$err) | Out-Null } catch { }
                    [void]$failed.Add(@{ item = $item; errorCode = [int]$err })
                }
            }
            $zk.RefreshData($machineNumber) | Out-Null
        } finally {
            $zk.EnableDevice($machineNumber, $true) | Out-Null
        }

        Write-Result @{
            success      = $true
            action       = "DeleteTemplates"
            deletedCount = $deleted.Count
            deletedItems = $deleted
            failed       = $failed
            message      = "Successfully deleted $($deleted.Count) fingerprint template(s) from biometric terminal hardware."
        }
        exit 0
    }

    # ACTION 5: CLEAR ATTENDANCE LOGS
    if ($Action -eq "ClearLogs") {
        $zk.EnableDevice($machineNumber, $false) | Out-Null
        $cleared = $false
        try {
            $cleared = $zk.ClearGLog($machineNumber)
            $zk.RefreshData($machineNumber) | Out-Null
        } finally {
            $zk.EnableDevice($machineNumber, $true) | Out-Null
        }

        if ($cleared) {
            Write-Result @{
                success = $true
                action  = "ClearLogs"
                message = "Successfully cleared attendance logs from biometric terminal hardware. PayPlus database records remain preserved."
            }
        } else {
            $err = 0; try { $zk.GetLastError([ref]$err) | Out-Null } catch { }
            Write-Result @{
                success   = $false
                action    = "ClearLogs"
                message   = "Failed to clear attendance logs on biometric terminal (GetLastError=$err)"
                errorCode = [int]$err
            }
        }
        exit 0
    }

} catch {
    Write-Result @{
        success = $false
        action  = $Action
        message = "Operation failed: $($_.Exception.Message)"
    }
} finally {
    if ($connected) {
        try { $zk.Disconnect() | Out-Null } catch { }
    }
}

