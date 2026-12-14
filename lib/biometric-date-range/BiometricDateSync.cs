using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;

namespace PayPlus.Biometric
{
    public class AttendanceRecord
    {
        public string EnrollNumber { get; set; }
        public DateTime RecordTime { get; set; }
        public int InOutMode { get; set; }
        public int VerifyMode { get; set; }
        public int WorkCode { get; set; }

        public string PunchDirection
        {
            get
            {
                switch (InOutMode)
                {
                    case 0: return "IN";
                    case 1: return "OUT";
                    case 2: return "BREAK_OUT";
                    case 3: return "BREAK_IN";
                    case 4: return "OT_IN";
                    case 5: return "OT_OUT";
                    default: return "IN";
                }
            }
        }
    }

    public class BiometricDateSync
    {
        private readonly string _ip;
        private readonly int _port;
        private readonly int _commKey;
        private readonly int _timeoutMs;
        private readonly string _sdkDir;
        private const int MachineNumber = 1;
        private const string ZkClsid = "{00853A19-BD51-419B-9269-2DABE57EB61F}";
        private const string ZkProgId = "zkemkeeper.ZKEM.1";
        private const string ZkManifestName = "zkemkeeper.sxs.manifest";
        private static readonly string[] RequiredSdkDlls = new[]
        {
            "zkemkeeper.dll",
            "zkemsdk.dll",
            "commpro.dll",
            "comms.dll",
            "tcpcomm.dll",
            "plcommpro.dll",
            "plcomms.dll",
            "pltcpcomm.dll"
        };

        public BiometricDateSync(string ip, int port = 4370, int commKey = 0, int timeoutMs = 15000)
            : this(ip, port, commKey, timeoutMs, null)
        {
        }

        public BiometricDateSync(string ip, int port, int commKey, int timeoutMs, string sdkDir)
        {
            _ip = ip ?? throw new ArgumentNullException(nameof(ip));
            _port = port;
            _commKey = commKey;
            _timeoutMs = timeoutMs;
            _sdkDir = sdkDir;
        }

        private string ResolveSdkDirectory()
        {
            var candidates = new List<string>();
            if (!string.IsNullOrWhiteSpace(_sdkDir))
            {
                candidates.Add(_sdkDir.Trim());
            }

            string envSdkDir = Environment.GetEnvironmentVariable("PAYPLUS_SDK_DIR");
            if (!string.IsNullOrWhiteSpace(envSdkDir))
            {
                candidates.Add(envSdkDir.Trim());
            }

            string envResources = Environment.GetEnvironmentVariable("PAYPLUS_RESOURCES_PATH");
            if (!string.IsNullOrWhiteSpace(envResources))
            {
                candidates.Add(Path.Combine(envResources.Trim(), "app.asar.unpacked", "lib", "zkemkeeper-bridge", "sdk"));
                candidates.Add(Path.Combine(envResources.Trim(), "app", "lib", "zkemkeeper-bridge", "sdk"));
            }

            foreach (string root in new[] { AppDomain.CurrentDomain.BaseDirectory, Environment.CurrentDirectory })
            {
                if (string.IsNullOrWhiteSpace(root)) continue;
                candidates.Add(Path.Combine(root, "sdk"));
                candidates.Add(Path.Combine(root, "lib", "zkemkeeper-bridge", "sdk"));
                candidates.Add(Path.GetFullPath(Path.Combine(root, "..", "zkemkeeper-bridge", "sdk")));

                DirectoryInfo dir = new DirectoryInfo(root);
                for (int i = 0; i < 4 && dir != null; i++, dir = dir.Parent)
                {
                    candidates.Add(Path.Combine(dir.FullName, "lib", "zkemkeeper-bridge", "sdk"));
                }
            }

            foreach (string candidate in candidates)
            {
                if (!string.IsNullOrWhiteSpace(candidate) && Directory.Exists(candidate))
                {
                    return candidate;
                }
            }

            return candidates.Count > 0 ? candidates[0] : string.Empty;
        }

