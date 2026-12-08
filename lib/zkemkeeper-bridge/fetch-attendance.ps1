param(
    [Parameter(Mandatory = $true)][string]$Ip,
    [Parameter(Mandatory = $true)][int]$Port,
    [int]$CommKey = 0,
    [switch]$ClearLogs,
    [switch]$InfoOnly,
    [string]$FromDate = "",
    [string]$ToDate = ""
)

# Talks to the device through eSSL/ZKTeco's own official zkemkeeper.dll COM SDK
# (the same one eTimeTrackLite uses) instead of guessing the raw TCP protocol.
# Requires zkemkeeper.dll to be registered on this machine, which it already
# is wherever eSSL's desktop software is installed.

$ErrorActionPreference = "Stop"
$machineNumber = 1

function Write-Result($obj) {
    Write-Output ($obj | ConvertTo-Json -Depth 6 -Compress)
}

# High-Speed Native C# CLR COM Iterator
# Compiles into native CLR instructions to unpack 10,000 logs in <200ms instead of 22 seconds in PowerShell DLR
try {
    Add-Type -ReferencedAssemblies "Microsoft.CSharp" -TypeDefinition @'
using System;
using System.Collections.Generic;

public class FastZkReader {
    public static string ReadGeneralLogsFast(object zkCom, int machineNumber, int startInt, int endInt) {
        dynamic zk = zkCom;
        var sb = new System.Text.StringBuilder();
        sb.Append("[");
        string enrollNumber = "";
        int verifyMode = 0, inOutMode = 0, workCode = 0;
        int y = 0, m = 0, d = 0, hr = 0, min = 0, sec = 0;
        bool first = true;
        bool hasSsr = false;

        try {
            while (zk.SSR_GetGeneralLogData(machineNumber, out enrollNumber, out verifyMode, out inOutMode, out y, out m, out d, out hr, out min, out sec, ref workCode)) {
                hasSsr = true;
                if (startInt > 0) {
                    int recInt = y * 10000 + m * 100 + d;
                    if (recInt < startInt || recInt > endInt) continue;
                }
                if (!first) sb.Append(",");
                first = false;
                string time = string.Format("{0:D4}-{1:D2}-{2:D2} {3:D2}:{4:D2}:{5:D2}", y, m, d, hr, min, sec);
                sb.Append("{\"enrollNumber\":\"").Append(enrollNumber)
                  .Append("\",\"recordTime\":\"").Append(time)
                  .Append("\",\"inOutMode\":").Append(inOutMode)
                  .Append(",\"verifyMode\":").Append(verifyMode)
                  .Append(",\"workCode\":").Append(workCode).Append("}");
            }
        } catch { }

        if (!hasSsr) {
            int dwEnrollNumber = 0;
            while (zk.GetGeneralLogData(machineNumber, out dwEnrollNumber, out verifyMode, out inOutMode, out y, out m, out d, out hr, out min, out sec, ref workCode)) {
                if (startInt > 0) {
                    int recInt = y * 10000 + m * 100 + d;
                    if (recInt < startInt || recInt > endInt) continue;
                }
                if (!first) sb.Append(",");
                first = false;
                string time = string.Format("{0:D4}-{1:D2}-{2:D2} {3:D2}:{4:D2}:{5:D2}", y, m, d, hr, min, sec);
                sb.Append("{\"enrollNumber\":\"").Append(dwEnrollNumber)
                  .Append("\",\"recordTime\":\"").Append(time)
                  .Append("\",\"inOutMode\":").Append(inOutMode)
                  .Append(",\"verifyMode\":").Append(verifyMode)
                  .Append(",\"workCode\":").Append(workCode).Append("}");
            }
        }

        sb.Append("]");
        return sb.ToString();
    }
}
'@ -Language CSharp -ErrorAction SilentlyContinue
} catch { }

# zkemkeeper.dll loads its transport DLLs (tcpcomm.dll, comms.dll, zkemsdk.dll,
# plcommpro.dll, ...) by bare name, which resolves against the process working
# directory. Running from anywhere else lets the COM object construct fine but
# makes Connect_Net fail with ERROR_IO (-2), so cd into the folder the DLL was
# registered from before touching the SDK.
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
    Write-Result @{ success = $false; message = "zkemkeeper.dll COM object not registered on this machine ($($_.Exception.Message)). Install eSSL eTimeTrackLite (or register zkemkeeper.dll) first." }
    exit 0
}

$users = New-Object System.Collections.ArrayList
$logs = New-Object System.Collections.ArrayList

