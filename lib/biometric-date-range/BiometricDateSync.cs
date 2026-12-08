using System;
using System.Collections.Generic;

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
        private const int MachineNumber = 1;

        public BiometricDateSync(string ip, int port = 4370, int commKey = 0, int timeoutMs = 15000)
        {
            _ip = ip ?? throw new ArgumentNullException(nameof(ip));
            _port = port;
            _commKey = commKey;
            _timeoutMs = timeoutMs;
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
            bool isConnected = false;
            var records = new List<AttendanceRecord>();

            try
            {
                // Instantiate COM object zkemkeeper.ZKEM.1
                Type zkType = Type.GetTypeFromProgID("zkemkeeper.ZKEM.1");
                if (zkType == null)
                {
                    throw new InvalidOperationException(
                        "zkemkeeper.dll is not registered on this system. Please register it using regsvr32 (32-bit)."
                    );
                }

                zk = Activator.CreateInstance(zkType);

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
            }
        }
    }
}

