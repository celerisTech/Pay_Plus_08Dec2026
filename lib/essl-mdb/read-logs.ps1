param(
    [Parameter(Mandatory = $true)][string]$MdbPath,
    [Parameter(Mandatory = $true)][string]$FromDate,   # yyyy-MM-dd
    [Parameter(Mandatory = $true)][string]$ToDate,     # yyyy-MM-dd (inclusive)
    [string]$DeviceIds = "",                            # optional CSV, e.g. "14,16"
    [string]$DbPassword = ""
)

# Reads punch records straight out of MS Access databases used by attendance systems:
#   - TimeWatch / Celeris (iAS): MachineRawPunch / MachineRawPunchAll (password: SSS)
#   - eSSL eTimeTrackLite: DeviceLogs_<month>_<year>
#
# Runs under 32-bit PowerShell because Microsoft.Jet.OLEDB.4.0 is a 32-bit driver.

$ErrorActionPreference = "Stop"

function Write-Result($obj) {
    Write-Output ($obj | ConvertTo-Json -Depth 6 -Compress)
}

if (-not (Test-Path -LiteralPath $MdbPath)) {
    Write-Result @{ success = $false; message = "Database file not found: $MdbPath"; logs = @() }
    exit 0
}

try {
    $from = [datetime]::ParseExact($FromDate, 'yyyy-MM-dd', $null)
    $to = [datetime]::ParseExact($ToDate, 'yyyy-MM-dd', $null)
} catch {
    Write-Result @{ success = $false; message = "Bad date range: $FromDate .. $ToDate"; logs = @() }
    exit 0
}

if ($to -lt $from) {
    Write-Result @{ success = $false; message = "ToDate is before FromDate"; logs = @() }
    exit 0
}

$toExclusive = $to.AddDays(1)

# Passwords to attempt: caller-supplied, empty (eSSL default), "SSS" (TimeWatch / Celeris default)
$passwordsToTry = @()
if ($DbPassword -and $DbPassword.Trim() -ne "") { $passwordsToTry += $DbPassword.Trim() }
$passwordsToTry += ""
$passwordsToTry += "SSS"

$conn = $null
$opened = $false
$lastError = ""

foreach ($pwd in $passwordsToTry) {
    try {
        if ($pwd -ne "") {
            $connStr = "Provider=Microsoft.Jet.OLEDB.4.0;Data Source=$MdbPath;Persist Security Info=True;Jet OLEDB:Database Password=$pwd;Mode=Read;"
        } else {
            $connStr = "Provider=Microsoft.Jet.OLEDB.4.0;Data Source=$MdbPath;Mode=Read;"
        }
        $conn = New-Object System.Data.OleDb.OleDbConnection($connStr)
        $conn.Open()
        $opened = $true
        break
    } catch {
        $lastError = $_.Exception.Message
        if ($conn) { try { $conn.Dispose() } catch {} }
        $conn = $null
    }
}

if (-not $opened) {
    Write-Result @{ success = $false; message = "Could not open database: $lastError"; logs = @() }
    exit 0
}

