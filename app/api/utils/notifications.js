import { executeQuery } from './db';
import { ensureOnce } from '@/lib/ensure-once';

/**
 * Ensures the pr_notifications table exists in the database (once per process per tenant DB).
 */
export async function ensureNotificationsTable() {
    try {
        await ensureOnce('pr_notifications', () => executeQuery(`
            CREATE TABLE IF NOT EXISTS pr_notifications (
                pr_notification_id INT AUTO_INCREMENT PRIMARY KEY,
                pr_user_id INT NULL,
                pr_employee_id INT NULL,
                pr_company_id INT DEFAULT 1,
                pr_category VARCHAR(50) NOT NULL DEFAULT 'ANNOUNCEMENT',
                pr_title VARCHAR(255) NOT NULL,
                pr_message TEXT NOT NULL,
                pr_is_read TINYINT(1) DEFAULT 0,
                pr_is_deleted TINYINT(1) DEFAULT 0,
                pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                pr_related_id VARCHAR(100) NULL,
                pr_action_route VARCHAR(100) NULL,
                INDEX idx_notif_user (pr_user_id, pr_is_read, pr_is_deleted),
                INDEX idx_notif_emp (pr_employee_id, pr_is_read, pr_is_deleted)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        `));
    } catch (e) {
        console.error('[Notification DB] Table creation notice:', e);
    }
}

/**
 * Creates a new notification for a specific user or employee.
 * @param {Object} params
 * @param {number|string|null} [params.userId]
 * @param {number|string|null} [params.employeeId]
 * @param {number|string} [params.companyId]
 * @param {string} [params.category]
 * @param {string} params.title
 * @param {string} params.message
 * @param {string|null} [params.relatedId]
 * @param {string|null} [params.actionRoute]
 */
export async function createNotification({
    userId = null,
    employeeId = null,
    companyId = 1,
    category = 'ANNOUNCEMENT',
    title,
    message,
    relatedId = null,
    actionRoute = null
}) {
    try {
        await ensureNotificationsTable();

        // Prevent duplicate delivery for exact same event (same title & message)
        if (relatedId) {
            const userCond = userId ? 'pr_user_id = ?' : 'pr_user_id IS NULL';
            const empCond = employeeId ? 'pr_employee_id = ?' : 'pr_employee_id IS NULL';
            const queryParams = [];
            if (userId) queryParams.push(userId);
            if (employeeId) queryParams.push(employeeId);
            queryParams.push(companyId, category, title, message, relatedId);

            const existing = await executeQuery(`
                SELECT pr_notification_id FROM pr_notifications
                WHERE ${userCond} AND ${empCond}
                  AND (pr_company_id = ? OR pr_company_id IS NULL)
                  AND pr_category = ?
                  AND pr_title = ?
                  AND pr_message = ?
                  AND pr_related_id = ?
                  AND pr_is_deleted = 0
                LIMIT 1
            `, queryParams);

            if (existing && existing.length > 0) {
                return existing[0].pr_notification_id;
            }
        }

        const res = await executeQuery(`
            INSERT INTO pr_notifications (
                pr_user_id, pr_employee_id, pr_company_id,
                pr_category, pr_title, pr_message,
                pr_is_read, pr_is_deleted, pr_created_at,
                pr_related_id, pr_action_route
            ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, NOW(), ?, ?)
        `, [userId, employeeId, companyId, category, title, message, relatedId, actionRoute]);

        return res.insertId;
    } catch (e) {
        console.error('[Notification System] Failed to create notification:', e);
        return null;
    }
}

/**
 * Auto-seeds initial realistic notifications for a user/employee if they currently have 0 notifications.
 */
export async function autoSeedInitialNotifications(userId, employeeId, companyId = 1) {
    try {
        await ensureNotificationsTable();

        const now = new Date();
        const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        const twoDaysAgo = new Date(now.getTime() - 48 * 60 * 60 * 1000);
        const threeDaysAgo = new Date(now.getTime() - 72 * 60 * 60 * 1000);

        // 1. Check & seed personal notifications if user has none
        const existingPersonal = await executeQuery(`
            SELECT COUNT(*) as count FROM pr_notifications
            WHERE (pr_user_id = ? OR (pr_employee_id = ? AND pr_employee_id IS NOT NULL))
              AND pr_is_deleted = 0
        `, [userId, employeeId || -1]);

        if (existingPersonal[0]?.count === 0) {
            let empCode = '';
            if (employeeId) {
                const empRes = await executeQuery('SELECT pr_employee_code FROM pr_employee_master WHERE id = ?', [employeeId]);
                if (empRes[0]?.pr_employee_code) empCode = empRes[0].pr_employee_code;
            }

            const personalItems = [
                {
                    category: 'PAYROLL',
                    title: 'September 2026 Payslip Available',
                    message: `Your salary slip for September 2026${empCode ? ` (${empCode})` : ''} has been processed and is ready for download in My Payslips.`,
                    actionRoute: 'Payroll',
                    time: yesterday,
                },
                {
                    category: 'LEAVE',
                    title: 'Leave Entitlement Allocated',
                    message: 'Your 2026 annual leave entitlement (12 Casual/Paid Days) has been allocated to your profile balance.',
                    actionRoute: 'Leave',
                    time: twoDaysAgo,
                }
            ];

            for (const item of personalItems) {
                await executeQuery(`
                    INSERT INTO pr_notifications (
                        pr_user_id, pr_employee_id, pr_company_id,
                        pr_category, pr_title, pr_message,
                        pr_is_read, pr_is_deleted, pr_created_at,
                        pr_action_route
                    ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
                `, [userId, employeeId, companyId, item.category, item.title, item.message, item.time, item.actionRoute]);
            }
        }

        // 2. Check & seed company-wide announcements if company has none
        const existingCompany = await executeQuery(`
            SELECT COUNT(*) as count FROM pr_notifications
            WHERE pr_company_id = ?
              AND pr_category IN ('ANNOUNCEMENT', 'COMPANY')
              AND pr_is_deleted = 0
        `, [companyId]);

        if (existingCompany[0]?.count === 0) {
            const companyItems = [
                {
                    category: 'ANNOUNCEMENT',
                    title: 'Welcome to Pay+ Mobile Client',
                    message: 'Welcome to the Pay+ Employee Portal. Manage your attendance, view monthly salary breakdown, and track leave requests seamlessly.',
                    actionRoute: 'Home',
                    time: twoDaysAgo,
                },
                {
                    category: 'COMPANY',
                    title: 'Company Policy & Annual Holidays 2026',
                    message: 'The official company holiday calendar for 2026 and updated workplace guidelines are now available for all staff members.',
                    actionRoute: 'Home',
                    time: threeDaysAgo,
                },
                {
                    category: 'TEAM',
                    title: 'Team Attendance & Shift Operations',
                    message: 'Monthly shift roster and biometric attendance records for your team have been synchronized.',
                    actionRoute: 'Attendance',
                    time: yesterday,
                }
            ];

            for (const item of companyItems) {
                await executeQuery(`
                    INSERT INTO pr_notifications (
                        pr_user_id, pr_employee_id, pr_company_id,
                        pr_category, pr_title, pr_message,
                        pr_is_read, pr_is_deleted, pr_created_at,
                        pr_action_route
                    ) VALUES (NULL, NULL, ?, ?, ?, ?, 0, 0, ?, ?)
                `, [companyId, item.category, item.title, item.message, item.time, item.actionRoute]);
            }
        }
    } catch (e) {
        console.error('[Notification System] Auto-seed error:', e);
    }
}
