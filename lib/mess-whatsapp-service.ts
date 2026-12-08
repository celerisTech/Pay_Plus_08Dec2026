import pool, { RowDataPacket, getActiveTenantDatabase } from "@/lib/db";
import { sendWhatsAppGeneralAlert } from "@/lib/msg91-whatsapp";
import { getCompanyPhone } from "./db-payroll";
import { logActivity } from "./activity-logger";

export interface MessSettings {
  id?: number;
  pr_company_id?: number;
  mess_mobile_number: string;
  schedule_time: string; // 24-hour format (e.g. "HH:mm")
  is_enabled: boolean;
  last_sent_date?: string | null;
  updated_at?: string;
}

const ensuredMessSettingsDbs = new Set<string>();

/**
 * Ensure pr_mess_settings table exists in MySQL database
 */
async function ensureMessSettingsTableExists(): Promise<void> {
  const dbKey = getActiveTenantDatabase() || "__default__";
  if (ensuredMessSettingsDbs.has(dbKey)) return;
  try {
    const createTableSql = `
      CREATE TABLE IF NOT EXISTS pr_mess_settings (
        id INT NOT NULL AUTO_INCREMENT,
        pr_company_id INT DEFAULT 1,
        mess_mobile_number VARCHAR(50) DEFAULT '',
        schedule_time VARCHAR(10) DEFAULT '',
        is_enabled TINYINT DEFAULT 0,
        last_sent_date VARCHAR(20) DEFAULT NULL,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `;
    await pool.query(createTableSql);

    // Ensure column defaults are empty/disabled if table had previous non-empty defaults
    try {
      const [cols] = await pool.query<RowDataPacket[]>(
        "SHOW COLUMNS FROM pr_mess_settings LIKE 'mess_mobile_number'"
      );
      if (cols && cols.length > 0 && cols[0].Default && cols[0].Default !== "") {
        await pool.query(
          `ALTER TABLE pr_mess_settings
           MODIFY COLUMN mess_mobile_number VARCHAR(50) DEFAULT '',
           MODIFY COLUMN schedule_time VARCHAR(10) DEFAULT '',
           MODIFY COLUMN is_enabled TINYINT DEFAULT 0`
        );
      }
    } catch (migrationErr) {
      console.warn("[Mess WhatsApp Service] Default cleanup notice:", migrationErr);
    }

    ensuredMessSettingsDbs.add(dbKey);
  } catch (error) {
    console.error("[Mess WhatsApp Service] Error ensuring table exists:", error);
  }
}

/**
 * Fetch current Mess WhatsApp Settings
 */
export async function getMessSettings(): Promise<MessSettings> {
  await ensureMessSettingsTableExists();
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM pr_mess_settings WHERE pr_company_id = 1 OR id = 1 ORDER BY id DESC LIMIT 1"
    );
    if (rows && rows.length > 0) {
      const row = rows[0];
      return {
        id: row.id,
        pr_company_id: row.pr_company_id,
        mess_mobile_number: row.mess_mobile_number || "",
        schedule_time: row.schedule_time || "",
        is_enabled: row.is_enabled === 1 || row.is_enabled === true,
        last_sent_date: row.last_sent_date,
        updated_at: row.updated_at,
      };
    }
  } catch (error) {
    console.error("[Mess WhatsApp Service] Error fetching settings:", error);
  }

  return {
    mess_mobile_number: "",
    schedule_time: "",
    is_enabled: false,
  };
}

/**
 * Save/Update Mess WhatsApp Settings
 */