        private static void ApplySdkWorkingDirectory(string sdkDir)
        {
            if (string.IsNullOrWhiteSpace(sdkDir) || !Directory.Exists(sdkDir)) return;
            Environment.CurrentDirectory = sdkDir;
            string currentPath = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            if (currentPath.IndexOf(sdkDir, StringComparison.OrdinalIgnoreCase) < 0)
            {
                Environment.SetEnvironmentVariable("PATH", sdkDir + ";" + currentPath);
            }
        }

        private dynamic CreateZkemkeeperInstance(out dynamic actCtx)
        {
            actCtx = null;
            string regFreeError = null;
            string registeredError = null;

            // 1. PRIMARY: Registration-Free COM via Microsoft.Windows.ActCtx + SxS manifest
            string sdkDir = ResolveSdkDirectory();
            if (string.IsNullOrWhiteSpace(sdkDir) || !Directory.Exists(sdkDir))
            {
                regFreeError = string.Format("SDK directory not found at '{0}'", sdkDir);
            }
            else
            {
                string manifestPath = Path.Combine(sdkDir, ZkManifestName);
                if (!File.Exists(manifestPath))
                {
                    regFreeError = string.Format("SxS manifest '{0}' not found in '{1}'", ZkManifestName, sdkDir);
                }
                else
                {
                    var missingDlls = new List<string>();
                    foreach (string dll in RequiredSdkDlls)
                    {
                        if (!File.Exists(Path.Combine(sdkDir, dll)))
                        {
                            missingDlls.Add(dll);
                        }
                    }

                    if (missingDlls.Count > 0)
                    {
                        regFreeError = string.Format("Missing required SDK file(s) in '{0}': {1}", sdkDir, string.Join(", ", missingDlls));
                    }
                    else
                    {
                        try
                        {
                            ApplySdkWorkingDirectory(sdkDir);
                            Type actCtxType = Type.GetTypeFromProgID("Microsoft.Windows.ActCtx");
                            if (actCtxType == null)
                            {
                                throw new InvalidOperationException("Microsoft.Windows.ActCtx COM component unavailable");
                            }
                            actCtx = Activator.CreateInstance(actCtxType);
                            actCtx.Manifest = manifestPath;
                            dynamic instance = actCtx.CreateObject(ZkProgId);
                            if (instance == null)
                            {
                                throw new InvalidOperationException(string.Format("ActCtx.CreateObject('{0}') returned null", ZkProgId));
                            }
                            return instance;
                        }
                        catch (Exception ex)
                        {
                            if (actCtx != null)
                            {
                                try { Marshal.ReleaseComObject(actCtx); } catch { }
                                actCtx = null;
                            }
                            regFreeError = string.Format("ActCtx activation failed ({0})", ex.Message);
                        }
                    }
                }
            }

            // 2. FALLBACK: Registered Windows COM object
            try
            {
                Type zkType = Type.GetTypeFromProgID(ZkProgId);
                if (zkType == null)
                {
                    registeredError = string.Format("COM CLSID {0} ({1}) is not registered in Windows Registry", ZkClsid, ZkProgId);
                }
                else
                {
                    if (!string.IsNullOrWhiteSpace(sdkDir) && Directory.Exists(sdkDir))
                    {
                        ApplySdkWorkingDirectory(sdkDir);
                    }
                    dynamic instance = Activator.CreateInstance(zkType);
                    if (instance == null)
                    {
                        throw new InvalidOperationException(string.Format("Activator.CreateInstance('{0}') returned null", ZkProgId));
                    }
                    return instance;
                }
            }
            catch (Exception ex)
            {
                registeredError = string.Format("COM instantiation failed ({0})", ex.Message);
            }

            throw new InvalidOperationException(
                string.Format(
                    "zkemkeeper SDK initialization failed. [Registration-Free COM]: {0} | [Registered COM Fallback]: {1}",
                    regFreeError,
                    registeredError
                )
            );
        }