try {
    # Check existing tables to identify DB schema
    $schema = $conn.GetOleDbSchemaTable([System.Data.OleDb.OleDbSchemaGuid]::Tables, @($null, $null, $null, "TABLE"))
    $existingTables = @{}
    foreach ($row in $schema.Rows) { $existingTables[$row["TABLE_NAME"].ToString()] = $true }

    $fromLit = $from.ToString("yyyy-MM-dd HH:mm:ss")
    $toLit = $toExclusive.ToString("yyyy-MM-dd HH:mm:ss")

    $logs = New-Object System.Collections.ArrayList
    $users = New-Object System.Collections.ArrayList
    $tablesRead = New-Object System.Collections.ArrayList
    $dbType = "unknown"
    $totalStoredLogs = 0
    $latestPunch = ""

    # -------------------------------------------------------------
    # 1. TimeWatch / Celeris (iAS) schema
    #    Punch Table: MachineRawPunchAll (or MachineRawPunch)
    #    Daily Register: tblTimeRegister
    #    Shifts: tblShiftMaster
    # -------------------------------------------------------------
    if ($existingTables.ContainsKey("MachineRawPunchAll") -or $existingTables.ContainsKey("MachineRawPunch")) {
        $dbType = "timewatch"
        $punchTable = if ($existingTables.ContainsKey("MachineRawPunchAll")) { "MachineRawPunchAll" } else { "MachineRawPunch" }

        # Get overall stats (total count & latest punch date)
        try {
            $statCmd = $conn.CreateCommand()
            $statCmd.CommandText = "SELECT COUNT(*), MAX(OFFICEPUNCH) FROM [$punchTable]"
            $statRdr = $statCmd.ExecuteReader()
            if ($statRdr.Read()) {
                if (-not $statRdr.IsDBNull(0)) { $totalStoredLogs = [int64]$statRdr.GetValue(0) }
                if (-not $statRdr.IsDBNull(1)) { $latestPunch = $statRdr.GetDateTime(1).ToString("yyyy-MM-dd HH:mm:ss") }
            }
            $statRdr.Close()
        } catch {}

        # Optional employee name mapping from TblEmployee
        if ($existingTables.ContainsKey("TblEmployee")) {
            try {
                $uCmd = $conn.CreateCommand()
                $uCmd.CommandText = "SELECT PAYCODE, EMPNAME FROM [TblEmployee]"
                $uRdr = $uCmd.ExecuteReader()
                while ($uRdr.Read()) {
                    $pcode = if ($uRdr.IsDBNull(0)) { "" } else { $uRdr.GetValue(0).ToString().Trim() }
                    $pname = if ($uRdr.IsDBNull(1)) { "" } else { $uRdr.GetValue(1).ToString().Trim() }
                    if ($pcode -ne "") {
                        [void]$users.Add(@{ userId = $pcode; name = $pname })
                    }
                }
                $uRdr.Close()
            } catch {}
        }

        # Load Shift Definitions from tblShiftMaster
        $shifts = New-Object System.Collections.ArrayList
        $shiftMap = @{}
        if ($existingTables.ContainsKey("tblShiftMaster")) {
            try {
                $sCmd = $conn.CreateCommand()
                $sCmd.CommandText = "SELECT SHIFT, STARTTIME, ENDTIME FROM [tblShiftMaster]"
                $sRdr = $sCmd.ExecuteReader()
                while ($sRdr.Read()) {
                    $sCode = if ($sRdr.IsDBNull(0)) { "" } else { $sRdr.GetValue(0).ToString().Trim() }
                    $st = if (-not $sRdr.IsDBNull(1)) { ([datetime]$sRdr.GetValue(1)).ToString("HH:mm:ss") } else { "" }
                    $et = if (-not $sRdr.IsDBNull(2)) { ([datetime]$sRdr.GetValue(2)).ToString("HH:mm:ss") } else { "" }
                    $isNight = $false
                    if ($st -and $et) {
                        $stMins = [int]($st.Split(':')[0]) * 60 + [int]($st.Split(':')[1])
                        $etMins = [int]($et.Split(':')[0]) * 60 + [int]($et.Split(':')[1])
                        if ($stMins -gt $etMins) { $isNight = $true }
                    }
                    $shiftObj = @{ shift = $sCode; startTime = $st; endTime = $et; isNightShift = $isNight }
                    $shiftMap[$sCode] = $shiftObj
                    [void]$shifts.Add($shiftObj)
                }
                $sRdr.Close()
            } catch {}
        }

        # 1A. Read Raw Punches from MachineRawPunchAll
        $deviceFilter = ""
        if ($DeviceIds -and $DeviceIds.Trim() -ne "") {
            $ids = ($DeviceIds -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" }) -join ','
            if ($ids) { $deviceFilter = " AND MC_NO IN ($ids)" }
        }

        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT PAYCODE, CARDNO, OFFICEPUNCH, MC_NO, INOUT FROM [$punchTable] WHERE OFFICEPUNCH >= #$fromLit# AND OFFICEPUNCH < #$toLit#$deviceFilter ORDER BY OFFICEPUNCH"
        $rdr = $cmd.ExecuteReader()
        $punchCount = 0
        while ($rdr.Read()) {
            $paycode = if ($rdr.IsDBNull(0)) { "" } else { $rdr.GetValue(0).ToString().Trim() }
            $cardno = if ($rdr.IsDBNull(1)) { "" } else { $rdr.GetValue(1).ToString().Trim() }
            
            # Prefer PAYCODE (employee ID), fallback to CARDNO with leading zeros stripped
            $userId = if ($paycode -ne "") { $paycode } else { ($cardno -replace '^0+', '') }
            if ($userId -eq "") { $userId = $cardno }
            if ($userId -eq "") { continue }

            $logDate = $rdr.GetDateTime(2)
            $deviceId = if ($rdr.IsDBNull(3)) { 0 } else { 
                $v = $rdr.GetValue(3).ToString().Trim()
                $parsedId = 0
                [int]::TryParse($v, [ref]$parsedId) | Out-Null
                $parsedId
            }
            $inOut = if ($rdr.IsDBNull(4)) { "" } else { $rdr.GetValue(4).ToString().Trim() }

            [void]$logs.Add(@{
                userId   = $userId
                logDate  = $logDate.ToString("yyyy-MM-dd HH:mm:ss")
                deviceId = $deviceId
                inOut    = $inOut
            })
            $punchCount++
        }
        $rdr.Close()
        [void]$tablesRead.Add("$punchTable=$punchCount")

        # 1B. Read Shift-Calculated Daily Attendance from tblTimeRegister
        $timeRegister = New-Object System.Collections.ArrayList
        if ($existingTables.ContainsKey("tblTimeRegister")) {
            try {
                $trCmd = $conn.CreateCommand()
                $trCmd.CommandText = "SELECT PAYCODE, DateOFFICE, SHIFT, IN1, OUT1, IN2, OUT2, HOURSWORKED, OTDURATION, STATUS, PRESENTVALUE, ABSENTVALUE, WO_VALUE FROM [tblTimeRegister] WHERE DateOFFICE >= #$fromLit# AND DateOFFICE < #$toLit# ORDER BY DateOFFICE, PAYCODE"
                $trRdr = $trCmd.ExecuteReader()
                $regCount = 0
                while ($trRdr.Read()) {
                    $pcode = if ($trRdr.IsDBNull(0)) { "" } else { $trRdr.GetValue(0).ToString().Trim() }
                    if ($pcode -eq "") { continue }
                    $regDate = ([datetime]$trRdr.GetValue(1)).ToString("yyyy-MM-dd")
                    $shiftCode = if ($trRdr.IsDBNull(2)) { "" } else { $trRdr.GetValue(2).ToString().Trim() }
                    
                    $in1 = if (-not $trRdr.IsDBNull(3)) { ([datetime]$trRdr.GetValue(3)).ToString("yyyy-MM-dd HH:mm:ss") } else { "" }
                    $out1 = if (-not $trRdr.IsDBNull(4)) { ([datetime]$trRdr.GetValue(4)).ToString("yyyy-MM-dd HH:mm:ss") } else { "" }
                    $in2 = if (-not $trRdr.IsDBNull(5)) { ([datetime]$trRdr.GetValue(5)).ToString("yyyy-MM-dd HH:mm:ss") } else { "" }
                    $out2 = if (-not $trRdr.IsDBNull(6)) { ([datetime]$trRdr.GetValue(6)).ToString("yyyy-MM-dd HH:mm:ss") } else { "" }
                    
                    $checkIn = if ($in1 -ne "") { $in1 } else { $in2 }
                    $checkOut = if ($out2 -ne "") { $out2 } elseif ($out1 -ne "") { $out1 } else { "" }
                    
                    $hw = if (-not $trRdr.IsDBNull(7)) { [Math]::Round([double]$trRdr.GetValue(7) / 60, 2) } else { 0 }
                    $ot = if (-not $trRdr.IsDBNull(8)) { [Math]::Round([double]$trRdr.GetValue(8) / 60, 2) } else { 0 }
                    $status = if (-not $trRdr.IsDBNull(9)) { $trRdr.GetValue(9).ToString().Trim() } else { "" }
                    $pv = if (-not $trRdr.IsDBNull(10)) { [double]$trRdr.GetValue(10) } else { 0 }
                    $av = if (-not $trRdr.IsDBNull(11)) { [double]$trRdr.GetValue(11) } else { 0 }
                    $wo = if (-not $trRdr.IsDBNull(12)) { [double]$trRdr.GetValue(12) } else { 0 }

                    $isNight = $false
                    if ($shiftMap.ContainsKey($shiftCode) -and $shiftMap[$shiftCode].isNightShift) {
                        $isNight = $true
                    }
                    if ($checkIn -and $checkOut) {
                        $dIn = ([datetime]$checkIn).Date
                        $dOut = ([datetime]$checkOut).Date
                        if ($dOut -gt $dIn) { $isNight = $true }
                    }

                    [void]$timeRegister.Add(@{
                        userId       = $pcode
                        date         = $regDate
                        shift        = $shiftCode
                        checkIn      = $checkIn
                        checkOut     = $checkOut
                        hoursWorked  = $hw
                        otHours      = $ot
                        status       = $status
                        presentValue = $pv
                        absentValue  = $av
                        woValue      = $wo
                        isNightShift = $isNight
                    })
                    $regCount++
                }
                $trRdr.Close()
                [void]$tablesRead.Add("tblTimeRegister=$regCount")
            } catch {}
        }

        Write-Result @{
            success         = $true
            message         = "OK"
            dbType          = $dbType
            totalStoredLogs = $totalStoredLogs
            latestPunch     = $latestPunch
            logs            = @($logs.ToArray())
            timeRegister    = @($timeRegister.ToArray())
            shifts          = @($shifts.ToArray())
            users           = @($users.ToArray())
            tablesRead      = @($tablesRead.ToArray())
        }
        exit 0
    }

    # -------------------------------------------------------------
    # 2. eSSL eTimeTrackLite schema
    #    Preferred: AttendanceLogs (exact InTime / OutTime) + Employees
    #    Fallback:  Monthly tables DeviceLogs_<month>_<year> + DeviceLogs
    # -------------------------------------------------------------
    $dbType = "essl"
    $wanted = New-Object System.Collections.Generic.List[string]
    $cursor = New-Object datetime($from.Year, $from.Month, 1)
    $lastMonth = New-Object datetime($to.Year, $to.Month, 1)
    while ($cursor -le $lastMonth) {
        $name = "DeviceLogs_$($cursor.Month)_$($cursor.Year)"
        if ($existingTables.ContainsKey($name)) { [void]$wanted.Add($name) }
        $cursor = $cursor.AddMonths(1)
    }
    if ($existingTables.ContainsKey("DeviceLogs")) { [void]$wanted.Add("DeviceLogs") }

    $empCodeById = @{}
    if ($existingTables.ContainsKey("Employees")) {
        try {
            $uCmd = $conn.CreateCommand()
            $uCmd.CommandText = "SELECT EmployeeId, EmployeeCode, EmployeeName FROM [Employees]"
            $uRdr = $uCmd.ExecuteReader()
            while ($uRdr.Read()) {
                $empId = if ($uRdr.IsDBNull(0)) { "" } else { $uRdr.GetValue(0).ToString().Trim() }
                $code = if ($uRdr.IsDBNull(1)) { "" } else { $uRdr.GetValue(1).ToString().Trim() }
                $name = if ($uRdr.IsDBNull(2)) { "" } else { $uRdr.GetValue(2).ToString().Trim() }
                if ($empId -ne "" -and $code -ne "") {
                    $empCodeById[$empId] = $code
                }
                if ($code -ne "") {
                    [void]$users.Add(@{ userId = $code; name = $name })
                }
            }
            $uRdr.Close()
        } catch {}
    }

    # Map DeviceId -> DeviceDirection from Devices table (e.g. 'altinout', 'inout', 'in', 'out')
    $deviceDirectionMap = @{}
    if ($existingTables.ContainsKey("Devices")) {
        try {
            $dCmd = $conn.CreateCommand()
            $dCmd.CommandText = "SELECT DeviceId, DeviceDirection FROM [Devices]"
            $dRdr = $dCmd.ExecuteReader()
            while ($dRdr.Read()) {
                if (-not $dRdr.IsDBNull(0)) {
                    $dId = [int]$dRdr.GetValue(0)
                    $dDir = if ($dRdr.IsDBNull(1)) { "" } else { $dRdr.GetValue(1).ToString().Trim().ToLower() }
                    $deviceDirectionMap[$dId] = $dDir
                }
            }
            $dRdr.Close()
        } catch {}
    }

    function Parse-EsslDirectionToken([string]$raw) {
        if (-not $raw) { return "" }
        $s = $raw.Trim().ToLower()
        if ($s -in @("in", "i", "0", "check-in", "checkin", "break-in", "ot-in")) { return "I" }
        if ($s -in @("out", "o", "1", "check-out", "checkout", "break-out", "ot-out")) { return "O" }
        return ""
    }

    function Resolve-EsslDeviceLogDirection([string]$directionVal, [string]$attDirVal, [string]$c4Val, [string]$c1Val, [string]$deviceDir) {
        $d = Parse-EsslDirectionToken $directionVal
        if ($d -ne "") { return $d }

        $d = Parse-EsslDirectionToken $attDirVal
        if ($d -ne "") { return $d }

        # C4 stores the raw device punch state (0=IN, 1=OUT, 255=unspecified/AUTO).
        # When C4 is 255/unspecified, fall through to C1 and Devices.DeviceDirection.
        $c4Trim = if ($c4Val) { $c4Val.Trim() } else { "" }
        $d = Parse-EsslDirectionToken $c4Trim
        if ($d -ne "") { return $d }

        # eTimeTrackLite writes a placeholder C1='out' when DeviceDirection='altinout'.
        if ($deviceDir -ne "altinout") {
            $d = Parse-EsslDirectionToken $c1Val
            if ($d -ne "") { return $d }
        }

        if ($deviceDir -in @("in", "i")) { return "I" }
        if ($deviceDir -in @("out", "o")) { return "O" }
        return ""
    }

    $attLogUserDates = New-Object System.Collections.Generic.HashSet[string]
    $attEntries = New-Object System.Collections.ArrayList
    $spilledTargetDates = New-Object System.Collections.Generic.HashSet[string]
    $attPunchDirByKeyTime = @{}
    $attErrorMsg = ""
    $hasAttTable = $existingTables.ContainsKey("AttendanceLogs")

    if ($hasAttTable) {
        try {
            $statCmd = $conn.CreateCommand()
            $statCmd.CommandText = "SELECT COUNT(*), MAX(AttendanceDate) FROM [AttendanceLogs] WHERE Year(InTime) > 1900 OR Year(OutTime) > 1900"
            $statRdr = $statCmd.ExecuteReader()
            if ($statRdr.Read()) {
                if (-not $statRdr.IsDBNull(0)) { $totalStoredLogs = [int64]$statRdr.GetValue(0) }
                if (-not $statRdr.IsDBNull(1)) { $latestPunch = ([datetime]$statRdr.GetValue(1)).ToString("yyyy-MM-dd") }
            }
            $statRdr.Close()
        } catch {}

        try {
            $attColSchema = $conn.GetOleDbSchemaTable([System.Data.OleDb.OleDbSchemaGuid]::Columns, @($null, $null, "AttendanceLogs", $null))
            $attCols = @{}
            foreach ($colRow in $attColSchema.Rows) {
                $cName = $colRow["COLUMN_NAME"].ToString()
                $attCols[$cName.ToLower()] = $cName
            }
            $hasPunchRecordsCol = $attCols.ContainsKey("punchrecords")

            # Include 1 day prior so an OutTime spilling from yesterday onto $FromDate is still detected.
            $attFromLit = $from.AddDays(-1).ToString("yyyy-MM-dd HH:mm:ss")
            $aCmd = $conn.CreateCommand()
            $attSelect = if ($hasPunchRecordsCol) {
                "SELECT EmployeeId, AttendanceDate, InTime, OutTime, $($attCols['punchrecords']) FROM [AttendanceLogs]"
            } else {
                "SELECT EmployeeId, AttendanceDate, InTime, OutTime FROM [AttendanceLogs]"
            }
            $aCmd.CommandText = "$attSelect WHERE AttendanceDate >= #$attFromLit# AND AttendanceDate < #$toLit# ORDER BY AttendanceDate, EmployeeId"
            $aRdr = $aCmd.ExecuteReader()

            while ($aRdr.Read()) {
                $rawEmpId = if ($aRdr.IsDBNull(0)) { "" } else { $aRdr.GetValue(0).ToString().Trim() }
                if ($rawEmpId -eq "") { continue }
                if ($empCodeById.Count -gt 0 -and -not $empCodeById.ContainsKey($rawEmpId)) { continue }

                $userId = if ($empCodeById.ContainsKey($rawEmpId)) { $empCodeById[$rawEmpId] } else { $rawEmpId }
                $normU = ($userId -replace '^0+', '')
                if ($normU -eq "") { $normU = $userId }
                $attDateStr = if (-not $aRdr.IsDBNull(1)) { ([datetime]$aRdr.GetValue(1)).ToString("yyyy-MM-dd") } else { "" }

                if ($hasPunchRecordsCol -and $attDateStr -ne "" -and -not $aRdr.IsDBNull(4)) {
                    $prRaw = $aRdr.GetValue(4).ToString()
                    if ($prRaw -ne "") {
                        $prMatches = [regex]::Matches($prRaw, '(\d{1,2}):(\d{2})(?::\d{2})?\s*:\s*(in|out|i|o)\b', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
                        foreach ($m in $prMatches) {
                            $hhmm = "$($m.Groups[1].Value.PadLeft(2, '0')):$($m.Groups[2].Value)"
                            $tok = Parse-EsslDirectionToken $m.Groups[3].Value
                            if ($tok -ne "") {
                                $attPunchDirByKeyTime["$normU|$attDateStr|$hhmm"] = $tok
                            }
                        }
                    }
                }

                $hasValidIn = $false
                $inDt = [datetime]::MinValue
                if (-not $aRdr.IsDBNull(2)) {
                    $inDt = [datetime]$aRdr.GetValue(2)
                    if ($inDt.Year -gt 1900) { $hasValidIn = $true }
                }

                $hasValidOut = $false
                $outDt = [datetime]::MinValue
                if (-not $aRdr.IsDBNull(3)) {
                    $outDt = [datetime]$aRdr.GetValue(3)
                    if ($outDt.Year -gt 1900) { $hasValidOut = $true }
                }

                # If OutTime spilled onto a different calendar date (e.g. next-day morning punch captured by eSSL),
                # skip AttendanceLogs for BOTH the source date and the target date so DeviceLogs supplies complete same-day punches for each.
                $outCrossesDate = ($hasValidOut -and $attDateStr -ne "" -and $outDt.ToString("yyyy-MM-dd") -ne $attDateStr)
                if ($outCrossesDate) {
                    $spilledDateStr = $outDt.ToString("yyyy-MM-dd")
                    [void]$spilledTargetDates.Add("$normU|$spilledDateStr")
                    continue
                }

                # Ignore the lookback day itself after checking for spilled OutTimes
                if ($attDateStr -ne "" -and $attDateStr -lt $FromDate) { continue }

                if ($hasValidIn -or $hasValidOut) {
                    [void]$attEntries.Add(@{
                        userId      = $userId
                        normKey     = "$normU|$attDateStr"
                        attDateStr  = $attDateStr
                        hasValidIn  = $hasValidIn
                        inDt        = $inDt
                        hasValidOut = $hasValidOut
                        outDt       = $outDt
                    })
                }
            }
            $aRdr.Close()
        } catch {
            $attErrorMsg = $_.Exception.Message
        }
    }

    if ($wanted.Count -eq 0 -and $attEntries.Count -eq 0 -and $attErrorMsg -eq "") {
        Write-Result @{
            success         = $true
            message         = "No monthly log tables exist for the selected range"
            dbType          = $dbType
            totalStoredLogs = $totalStoredLogs
            latestPunch     = $latestPunch
            logs            = @()
            users           = @($users.ToArray())
            tablesRead      = @($tablesRead.ToArray())
        }
        exit 0
    }

    $deviceFilter = ""
    if ($DeviceIds -and $DeviceIds.Trim() -ne "") {
        $ids = ($DeviceIds -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" }) -join ','
        if ($ids) { $deviceFilter = " AND DeviceId IN ($ids)" }
    }

    # Read raw DeviceLogs first so we can verify whether AttendanceLogs dropped any punches on each (userId, date)
    $deviceRawRows = New-Object System.Collections.ArrayList
    $deviceBoundsByKey = @{}
    $deviceHasExplicitDirByKey = New-Object System.Collections.Generic.HashSet[string]
    $deviceTableCounts = [ordered]@{}
    $deviceTableErrors = @{}

    foreach ($table in $wanted) {
        $deviceTableCounts[$table] = 0
        try {
            $colSchema = $conn.GetOleDbSchemaTable([System.Data.OleDb.OleDbSchemaGuid]::Columns, @($null, $null, $table, $null))
            $tableCols = @{}
            foreach ($colRow in $colSchema.Rows) {
                $cName = $colRow["COLUMN_NAME"].ToString()
                $tableCols[$cName.ToLower()] = $cName
            }

            $selectCols = New-Object System.Collections.Generic.List[string]
            [void]$selectCols.Add("UserId")
            [void]$selectCols.Add("LogDate")
            [void]$selectCols.Add("DeviceId")
            $hasDirectionCol = $tableCols.ContainsKey("direction")
            $hasAttDirCol = $tableCols.ContainsKey("attdirection")
            $hasC1Col = $tableCols.ContainsKey("c1")
            $hasC4Col = $tableCols.ContainsKey("c4")
            if ($hasDirectionCol) { [void]$selectCols.Add($tableCols["direction"]) }
            if ($hasAttDirCol) { [void]$selectCols.Add($tableCols["attdirection"]) }
            if ($hasC1Col) { [void]$selectCols.Add($tableCols["c1"]) }
            if ($hasC4Col) { [void]$selectCols.Add($tableCols["c4"]) }

            $cmd = $conn.CreateCommand()
            $cmd.CommandText = "SELECT $($selectCols -join ', ') FROM [$table] WHERE LogDate >= #$fromLit# AND LogDate < #$toLit#$deviceFilter ORDER BY LogDate"
            $rdr = $cmd.ExecuteReader()

            $idxDir = if ($hasDirectionCol) { $rdr.GetOrdinal($tableCols["direction"]) } else { -1 }
            $idxAttDir = if ($hasAttDirCol) { $rdr.GetOrdinal($tableCols["attdirection"]) } else { -1 }
            $idxC1 = if ($hasC1Col) { $rdr.GetOrdinal($tableCols["c1"]) } else { -1 }
            $idxC4 = if ($hasC4Col) { $rdr.GetOrdinal($tableCols["c4"]) } else { -1 }

            while ($rdr.Read()) {
                $userId = if ($rdr.IsDBNull(0)) { "" } else { $rdr.GetValue(0).ToString().Trim() }
                if ($userId -eq "") { continue }

                $logDate = $rdr.GetDateTime(1)
                $logDateYmd = $logDate.ToString("yyyy-MM-dd")
                $normUserId = ($userId -replace '^0+', '')
                if ($normUserId -eq "") { $normUserId = $userId }
                $key = "$normUserId|$logDateYmd"
                $deviceId = if ($rdr.IsDBNull(2)) { 0 } else { [int]$rdr.GetValue(2) }

                $dirVal = if ($idxDir -ge 0 -and -not $rdr.IsDBNull($idxDir)) { $rdr.GetValue($idxDir).ToString() } else { "" }
                $attDirVal = if ($idxAttDir -ge 0 -and -not $rdr.IsDBNull($idxAttDir)) { $rdr.GetValue($idxAttDir).ToString() } else { "" }
                $c1Val = if ($idxC1 -ge 0 -and -not $rdr.IsDBNull($idxC1)) { $rdr.GetValue($idxC1).ToString() } else { "" }
                $c4Val = if ($idxC4 -ge 0 -and -not $rdr.IsDBNull($idxC4)) { $rdr.GetValue($idxC4).ToString() } else { "" }
                $devDirSetting = if ($deviceDirectionMap.ContainsKey($deviceId)) { $deviceDirectionMap[$deviceId] } else { "" }
                $resolvedInOut = Resolve-EsslDeviceLogDirection $dirVal $attDirVal $c4Val $c1Val $devDirSetting
                if ($resolvedInOut -eq "") {
                    $logHHmm = $logDate.ToString("HH:mm")
                    $kt = "$key|$logHHmm"
                    if ($attPunchDirByKeyTime.ContainsKey($kt)) {
                        $resolvedInOut = $attPunchDirByKeyTime[$kt]
                    }
                }

                if ($resolvedInOut -ne "") {
                    [void]$deviceHasExplicitDirByKey.Add($key)
                }

                if (-not $deviceBoundsByKey.ContainsKey($key)) {
                    $deviceBoundsByKey[$key] = @{ min = $logDate; max = $logDate }
                } else {
                    if ($logDate -lt $deviceBoundsByKey[$key].min) { $deviceBoundsByKey[$key].min = $logDate }
                    if ($logDate -gt $deviceBoundsByKey[$key].max) { $deviceBoundsByKey[$key].max = $logDate }
                }

                [void]$deviceRawRows.Add(@{
                    table    = $table
                    key      = $key
                    userId   = $userId
                    logDate  = $logDate.ToString("yyyy-MM-dd HH:mm:ss")
                    deviceId = $deviceId
                    inOut    = $resolvedInOut
                })
            }
            $rdr.Close()
        } catch {
            $deviceTableErrors[$table] = $_.Exception.Message
        }
    }

    if ($hasAttTable) {
        if ($attErrorMsg -ne "") {
            [void]$tablesRead.Add("AttendanceLogs=ERROR:$attErrorMsg")
        } else {
            $attInCount = 0
            $attOutCount = 0
            foreach ($entry in $attEntries) {
                $key = $entry.normKey
                if ($entry.attDateStr -ne "" -and $spilledTargetDates.Contains($key)) { continue }
                # If DeviceLogs has explicit punch directions (e.g. IN/IN or OUT/IN), always use DeviceLogs directly
                if ($entry.attDateStr -ne "" -and $deviceHasExplicitDirByKey.Contains($key)) { continue }

                # If DeviceLogs has punches outside AttendanceLogs' [InTime, OutTime] window (e.g. an early morning punch
                # that eSSL reassigned to the previous day), prefer DeviceLogs so no punch is lost.
                if ($entry.attDateStr -ne "" -and $deviceBoundsByKey.ContainsKey($key)) {
                    $attMin = if ($entry.hasValidIn) { $entry.inDt } else { $entry.outDt }
                    $attMax = if ($entry.hasValidOut) { $entry.outDt } else { $entry.inDt }
                    $bounds = $deviceBoundsByKey[$key]
                    if ($bounds.min -lt $attMin -or $bounds.max -gt $attMax) { continue }
                }

                if ($entry.attDateStr -ne "") {
                    [void]$attLogUserDates.Add($key)
                }

                if ($entry.hasValidIn) {
                    [void]$logs.Add(@{
                        userId   = $entry.userId
                        logDate  = $entry.inDt.ToString("yyyy-MM-dd HH:mm:ss")
                        deviceId = 0
                        inOut    = "I"
                    })
                    $attInCount++
                }

                if ($entry.hasValidOut -and (-not $entry.hasValidIn -or $entry.outDt -ne $entry.inDt)) {
                    [void]$logs.Add(@{
                        userId   = $entry.userId
                        logDate  = $entry.outDt.ToString("yyyy-MM-dd HH:mm:ss")
                        deviceId = 0
                        inOut    = "O"
                    })
                    $attOutCount++
                }
            }
            [void]$tablesRead.Add("AttendanceLogs(IN=$attInCount,OUT=$attOutCount)")
        }
    }

    foreach ($row in $deviceRawRows) {
        if ($attLogUserDates.Contains($row.key)) { continue }
        [void]$logs.Add(@{
            userId   = $row.userId
            logDate  = $row.logDate
            deviceId = $row.deviceId
            inOut    = $row.inOut
        })
        $deviceTableCounts[$row.table] = [int]$deviceTableCounts[$row.table] + 1
    }

    foreach ($table in $wanted) {
        if ($deviceTableErrors.ContainsKey($table)) {
            [void]$tablesRead.Add("$table=ERROR:$($deviceTableErrors[$table])")
        } else {
            [void]$tablesRead.Add("$table=$($deviceTableCounts[$table])")
        }
    }

    Write-Result @{
        success         = $true
        message         = "OK"
        dbType          = $dbType
        totalStoredLogs = if ($totalStoredLogs -gt 0) { $totalStoredLogs } else { $logs.Count }
        latestPunch     = $latestPunch
        logs            = @($logs.ToArray())
        users           = @($users.ToArray())
        tablesRead      = @($tablesRead.ToArray())
    }
} catch {
    Write-Result @{ success = $false; message = $_.Exception.Message; logs = @() }
} finally {
    if ($conn) { try { $conn.Close() } catch { } }
}