export async function saveMessSettings(
  messMobileNumber: string,
  scheduleTime: string,
  isEnabled: boolean = false,
  changedBy: string | number | null = null
): Promise<MessSettings> {
  await ensureMessSettingsTableExists();

  const isEnabledVal = isEnabled ? 1 : 0;
  const cleanMobile = (messMobileNumber || "").replace(/\D/g, "");
  const cleanScheduleTime = (scheduleTime || "").trim();

  const [prevRows] = await pool.query<RowDataPacket[]>(
    "SELECT * FROM pr_mess_settings WHERE pr_company_id = 1 OR id = 1 ORDER BY id DESC LIMIT 1"
  );
  const prevRow = prevRows && prevRows.length > 0 ? prevRows[0] : null;

  // Check if schedule time or mobile number changed
  const prevSettings = await getMessSettings();
  const settingsChanged =
    prevSettings.schedule_time !== cleanScheduleTime ||
    prevSettings.mess_mobile_number !== cleanMobile;

  if (settingsChanged) {
    // Reset last_sent_date so the newly saved schedule time can trigger automatically today
    await pool.query(
      `INSERT INTO pr_mess_settings (id, pr_company_id, mess_mobile_number, schedule_time, is_enabled, last_sent_date)
       VALUES (1, 1, ?, ?, ?, NULL)
       ON DUPLICATE KEY UPDATE 
         mess_mobile_number = VALUES(mess_mobile_number),
         schedule_time = VALUES(schedule_time),
         is_enabled = VALUES(is_enabled),
         last_sent_date = NULL`,
      [cleanMobile, cleanScheduleTime, isEnabledVal]
    );
  } else {
    await pool.query(
      `INSERT INTO pr_mess_settings (id, pr_company_id, mess_mobile_number, schedule_time, is_enabled)
       VALUES (1, 1, ?, ?, ?)
       ON DUPLICATE KEY UPDATE 
         mess_mobile_number = VALUES(mess_mobile_number),
         schedule_time = VALUES(schedule_time),
         is_enabled = VALUES(is_enabled)`,
      [cleanMobile, cleanScheduleTime, isEnabledVal]
    );
  }

  const [newRows] = await pool.query<RowDataPacket[]>(
    "SELECT * FROM pr_mess_settings WHERE pr_company_id = 1 OR id = 1 ORDER BY id DESC LIMIT 1"
  );
  const newRow = newRows && newRows.length > 0 ? newRows[0] : null;

  if (newRow) {
    await logActivity(
      newRow.pr_company_id ? Number(newRow.pr_company_id) : 1,
      "Mess Settings",
      "pr_mess_settings",
      newRow.id || 1,
      prevRow ? "UPDATE" : "INSERT",
      prevRow || null,
      newRow,
      changedBy ? String(changedBy) : "SYSTEM",
      null,
      "pr_mess_settings_activity_logs"
    );
  }

  return getMessSettings();
}

/**
 * Get present members count for a given date (defaults to today: YYYY-MM-DD)
 */
export async function getPresentMembersCount(targetDate?: string): Promise<{
  date: string;
  presentCount: number;
  totalEmployeesCount: number;
}> {
  const dateStr = targetDate || new Date().toISOString().split("T")[0];

  let presentCount = 0;
  let totalEmployeesCount = 0;

  try {
    // 1. Total Active Registered Employees Count
    const [empRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) as cnt 
       FROM pr_employee_master 
       WHERE pr_is_active = 1 
         AND UPPER(pr_employment_status) = 'ACTIVE'`
    );
    if (empRows && empRows.length > 0) {
      totalEmployeesCount = empRows[0].cnt || 0;
    }

    // 2. Count Present Members directly matching Attendance records (status === 'PRESENT')
    const [presentRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(DISTINCT a.pr_employee_id) as cnt
       FROM pr_attendance a
       INNER JOIN pr_employee_master e 
         ON (CAST(e.pr_employee_id AS CHAR) = CAST(a.pr_employee_id AS CHAR) OR CAST(e.id AS CHAR) = CAST(a.pr_employee_id AS CHAR))
       WHERE DATE(a.pr_attendance_date) = ?
         AND UPPER(a.pr_status) = 'PRESENT'
         AND e.pr_is_active = 1 
         AND UPPER(e.pr_employment_status) = 'ACTIVE'`,
      [dateStr]
    );

    if (presentRows && presentRows.length > 0) {
      presentCount = presentRows[0].cnt || 0;
    }
  } catch (error) {
    console.error("[Mess WhatsApp Service] Error calculating present count:", error);
  }

  return {
    date: dateStr,
    presentCount,
    totalEmployeesCount,
  };
}

/**
 * Trigger sending the Present Members Count notification to the Mess Mobile Number via MSG91 WhatsApp API
 */
