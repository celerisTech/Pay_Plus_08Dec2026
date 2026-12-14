param(
    [Parameter(Mandatory = $true)][string]$Ip,
    [Parameter(Mandatory = $false)][int]$Port = 4370,
    [Parameter(Mandatory = $false)][int]$CommKey = 0,
    [Parameter(Mandatory = $true)][string]$Date, # Format: YYYY-MM-DD
    [Parameter(Mandatory = $false)][string]$StartTime = "00:00:00",
    [Parameter(Mandatory = $false)][string]$EndTime = "23:59:59",
    [Parameter(Mandatory = $false)][int]$TimeoutSec = 30,
    [switch]$CompareWithPullAll
)

$ErrorActionPreference = "Stop"
$machineNumber = 1

function Write-Result($obj) {
    Write-Output ($obj | ConvertTo-Json -Depth 6 -Compress)
}

# Initialize zkemkeeper.dll via Registration-Free COM (primary) or Registered COM (fallback)
$initHelperPath = Join-Path $PSScriptRoot "..\zkemkeeper-bridge\init-zkemkeeper.ps1"
if (-not (Test-Path $initHelperPath)) {
    Write-Result @{ success = $false; message = "SDK initializer script not found at '$initHelperPath'" }
    exit 0
}
. $initHelperPath

$sdkInit = Initialize-ZkemkeeperSdk -LocalSdkDir (Join-Path $PSScriptRoot "..\zkemkeeper-bridge\sdk")
if (-not $sdkInit.success) {
    Write-Result @{ success = $false; message = $sdkInit.message }
    exit 0
}
$zk = $sdkInit.zk
$sdkDir = $sdkInit.sdkDir
$sdkActCtx = $sdkInit.actCtx

# Format start and end date-time strings strictly as "YYYY-MM-DD HH:mm:ss"
$cleanDate = $Date.Trim().Substring(0, 10)
$sTime = "$cleanDate $StartTime"
$eTime = "$cleanDate $EndTime"

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$dateRangeLogs = New-Object System.Collections.ArrayList