        /// <summary>
        /// Pulls only attendance logs for the specified date (00:00:00 to 23:59:59)
        /// directly from the device hardware buffer using ReadTimeGLogData.
        /// </summary>
        /// <param name="date">The target date to retrieve.</param>
        /// <returns>List of AttendanceRecord for that specific calendar day.</returns>
        public List<AttendanceRecord> GetAttendanceForDate(DateTime date)
        {
            DateTime start = date.Date; // 00:00:00
            DateTime end = date.Date.AddDays(1).AddSeconds(-1); // 23:59:59

            string sTime = start.ToString("yyyy-MM-dd HH:mm:ss");
            string eTime = end.ToString("yyyy-MM-dd HH:mm:ss");

            dynamic zk = null;
            dynamic actCtx = null;
            bool isConnected = false;
            var records = new List<AttendanceRecord>();

            try
            {
                // Instantiate COM object zkemkeeper.ZKEM.1 via Registration-Free COM (primary) or Registered COM (fallback)
                zk = CreateZkemkeeperInstance(out actCtx);

                // Set communication password if specified
                if (_commKey != 0)
                {
                    try { zk.SetCommPassword(_commKey); } catch { }
                }

                // Configure connection timeout
                try { zk.SetCommuTimeOut(_timeoutMs); } catch { }

                // Connect to the device over TCP/IP
                isConnected = zk.Connect_Net(_ip, _port);
                if (!isConnected)
                {
                    int lastError = 0;
                    try { zk.GetLastError(ref lastError); } catch { }
                    throw new System.IO.IOException(
                        $"Failed to connect to biometric device at {_ip}:{_port}. GetLastError={lastError}"
                    );
                }

                // Temporarily disable device to protect buffer state during read
                try { zk.EnableDevice(MachineNumber, false); } catch { }

                // Read only logs within the specific time range into the device buffer
                bool readSuccess = zk.ReadTimeGLogData(MachineNumber, sTime, eTime);

                if (readSuccess)
                {
                    string enrollNumber = "";
                    int verifyMode = 0;
                    int inOutMode = 0;
                    int year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0;
                    int workCode = 0;

                    // SSR_GetGeneralLogData unpacks modern TFT alphanumeric IDs and full timestamps
                    bool hasSsr = false;
                    try
                    {
                        while (zk.SSR_GetGeneralLogData(
                            MachineNumber,
                            out enrollNumber,
                            out verifyMode,
                            out inOutMode,
                            out year,
                            out month,
                            out day,
                            out hour,
                            out minute,
                            out second,
                            ref workCode))
                        {
                            hasSsr = true;
                            records.Add(new AttendanceRecord
                            {
                                EnrollNumber = enrollNumber,
                                RecordTime = new DateTime(year, month, day, hour, minute, second),
                                InOutMode = inOutMode,
                                VerifyMode = verifyMode,
                                WorkCode = workCode
                            });
                        }
                    }
                    catch
                    {
                        // Fallback to legacy GetGeneralLogData for older B&W devices
                        if (!hasSsr)
                        {
                            int dwEnrollNumber = 0;
                            while (zk.GetGeneralLogData(
                                MachineNumber,
                                out dwEnrollNumber,
                                out verifyMode,
                                out inOutMode,
                                out year,
                                out month,
                                out day,
                                out hour,
                                out minute,
                                out second,
                                ref workCode))
                            {
                                records.Add(new AttendanceRecord
                                {
                                    EnrollNumber = dwEnrollNumber.ToString(),
                                    RecordTime = new DateTime(year, month, day, hour, minute, second),
                                    InOutMode = inOutMode,
                                    VerifyMode = verifyMode,
                                    WorkCode = workCode
                                });
                            }
                        }
                    }
                }
                else
                {
                    int lastError = 0;
                    try { zk.GetLastError(ref lastError); } catch { }
                    // ErrorCode 0 from ReadTimeGLogData indicates no records were recorded on that day.
                    if (lastError != 0)
                    {
                        Console.WriteLine($"[ReadTimeGLogData] Notice: returned false with error code {lastError}");
                    }
                }

                // Re-enable device
                try { zk.EnableDevice(MachineNumber, true); } catch { }

                return records;
            }
            finally
            {
                if (isConnected && zk != null)
                {
                    try { zk.Disconnect(); } catch { }
                }

                if (zk != null)
                {
                    try { System.Runtime.InteropServices.Marshal.ReleaseComObject(zk); } catch { }
                }

                if (actCtx != null)
                {
                    try { System.Runtime.InteropServices.Marshal.ReleaseComObject(actCtx); } catch { }
                }
            }
        }
    }
}