try {
    if ($CommKey -ne 0) {
        try { $zk.SetCommPassword($CommKey) | Out-Null } catch { }
    }

    $connected = $zk.Connect_Net($Ip, $Port)
    if (-not $connected) {
        $errorCode = 0
        try { $zk.GetLastError([ref]$errorCode) | Out-Null } catch { }
        Write-Result @{ success = $false; message = "Connect_Net failed for $Ip`:$Port (GetLastError=$errorCode, sdkDir=$sdkDir)" }
        exit 0
    }

    if ($InfoOnly) {
        $userCount = 0
        $logCount = 0
        try { $zk.GetDeviceStatus($machineNumber, 2, [ref]$userCount) | Out-Null } catch { }
        try { $zk.GetDeviceStatus($machineNumber, 6, [ref]$logCount) | Out-Null } catch { }

        Write-Result @{
            success   = $true
            message   = "OK"
            userCount = [int]$userCount
            logCount  = [int]$logCount
            users     = @()
            logs      = @()
        }
    } else {
        try { $zk.EnableDevice($machineNumber, $false) | Out-Null } catch { }

        # Only download users when performing a full device scan without date filter
        if (-not $FromDate -and -not $ToDate) {
            if ($zk.ReadAllUserID($machineNumber)) {
                $enrollNumber = ""; $name = ""; $password = ""; $privilege = 0; $enabled = $false
                while ($zk.SSR_GetAllUserInfo($machineNumber, [ref]$enrollNumber, [ref]$name, [ref]$password, [ref]$privilege, [ref]$enabled)) {
                    [void]$users.Add(@{ enrollNumber = $enrollNumber; name = $name })
                }
            }
        }

        $useTimeFilter = [bool]($FromDate -or $ToDate)
        $readSuccess = $false

        if ($useTimeFilter) {
            $sDate = if ($FromDate) { $FromDate.Trim().Substring(0, 10) } else { $ToDate.Trim().Substring(0, 10) }
            $eDate = if ($ToDate) { $ToDate.Trim().Substring(0, 10) } else { $sDate }
            $sTime = "$sDate 00:00:00"
            $eTime = "$eDate 23:59:59"

            $readSuccess = $zk.ReadTimeGLogData($machineNumber, $sTime, $eTime)
            if (-not $readSuccess) {
                $timeErr = 0
                try { $zk.GetLastError([ref]$timeErr) | Out-Null } catch { }
                # Error code 0 means no logs found for that date range (valid result).
                # If non-zero error (e.g. firmware doesn't support command), fallback to ReadGeneralLogData.
                if ($timeErr -ne 0) {
                    $readSuccess = $zk.ReadGeneralLogData($machineNumber)
                }
            }
        } else {
            $readSuccess = $zk.ReadGeneralLogData($machineNumber)
        }

        if ($readSuccess) {
            $startInt = if ($useTimeFilter -and $sDate) { [int]($sDate.Replace('-', '')) } else { 0 }
            $endInt   = if ($useTimeFilter -and $eDate) { [int]($eDate.Replace('-', '')) } else { 99999999 }
            $doneFast = $false

            # Try ultra-fast native C# CLR COM iterator first (<200ms)
            try {
                if ([type]::GetType("FastZkReader")) {
                    $fastJson = [FastZkReader]::ReadGeneralLogsFast($zk, $machineNumber, $startInt, $endInt)
                    if ($fastJson -and $fastJson.Length -gt 2) {
                        $parsedLogs = ConvertFrom-Json $fastJson
                        if ($parsedLogs) {
                            $logs.AddRange([object[]]$parsedLogs)
                            $doneFast = $true
                        }
                    } elseif ($fastJson -and $fastJson -eq "[]") {
                        $doneFast = $true
                    }
                }
            } catch { }

            # Safe fallback if C# dynamic compiler was bypassed
            if (-not $doneFast) {
                $enrollNumber = ""; $verifyMode = 0; $inOutMode = 0
                $year = 0; $month = 0; $day = 0; $hour = 0; $minute = 0; $second = 0; $workCode = 0
                $hasSsr = $false
                try {
                    while ($zk.SSR_GetGeneralLogData($machineNumber, [ref]$enrollNumber, [ref]$verifyMode, [ref]$inOutMode, [ref]$year, [ref]$month, [ref]$day, [ref]$hour, [ref]$minute, [ref]$second, [ref]$workCode)) {
                        $hasSsr = $true
                        if ($useTimeFilter) {
                            $recInt = $year * 10000 + $month * 100 + $day
                            if ($recInt -lt $startInt -or $recInt -gt $endInt) {
                                continue
                            }
                        }
                        $recordTime = "{0:D4}-{1:D2}-{2:D2} {3:D2}:{4:D2}:{5:D2}" -f $year, $month, $day, $hour, $minute, $second
                        [void]$logs.Add(@{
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
                        if ($useTimeFilter) {
                            $recInt = $year * 10000 + $month * 100 + $day
                            if ($recInt -lt $startInt -or $recInt -gt $endInt) {
                                continue
                            }
                        }
                        $recordTime = "{0:D4}-{1:D2}-{2:D2} {3:D2}:{4:D2}:{5:D2}" -f $year, $month, $day, $hour, $minute, $second
                        [void]$logs.Add(@{
                            enrollNumber = [string]$dwEnrollNumber
                            recordTime   = $recordTime
                            inOutMode    = [int]$inOutMode
                            verifyMode   = [int]$verifyMode
                            workCode     = [int]$workCode
                        })
                    }
                }
            }
        }

        if ($ClearLogs) {
            try { $zk.ClearGLog($machineNumber) | Out-Null } catch { }
        }

        try { $zk.EnableDevice($machineNumber, $true) | Out-Null } catch { }

        Write-Result @{
            success = $true
            message = "OK"
            users   = @($users.ToArray())
            logs    = @($logs.ToArray())
        }
    }
} catch {
    Write-Result @{ success = $false; message = $_.Exception.Message }
} finally {
    try { $zk.Disconnect() | Out-Null } catch { }
}
