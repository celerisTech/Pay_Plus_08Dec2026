# Shared ZKTeco / eSSL zkemkeeper.dll COM initialization helper.
# Primary: Registration-Free COM via Microsoft.Windows.ActCtx + SxS manifest.
# Fallback: Registered Windows COM object (zkemkeeper.ZKEM.1).
# Never modifies registry or executes regsvr32.

$script:ZkClsid = "{00853A19-BD51-419B-9269-2DABE57EB61F}"
$script:ZkProgId = "zkemkeeper.ZKEM.1"
$script:ZkManifestName = "zkemkeeper.sxs.manifest"
$script:ZkRequiredDlls = @(
    "zkemkeeper.dll",
    "zkemsdk.dll",
    "commpro.dll",
    "comms.dll",
    "tcpcomm.dll",
    "plcommpro.dll",
    "plcomms.dll",
    "pltcpcomm.dll"
)

function Set-ZkSdkWorkingDirectory {
    param([string]$SdkDir)
    if ($SdkDir -and (Test-Path $SdkDir)) {
        Set-Location $SdkDir
        [System.Environment]::CurrentDirectory = $SdkDir
        if ($env:PATH -notlike "*$SdkDir*") {
            $env:PATH = "$SdkDir;$env:PATH"
        }
    }
}

function Get-RegisteredZkSdkDir {
    foreach ($clsidPath in @(
        "Registry::HKEY_CLASSES_ROOT\CLSID\$script:ZkClsid\InprocServer32",
        "Registry::HKEY_CLASSES_ROOT\WOW6432Node\CLSID\$script:ZkClsid\InprocServer32"
    )) {
        try {
            $dllPath = (Get-ItemProperty -Path $clsidPath -ErrorAction Stop).'(default)'
            if ($dllPath) {
                $cleanPath = $dllPath.Trim('"')
                if (Test-Path $cleanPath) {
                    return (Split-Path -Parent $cleanPath)
                }
            }
        } catch { }
    }
    return $null
}

function Initialize-ZkemkeeperSdk {
    param(
        [string]$LocalSdkDir = ""
    )

    if (-not $LocalSdkDir) {
        $LocalSdkDir = Join-Path $PSScriptRoot "sdk"
    }

    $regFreeError = $null
    $registeredError = $null
    $actCtx = $null

    # 1. PRIMARY: Registration-Free COM via Microsoft.Windows.ActCtx + SxS manifest
    if (-not (Test-Path $LocalSdkDir)) {
        $regFreeError = "SDK directory not found at '$LocalSdkDir'"
    } else {
        $manifestPath = Join-Path $LocalSdkDir $script:ZkManifestName
        if (-not (Test-Path $manifestPath)) {
            $regFreeError = "SxS manifest '$script:ZkManifestName' not found in '$LocalSdkDir'"
        } else {
            $missingDlls = @()
            foreach ($dllName in $script:ZkRequiredDlls) {
                $dllFullPath = Join-Path $LocalSdkDir $dllName
                if (-not (Test-Path $dllFullPath)) {
                    $missingDlls += $dllName
                }
            }

            if ($missingDlls.Count -gt 0) {
                $regFreeError = "Missing required SDK file(s) in '$LocalSdkDir': $($missingDlls -join ', ')"
            } else {
                try {
                    Set-ZkSdkWorkingDirectory -SdkDir $LocalSdkDir
                    $actCtx = New-Object -ComObject Microsoft.Windows.ActCtx
                    $actCtx.Manifest = $manifestPath
                    $zk = $actCtx.CreateObject($script:ZkProgId)
                    if ($null -eq $zk) {
                        throw "ActCtx.CreateObject('$script:ZkProgId') returned null"
                    }
                    $sdkVersion = ""
                    try { $null = $zk.GetSDKVersion([ref]$sdkVersion) } catch { }
                    return @{
                        success         = $true
                        zk              = $zk
                        actCtx          = $actCtx
                        initMethod      = "regfree-com"
                        sdkDir          = $LocalSdkDir
                        sdkVersion      = $sdkVersion
                        regFreeError    = $null
                        registeredError = $null
                        message         = "Initialized via Registration-Free COM"
                    }
                } catch {
                    $regFreeError = "ActCtx activation failed ($($_.Exception.Message))"
                }
            }
        }
    }

    # 2. FALLBACK: Registered Windows COM object
    $regSdkDir = Get-RegisteredZkSdkDir
    if (-not $regSdkDir) {
        $registeredError = "COM CLSID $script:ZkClsid ($script:ZkProgId) is not registered in Windows Registry"
    } else {
        try {
            Set-ZkSdkWorkingDirectory -SdkDir $regSdkDir
            $zk = New-Object -ComObject $script:ZkProgId
            if ($null -eq $zk) {
                throw "New-Object -ComObject '$script:ZkProgId' returned null"
            }
            $sdkVersion = ""
            try { $null = $zk.GetSDKVersion([ref]$sdkVersion) } catch { }
            return @{
                success         = $true
                zk              = $zk
                actCtx          = $null
                initMethod      = "registered-com"
                sdkDir          = $regSdkDir
                sdkVersion      = $sdkVersion
                regFreeError    = $regFreeError
                registeredError = $null
                message         = "Initialized via Registered COM fallback (Registration-Free COM reason: $regFreeError)"
            }
        } catch {
            $registeredError = "COM instantiation failed from '$regSdkDir' ($($_.Exception.Message))"
        }
    }

    return @{
        success         = $false
        zk              = $null
        actCtx          = $null
        initMethod      = "none"
        sdkDir          = $LocalSdkDir
        sdkVersion      = ""
        regFreeError    = $regFreeError
        registeredError = $registeredError
        message         = "zkemkeeper SDK initialization failed. [Registration-Free COM]: $regFreeError | [Registered COM Fallback]: $registeredError"
    }
}