try {
    if ($CommKey -ne 0) {
        try { $zk.SetCommPassword($CommKey) | Out-Null } catch { }
    }

    # Set connection timeout if supported
    try { $zk.SetCommuTimeOut($TimeoutSec * 1000) | Out-Null } catch { }

    $connected = $zk.Connect_Net($Ip, $Port)
    if (-not $connected) {
        $errorCode = 0
        try { $zk.GetLastError([ref]$errorCode) | Out-Null } catch { }
        Write-Result @{ 
            success = $false; 
            message = "Connect_Net failed for $Ip`:$Port (ErrorCode=$errorCode)";
            ip = $Ip;
            port = $Port;
            date = $cleanDate;
        }
        exit 0
    }

    $connectTimeMs = $sw.ElapsedMilliseconds

    # Disable device while reading
    try { $zk.EnableDevice($machineNumber, $false) | Out-Null } catch { }

    # METHOD: ReadTimeGLogData (Pull ONLY date range directly from device)
    $fetchSw = [System.Diagnostics.Stopwatch]::StartNew()
    $readSuccess = $zk.ReadTimeGLogData($machineNumber, $sTime, $eTime)
    $fetchBufferMs = $fetchSw.ElapsedMilliseconds

    if ($readSuccess) {
        $enrollNumber = ""; $verifyMode = 0; $inOutMode = 0
        $year = 0; $month = 0; $day = 0; $hour = 0; $minute = 0; $second = 0; $workCode = 0
        $hasSsr = $false

        try {
            while ($zk.SSR_GetGeneralLogData($machineNumber, [ref]$enrollNumber, [ref]$verifyMode, [ref]$inOutMode, [ref]$year, [ref]$month, [ref]$day, [ref]$hour, [ref]$minute, [ref]$second, [ref]$workCode)) {
                $hasSsr = $true
                $recordTime = "{0:D4}-{1:D2}-{2:D2} {3:D2}:{4:D2}:{5:D2}" -f $year, $month, $day, $hour, $minute, $second
                [void]$dateRangeLogs.Add(@{
                    enrollNumber = $enrollNumber
                    recordTime   = $recordTime
                    inOutMode    = [int]$inOutMode
                    verifyMode   = [int]$verifyMode
                    workCode     = [int]$workCode
                })
            }
        } catch { }

        if (-not $hasSsr) {
            $dwEnrollNumber = 0
            while ($zk.GetGeneralLogData($machineNumber, [ref]$dwEnrollNumber, [ref]$verifyMode, [ref]$inOutMode, [ref]$year, [ref]$month, [ref]$day, [ref]$hour, [ref]$minute, [ref]$second, [ref]$workCode)) {
                $recordTime = "{0:D4}-{1:D2}-{2:D2} {3:D2}:{4:D2}:{5:D2}" -f $year, $month, $day, $hour, $minute, $second
                [void]$dateRangeLogs.Add(@{
                    enrollNumber = [string]$dwEnrollNumber
                    recordTime   = $recordTime
                    inOutMode    = [int]$inOutMode
                    verifyMode   = [int]$verifyMode
                    workCode     = [int]$workCode
                })
            }
        }
    } else {
        $lastError = 0
        try { $zk.GetLastError([ref]$lastError) | Out-Null } catch { }
        # Error code 0 usually means no records found in this time range
    }
    $totalReadTimeMs = $fetchSw.ElapsedMilliseconds

    # Optional Benchmark: Compare against "Pull All (ReadGeneralLogData) then filter"
    $pullAllStats = $null
    if ($CompareWithPullAll) {
        $allSw = [System.Diagnostics.Stopwatch]::StartNew()
        $allLogs = New-Object System.Collections.ArrayList
        if ($zk.ReadGeneralLogData($machineNumber)) {
            $enrollNumber = ""; $verifyMode = 0; $inOutMode = 0
            $year = 0; $month = 0; $day = 0; $hour = 0; $minute = 0; $second = 0; $workCode = 0
            while ($zk.SSR_GetGeneralLogData($machineNumber, [ref]$enrollNumber, [ref]$verifyMode, [ref]$inOutMode, [ref]$year, [ref]$month, [ref]$day, [ref]$hour, [ref]$minute, [ref]$second, [ref]$workCode)) {
                $recordTime = "{0:D4}-{1:D2}-{2:D2} {3:D2}:{4:D2}:{5:D2}" -f $year, $month, $day, $hour, $minute, $second
                [void]$allLogs.Add(@{
                    enrollNumber = $enrollNumber
                    recordTime   = $recordTime
                    inOutMode    = [int]$inOutMode
                    verifyMode   = [int]$verifyMode
                    workCode     = [int]$workCode
                })
            }
        }
        $allReadMs = $allSw.ElapsedMilliseconds

        # Local filter
        $filterSw = [System.Diagnostics.Stopwatch]::StartNew()
        $filteredFromAll = $allLogs | Where-Object { $_.recordTime -ge $sTime -and $_.recordTime -le $eTime }
        $localFilterMs = $filterSw.ElapsedMilliseconds

        $pullAllStats = @{
            totalRecordsOnDevice = $allLogs.Count
            recordsForDate       = @($filteredFromAll).Count
            timeToPullAllMs      = $allReadMs
            timeToFilterMs       = $localFilterMs
            totalTimeMs          = ($allReadMs + $localFilterMs)
        }
    }

    try { $zk.EnableDevice($machineNumber, $true) | Out-Null } catch { }

    $totalDurationMs = $sw.ElapsedMilliseconds

    Write-Result @{
        success            = $true
        message            = "OK"
        methodUsed         = "ReadTimeGLogData"
        date               = $cleanDate
        startTime          = $sTime
        endTime            = $eTime
        connectTimeMs      = $connectTimeMs
        fetchTimeMs        = $totalReadTimeMs
        totalDurationMs    = $totalDurationMs
        recordsFetched     = $dateRangeLogs.Count
        first5Records      = @($dateRangeLogs | Select-Object -First 5)
        comparisonPullAll  = $pullAllStats
    }

} catch {
    Write-Result @{
        success = $false
        message = $_.Exception.Message
    }
} finally {
    try { $zk.Disconnect() | Out-Null } catch { }
}