export async function sendMessPresentCountNotification(options?: {
  messMobileNumber?: string;
  targetDate?: string;
  isTest?: boolean;
}) {
  const settings = await getMessSettings();
  const recipientMobile = (options?.messMobileNumber || settings.mess_mobile_number || "").trim();
  if (!recipientMobile) {
    return {
      success: false,
      error: "Mess mobile number is not configured.",
      recipientMobile: "",
    };
  }

  const dateStr = options?.targetDate || new Date().toISOString().split("T")[0];
  const { presentCount, totalEmployeesCount } = await getPresentMembersCount(dateStr);

  const formattedDateStr = new Date(dateStr).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });

  const nowTime = new Date().toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });

  // {{1}} Recipient Name
  const recipientName = "Mess Admin";

  // {{2}} Notice Title
  const noticeTitle = `Daily Present Member Count Report for ${formattedDateStr}`;

  // {{3}} Dynamic Details containing Mess Mobile Number, Present Count, Date and Time (No newlines as required by MSG91)
  const details = `Mess Mobile: ${recipientMobile}, Date: ${formattedDateStr}, Today Present Members: ${presentCount} (Total: ${totalEmployeesCount}), Report Time: ${nowTime}`;

  // {{4}} Support/Company Contact
  const contact = await getCompanyPhone();

  const result = await sendWhatsAppGeneralAlert({
    toMobileNumber: recipientMobile,
    name: recipientName,
    messMobileNumber: recipientMobile,
    time: nowTime,
    notice: noticeTitle,
    details: details,
    contactNumber: contact,
    templateName: "general_alert_text",
  });

  if (result.success && !options?.isTest) {
    // Update last_sent_date in database
    await pool.query(
      "UPDATE pr_mess_settings SET last_sent_date = ? WHERE pr_company_id = 1 OR id = 1",
      [dateStr]
    );
  }

  return {
    ...result,
    recipientMobile,
    dateStr,
    presentCount,
    totalEmployeesCount,
    details,
  };
}

/**
 * Cron / Scheduled Check Function:
 * Checks if current time matches scheduled time and sends the WhatsApp message if not sent today.
 */
export async function checkAndTriggerScheduledMessNotification(options?: {
  forceCheck?: boolean;
}) {
  try {
    const settings = await getMessSettings();
    if (!settings.is_enabled) {
      return { triggered: false, reason: "Mess auto WhatsApp notifications are disabled" };
    }
    if (!settings.mess_mobile_number || !settings.schedule_time) {
      return { triggered: false, reason: "Mess mobile number or schedule time is not configured" };
    }

    const now = new Date();
    const todayDate = now.toISOString().split("T")[0];

    // Format current time HH:mm in 24-hour format
    const currentHours = String(now.getHours()).padStart(2, "0");
    const currentMinutes = String(now.getMinutes()).padStart(2, "0");
    const currentTimeStr = `${currentHours}:${currentMinutes}`;

    const isTimeMatch = currentTimeStr === settings.schedule_time;

    if (isTimeMatch || options?.forceCheck) {
      // Check if already sent today (unless forceCheck option is true)
      if (settings.last_sent_date === todayDate && !options?.forceCheck) {
        return {
          triggered: false,
          reason: `Already sent today (${todayDate}) at ${settings.schedule_time}`,
        };
      }

      console.log(
        `[Mess WhatsApp Cron] Triggering scheduled notification at ${currentTimeStr} for ${todayDate}...`
      );
      const result = await sendMessPresentCountNotification();
      return { triggered: true, result };
    }

    return {
      triggered: false,
      reason: `Current time (${currentTimeStr}) does not match schedule time (${settings.schedule_time})`,
    };
  } catch (error: any) {
    console.error("[Mess WhatsApp Cron] Error checking scheduled trigger:", error);
    return { triggered: false, error: error.message };
  }
}

// Global auto-scheduler background timer (runs every 30 seconds on Node server)
if (typeof window === "undefined" && !(global as any).__messCronIntervalStarted) {
  (global as any).__messCronIntervalStarted = true;
  setInterval(() => {
    checkAndTriggerScheduledMessNotification().catch((err) => {
      console.error("[Mess WhatsApp Background Timer Error]:", err);
    });
  }, 30000);
}
