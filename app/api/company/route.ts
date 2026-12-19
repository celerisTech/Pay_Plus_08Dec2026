import { NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader, DBConnection, runWithDatabase, ensureCompanyAutoSundayCol, ensureCompanyRoundingCol, ensureCompanySalaryPrepCols, ensureCompanyAttendanceSettingsCols, ensureCompanySalaryComponentsConfigCol } from '@/lib/db';
import { verifyAuth, checkPermission } from '../utils/auth';
import { ensureCelerisSchema, provisionCompanyDatabase, findCompaniesByMobileOrUsername, hasBusinessIdColumn } from '@/lib/celeris-licensing';
import { sanitizeDatabaseName } from '@/lib/offline-db-provisioner';
import { getDbConfig } from '@/lib/db-config';
import { parseCompanyWritePayload, toNullableString, toNullableBoolInt } from '@/lib/payload-parsers';
import { normalizeHolidayDateStr, parseAutoSundayHistory } from '@/lib/holiday-utils';
import { logActivity } from '@/lib/activity-logger';
import { ensureOnce } from '@/lib/ensure-once';
import { parseExportFormats, serializeExportFormats } from '@/lib/export-formats';
import { parseCompanySalaryComponentsConfig, serializeCompanySalaryComponentsConfig, validateCompanySalaryComponentsConfig } from '@/lib/salary-components-config';
import { normalizeCompanyDeviceAccess } from '@/lib/device-access';

export const dynamic = 'force-dynamic';

async function ensureCompanyTanCol(db: typeof pool) {
    try {
        await ensureOnce('pr_company_master:pr_tan_number', async () => {
            const [cols] = await db.query<RowDataPacket[]>(
                `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pr_company_master' AND COLUMN_NAME = 'pr_tan_number'
                 LIMIT 1`
            );
            if (cols.length === 0) {
                await db.query(`ALTER TABLE pr_company_master ADD COLUMN pr_tan_number VARCHAR(20) NULL DEFAULT NULL`);
            }
        });
    } catch {}
}

async function ensureCompanyExportFormatsCol(db: typeof pool) {
    try {
        await ensureOnce('pr_company_master:pr_export_formats', async () => {
            const [cols] = await db.query<RowDataPacket[]>(
                `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pr_company_master' AND COLUMN_NAME = 'pr_export_formats'
                 LIMIT 1`
            );
            if (cols.length === 0) {
                await db.query(`ALTER TABLE pr_company_master ADD COLUMN pr_export_formats TEXT NULL DEFAULT NULL`);
            }
        });
    } catch {}
}

export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = await checkPermission(user, 'COMPANY', 'create');
    if (!hasPermissionFlag) {
        return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
    }

    try {
        const data = await request.json();
        const currentDbConfig = getDbConfig();

        const parsed = parseCompanyWritePayload(data);
        if (!parsed.ok) {
            return NextResponse.json({ success: false, message: parsed.message }, { status: 400 });
        }
        const companyPayload = parsed.data;
        const parsedSalaryConfig = parseCompanySalaryComponentsConfig(data.pr_salary_components_config);
        if (parsedSalaryConfig) {
            const cfgCheck = validateCompanySalaryComponentsConfig(parsedSalaryConfig);
            if (!cfgCheck.valid) {
                return NextResponse.json({ success: false, message: cfgCheck.errors[0] }, { status: 400 });
            }
        }

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        // 1. Generate unique non-colliding database name & sync to celeris_payroll FIRST to get masterCompanyId
        let companyDbName = sanitizeDatabaseName(companyPayload.pr_company_name, data.pr_created_by || user?.username);
        let masterCompanyId: number | null = null;
        try {
            const masterPool = await ensureCelerisSchema();
            const cleanBase = companyDbName.slice(0, 52).replace(/_+$/g, '');
            for (let attempt = 0; attempt < 25; attempt++) {
                const suffix = attempt === 0 ? '' : `_${attempt + 1}`;
                const candidate = `${attempt === 0 ? companyDbName : cleanBase}${suffix}`.slice(0, 60);
                const [existingDbRows]: any = await masterPool.query(
                    'SELECT id FROM payroll_companies WHERE db_name = ? LIMIT 1',
                    [candidate]
                );
                if (!existingDbRows || existingDbRows.length === 0) {
                    companyDbName = candidate;
                    break;
                }
            }

            const [cIns]: any = await masterPool.query(
                `INSERT INTO payroll_companies (company_name, owner_name, phone_number, email, db_name, db_user, db_pass, db_host)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    companyPayload.pr_company_name,
                    toNullableString(data.pr_created_by) || user?.username || null,
                    companyPayload.pr_phone,
                    companyPayload.pr_email,
                    companyDbName,
                    currentDbConfig.user,
                    currentDbConfig.password,
                    currentDbConfig.host
                ]
            );
            masterCompanyId = cIns?.insertId || null;
            if (masterCompanyId && user?.userId) {
                try {
                    await masterPool.query(
                        `INSERT INTO payroll_business_members (business_id, user_id, role, permissions, is_active)
                         VALUES (?, ?, 'Owner', '*', 1)`,
                        [masterCompanyId, user.userId]
                    );
                } catch {}
            }
            console.log(`[Company API] Synced '${companyPayload.pr_company_name}' with DB '${companyDbName}' to celeris_payroll.payroll_companies (ID: ${masterCompanyId}).`);
        } catch (celerisErr) {
            console.error('[Company API] Warning syncing company to celeris_payroll:', celerisErr);
        }

        // 2. Automatically create & provision the dedicated company database
        console.log(`[Company API] Provisioning dedicated database '${companyDbName}' for company '${companyPayload.pr_company_name}'...`);
        try {
            await provisionCompanyDatabase({
                db_host: currentDbConfig.host,
                db_user: currentDbConfig.user,
                db_pass: currentDbConfig.password,
                db_name: companyDbName,
                port: currentDbConfig.port
            });
            console.log(`[Company API] Dedicated database '${companyDbName}' created and schema initialized.`);
        } catch (dbErr) {
            console.error(`[Company API] Error provisioning database '${companyDbName}':`, dbErr);
        }

        const baseValues = [
            companyPayload.pr_company_code,
            companyPayload.pr_company_name,
            companyPayload.pr_email,
            companyPayload.pr_phone,
            companyPayload.pr_website,
            companyPayload.pr_address_line1,
            companyPayload.pr_address_line2,
            companyPayload.pr_city,
            companyPayload.pr_district,
            companyPayload.pr_state,
            companyPayload.pr_country,
            companyPayload.pr_pincode,
            companyPayload.pr_pan_number,
            companyPayload.pr_tan_number,
            companyPayload.pr_gst_number,
            companyPayload.pr_pf_number,
            companyPayload.pr_esi_number,
            companyPayload.pr_esi_limit,
            companyPayload.pr_esi_employer_percent,
            companyPayload.pr_incorporation_date,
            companyPayload.pr_logo_url,
            companyPayload.pr_payslip_format,
            companyPayload.pr_working_days_per_month,
            companyPayload.pr_salary_calculation_basis,
            companyPayload.pr_net_payable_rounding,
            companyPayload.pr_salary_prep_day,
            companyPayload.pr_salary_prep_month_type,
            companyPayload.pr_salary_prep_week_day,
            companyPayload.pr_daily_prep_cycle,
            companyPayload.pr_hourly_prep_cycle,
            serializeExportFormats(data.pr_export_formats),
            serializeCompanySalaryComponentsConfig(data.pr_salary_components_config),
            toNullableBoolInt(data.pr_auto_sunday_week_off) ?? 0,
            normalizeHolidayDateStr(data.pr_auto_sunday_week_off_until) || null,
            (toNullableBoolInt(data.pr_auto_sunday_week_off) ?? 0) === 1 ? '[{"from":null,"to":null}]' : '[]',
            companyPayload.pr_device_access,
            companyPayload.pr_enable_24h_duty_split,
            companyPayload.pr_protect_manual_attendance_sync,
            companyPayload.pr_full_day_hours,
            now,
            toNullableString(data.pr_created_by) || user?.username || null,
            1
        ];

        const insertCompanyRecord = async (explicitCompanyId: number | null, businessId: number | null): Promise<number> => {
            await ensureCompanyAutoSundayCol(pool);
            await ensureCompanyRoundingCol(pool);
            await ensureCompanySalaryPrepCols(pool);
            await ensureCompanyAttendanceSettingsCols(pool);
            await ensureCompanyExportFormatsCol(pool);
            await ensureCompanySalaryComponentsConfigCol(pool);
            await ensureCompanyTanCol(pool);
            const includeBusinessId = businessId ? await hasBusinessIdColumn(pool) : false;
            const cols = [
                ...(explicitCompanyId ? ['pr_company_id'] : []),
                ...(includeBusinessId ? ['business_id'] : []),
                'pr_company_code', 'pr_company_name', 'pr_email', 'pr_phone',
                'pr_website', 'pr_address_line1', 'pr_address_line2', 'pr_city', 'pr_district', 'pr_state',
                'pr_country', 'pr_pincode', 'pr_pan_number', 'pr_tan_number', 'pr_gst_number', 'pr_pf_number',
                'pr_esi_number', 'pr_esi_limit', 'pr_esi_employer_percent', 'pr_incorporation_date',
                'pr_logo_url', 'pr_payslip_format', 'pr_working_days_per_month', 'pr_salary_calculation_basis',
                'pr_net_payable_rounding',
                'pr_salary_prep_day', 'pr_salary_prep_month_type',
                'pr_salary_prep_week_day', 'pr_daily_prep_cycle', 'pr_hourly_prep_cycle', 'pr_export_formats', 'pr_salary_components_config',
                'pr_auto_sunday_week_off', 'pr_auto_sunday_week_off_until', 'pr_auto_sunday_week_off_history', 'pr_device_access',
                'pr_enable_24h_duty_split', 'pr_protect_manual_attendance_sync',
                'pr_full_day_hours', 'pr_created_at', 'pr_created_by', 'pr_is_active'
            ];
            const vals = [
                ...(explicitCompanyId ? [explicitCompanyId] : []),
                ...(includeBusinessId ? [businessId] : []),
                ...baseValues
            ];
            const placeholders = vals.map(() => '?').join(', ');
            const [insRes] = await pool.query<ResultSetHeader>(
                `INSERT INTO pr_company_master (${cols.join(', ')}) VALUES (${placeholders})`,
                vals
            );
            const insertedCompanyId = explicitCompanyId || insRes.insertId;
            try {
                const [compRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_company_master WHERE pr_company_id = ? LIMIT 1', [insertedCompanyId]);
                await logActivity(
                    insertedCompanyId,
                    'Company Master',
                    'pr_company_master',
                    insertedCompanyId,
                    'INSERT',
                    null,
                    compRows[0] || companyPayload,
                    user?.userId ? String(user.userId) : (data.pr_created_by || user?.username || 'SYSTEM'),
                    null,
                    'pr_company_master_activity_logs'
                );
            } catch {}
            return insertedCompanyId;
        };

        // 3. Provision pr_company_master (with pr_company_id = masterCompanyId) and owner user inside new dedicated DB
        try {
            await runWithDatabase(companyDbName, async () => {
                const newTenantCompId = await insertCompanyRecord(masterCompanyId, masterCompanyId);
                try {
                    await pool.query(`
                        INSERT INTO pr_license_registry (pr_license_key, pr_expiry_date, pr_is_active, pr_created_at)
                        VALUES ('PROVISIONED-TENANT-LICENSE', DATE_ADD(NOW(), INTERVAL 1 YEAR), 1, NOW())
                        ON DUPLICATE KEY UPDATE pr_is_active = 1
                    `);
                    if (user?.username) {
                        const [existingOwner]: any = await pool.query('SELECT pr_user_id FROM pr_users WHERE pr_username = ?', [user.username]);
                        if (!existingOwner || existingOwner.length === 0) {
                            const [ownerRes]: any = await pool.query(`
                                INSERT INTO pr_users (pr_company_id, pr_username, pr_role, pr_email, pr_phone, pr_is_active, pr_created_at)
                                VALUES (?, ?, 'Owner', ?, ?, 1, NOW())
                            `, [newTenantCompId, user.username, companyPayload.pr_email || null, companyPayload.pr_phone || null]);
                            await logActivity(
                                newTenantCompId,
                                'User Management',
                                'pr_users',
                                ownerRes?.insertId || user.username,
                                'INSERT',
                                null,
                                { pr_company_id: newTenantCompId, pr_username: user.username, pr_role: 'Owner', pr_email: companyPayload.pr_email || null, pr_phone: companyPayload.pr_phone || null },
                                user?.userId ? String(user.userId) : (user.username || 'SYSTEM'),
                                null,
                                'pr_users_activity_logs'
                            );
                        }
                    }
                } catch {}
            });
            console.log(`[Company API] Successfully initialized pr_company_master in dedicated DB '${companyDbName}' (companyId: ${masterCompanyId}).`);
        } catch (dbInitErr) {
            console.warn(`[Company API] Notice initializing pr_company_master in '${companyDbName}':`, dbInitErr);
        }

        const targetDb = request.headers.get('x-database-name')?.trim() || user?.dbName;
        const insertIntoActiveTenant = async () => {
            let companyId: number;
            if (targetDb && targetDb === companyDbName && masterCompanyId) {
                companyId = masterCompanyId;
            } else {
                let canUseExplicitId = Boolean(masterCompanyId);
                if (masterCompanyId) {
                    const [idConflict]: any = await pool.query(
                        'SELECT pr_company_id FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
                        [masterCompanyId]
                    );
                    if (idConflict && idConflict.length > 0) {
                        canUseExplicitId = false;
                    }
                }
                companyId = await insertCompanyRecord(canUseExplicitId ? masterCompanyId : null, masterCompanyId);
            }

            /* ---------------- Bank Details ---------------- */
            const hasBankData = data.bankDetails && (
                data.bankDetails.pr_bank_name ||
                data.bankDetails.pr_account_number ||
                data.bankDetails.pr_ifsc_code ||
                data.bankDetails.pr_upi_number
            );

            if (hasBankData) {
                const bankQuery = `
                    INSERT INTO pr_company_bank_details (
                        pr_company_id, pr_bank_name, pr_branch_name,
                        pr_account_number, pr_ifsc_code, pr_upi_number,
                        pr_to_designation, pr_to_bank_name, pr_to_branch_name,
                        pr_created_at, pr_created_by
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `;

                const [bankInsRes] = await pool.query<ResultSetHeader>(bankQuery, [
                    companyId,
                    data.bankDetails.pr_bank_name || null,
                    data.bankDetails.pr_branch_name || null,
                    data.bankDetails.pr_account_number || null,
                    data.bankDetails.pr_ifsc_code || null,
                    data.bankDetails.pr_upi_number || null,
                    data.bankDetails.pr_to_designation || null,
                    data.bankDetails.pr_to_bank_name || null,
                    data.bankDetails.pr_to_branch_name || null,
                    now,
                    data.pr_created_by || 'SYSTEM'
                ]);
                try {
                    const [bankRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_company_bank_details WHERE pr_bank_detail_id = ? LIMIT 1', [bankInsRes.insertId]);
                    await logActivity(
                        companyId,
                        'Company Bank Details',
                        'pr_company_bank_details',
                        bankInsRes.insertId,
                        'INSERT',
                        null,
                        bankRows[0] || data.bankDetails,
                        user?.userId ? String(user.userId) : (data.pr_created_by || user?.username || 'SYSTEM'),
                        null,
                        'pr_company_bank_details_activity_logs'
                    );
                } catch {}
            }

            return companyId;
        };

        const companyId = targetDb
            ? await runWithDatabase(targetDb, insertIntoActiveTenant)
            : await insertIntoActiveTenant();

        const res = NextResponse.json({
            success: true,
            message: 'Company created successfully',
            companyId
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Company creation error:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = await checkPermission(user, 'COMPANY', 'view');
    if (!hasPermissionFlag) {
        return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
    }

    try {
        const targetDb = request.headers.get('x-database-name')?.trim() || user?.dbName;

        const handleGet = async () => {
            await ensureCompanyAutoSundayCol(pool);
            await ensureCompanyRoundingCol(pool);
            await ensureCompanySalaryPrepCols(pool);
            await ensureCompanyAttendanceSettingsCols(pool);
            await ensureCompanyExportFormatsCol(pool);
            await ensureCompanySalaryComponentsConfigCol(pool);
            const isRootSuperAdmin = user.userId === 1 || 
                                     user.is_super_admin === 1 || 
                                     user.role?.toLowerCase() === 'super admin' ||
                                     (user.role?.toLowerCase() === 'owner' && !user.companyId);

            const { searchParams } = new URL(request.url);
            const isLite = searchParams.get('lite') === 'true' || searchParams.get('includeAvailable') === 'false';
            const reqCompanyId = searchParams.get('companyId') || searchParams.get('company_id') || request.headers.get('x-company-id');
            const effectiveCompanyId = reqCompanyId ? parseInt(reqCompanyId) : (!isRootSuperAdmin && user.companyId ? user.companyId : null);

            let whereClause = 'WHERE c.pr_is_active = 1';
            const queryParams: any[] = [];

            if (effectiveCompanyId) {
                whereClause += ' AND c.pr_company_id = ?';
                queryParams.push(effectiveCompanyId);
            }

            const totalEmployeesSelect = isLite
                ? '0 AS total_employees'
                : '(SELECT COUNT(*) FROM pr_employee_master e WHERE e.pr_company_id = c.pr_company_id AND e.pr_is_active = 1) AS total_employees';

            const querySql = `
                SELECT c.*, 
                       b.pr_bank_detail_id, b.pr_bank_name, b.pr_branch_name, b.pr_account_number, 
                       b.pr_ifsc_code, b.pr_upi_number, b.pr_to_designation, b.pr_to_bank_name, b.pr_to_branch_name,
                       ${totalEmployeesSelect}
                FROM pr_company_master c
                LEFT JOIN pr_company_bank_details b ON c.pr_company_id = b.pr_company_id
                ${whereClause}
                ORDER BY c.pr_company_id ASC
            `;

            const [initialRows]: any = await pool.query(querySql, queryParams);
            let rows = initialRows;
            if ((!rows || rows.length === 0) && effectiveCompanyId) {
                const [allRows]: any = await pool.query(`
                    SELECT c.*, 
                           b.pr_bank_detail_id, b.pr_bank_name, b.pr_branch_name, b.pr_account_number, 
                           b.pr_ifsc_code, b.pr_upi_number, b.pr_to_designation, b.pr_to_bank_name, b.pr_to_branch_name,
                           ${totalEmployeesSelect}
                    FROM pr_company_master c
                    LEFT JOIN pr_company_bank_details b ON c.pr_company_id = b.pr_company_id
                    WHERE c.pr_is_active = 1
                    ORDER BY c.pr_company_id ASC
                `);
                rows = allRows;
            }

            const companies = rows.map((r: any) => ({
                pr_company_id: r.pr_company_id,
                business_id: r.business_id,
                pr_company_code: r.pr_company_code,
                pr_company_name: r.pr_company_name,
                total_employees: r.total_employees || 0,
                pr_email: r.pr_email,
                pr_phone: r.pr_phone,
                pr_website: r.pr_website,
                pr_address_line1: r.pr_address_line1,
                pr_address_line2: r.pr_address_line2,
                pr_city: r.pr_city,
                pr_district: r.pr_district,
                pr_state: r.pr_state,
                pr_country: r.pr_country,
                pr_pincode: r.pr_pincode,
                pr_pan_number: r.pr_pan_number,
                pr_tan_number: r.pr_tan_number || null,
                pr_gst_number: r.pr_gst_number,
                pr_pf_number: r.pr_pf_number,
                pr_esi_number: r.pr_esi_number,
                pr_esi_limit: r.pr_esi_limit,
                pr_esi_employer_percent: r.pr_esi_employer_percent,
                pr_incorporation_date: r.pr_incorporation_date,
                pr_logo_url: r.pr_logo_url,
                pr_payslip_format: r.pr_payslip_format,
                pr_working_days_per_month: r.pr_working_days_per_month,
                pr_salary_calculation_basis: r.pr_salary_calculation_basis,
                pr_net_payable_rounding: r.pr_net_payable_rounding || 'none',
                pr_salary_prep_day: r.pr_salary_prep_day ?? null,
                pr_salary_prep_month_type: r.pr_salary_prep_month_type === 'previous' ? 'previous' : 'current',
                pr_salary_prep_week_day: r.pr_salary_prep_week_day || null,
                pr_daily_prep_cycle: r.pr_daily_prep_cycle === 'Weekly' ? 'Weekly' : 'Monthly',
                pr_hourly_prep_cycle: r.pr_hourly_prep_cycle === 'Weekly' ? 'Weekly' : 'Monthly',
                pr_export_formats: parseExportFormats(r.pr_export_formats),
                pr_salary_components_config: parseCompanySalaryComponentsConfig(r.pr_salary_components_config),
                pr_auto_sunday_week_off: Number(r.pr_auto_sunday_week_off || 0) === 1 ? 1 : 0,
                pr_auto_sunday_week_off_until: normalizeHolidayDateStr(r.pr_auto_sunday_week_off_until) || null,
                pr_auto_sunday_week_off_history: parseAutoSundayHistory(r.pr_auto_sunday_week_off_history),
                pr_device_access: normalizeCompanyDeviceAccess(r.pr_device_access),
                pr_enable_24h_duty_split: Number(r.pr_enable_24h_duty_split || 0) === 1 ? 1 : 0,
                pr_protect_manual_attendance_sync: Number(r.pr_protect_manual_attendance_sync || 0) === 1 ? 1 : 0,
                pr_full_day_hours: r.pr_full_day_hours,
                pr_is_active: r.pr_is_active,
                bankDetails: r.pr_bank_detail_id ? {
                    pr_bank_name: r.pr_bank_name,
                    pr_branch_name: r.pr_branch_name,
                    pr_account_number: r.pr_account_number,
                    pr_ifsc_code: r.pr_ifsc_code,
                    pr_upi_number: r.pr_upi_number,
                    pr_to_designation: r.pr_to_designation,
                    pr_to_bank_name: r.pr_to_bank_name,
                    pr_to_branch_name: r.pr_to_branch_name,
                } : null
            }));

            // Retrieve all available companies for this user across Master DB (skipped in lite mode)
            let availableCompanies: any[] = [];
            if (!isLite) {
                try {
                    let identifier = user.phone || user.mobile;
                    if (!identifier && user.userId) {
                        try {
                            const [uRows]: any = await pool.query('SELECT pr_phone FROM pr_users WHERE pr_user_id = ? LIMIT 1', [user.userId]);
                            if (uRows && uRows.length > 0 && uRows[0].pr_phone) {
                                identifier = uRows[0].pr_phone;
                            }
                        } catch {}
                    }
                    const isPhoneLookup = Boolean(identifier && String(identifier).replace(/\D/g, '').length >= 10);
                    if (!identifier) {
                        identifier = user.username;
                    }

                    if (identifier) {
                        const masterCompsRaw = await findCompaniesByMobileOrUsername(identifier);
                        const masterComps = (!isPhoneLookup && targetDb && Array.isArray(masterCompsRaw))
                            ? masterCompsRaw.filter(c => c.db_name === targetDb)
                            : masterCompsRaw;
                        if (masterComps && masterComps.length > 0) {
                            availableCompanies = await Promise.all(masterComps.map(async (c) => {
                                let empCount = 0;
                                let fullDetails: any = {};
                                if (c.db_name) {
                                    await runWithDatabase(
                                        {
                                            database: c.db_name,
                                            host: c.db_host || undefined,
                                            user: c.db_user || undefined,
                                            password: c.db_pass !== undefined && c.db_pass !== null ? c.db_pass : undefined,
                                        },
                                        async () => {
                                            try {
                                                const [cntRows]: any = await pool.query('SELECT COUNT(*) as cnt FROM pr_employee_master WHERE pr_is_active = 1');
                                                empCount = cntRows && cntRows[0] ? Number(cntRows[0].cnt || 0) : 0;
                                            } catch {}
                                            try {
                                                const [detRows]: any = await pool.query('SELECT * FROM pr_company_master LIMIT 1');
                                                if (detRows && detRows[0]) fullDetails = detRows[0];
                                            } catch {}
                                        }
                                    );
                                }
                                return {
                                    ...fullDetails,
                                    pr_auto_sunday_week_off: Number(fullDetails.pr_auto_sunday_week_off || 0) === 1 ? 1 : 0,
                                    pr_auto_sunday_week_off_until: normalizeHolidayDateStr(fullDetails.pr_auto_sunday_week_off_until) || null,
                                    pr_auto_sunday_week_off_history: parseAutoSundayHistory(fullDetails.pr_auto_sunday_week_off_history),
                                    pr_device_access: normalizeCompanyDeviceAccess(fullDetails.pr_device_access),
                                    id: c.company_id,
                                    pr_company_id: c.company_id,
                                    name: c.company_name || fullDetails.pr_company_name,
                                    pr_company_name: c.company_name || fullDetails.pr_company_name,
                                    code: c.company_code || fullDetails.pr_company_code || '',
                                    pr_company_code: c.company_code || fullDetails.pr_company_code || '',
                                    total_employees: empCount,
                                    db_name: c.db_name,
                                    owner_name: c.owner_name || fullDetails.owner_name || ''
                                };
                            }));
                        }
                    }
                } catch (e) {
                    console.warn('[Company API] Master DB available companies notice:', e);
                }
            }

            const res = NextResponse.json({ 
                success: true, 
                data: companies,
                availableCompanies
            });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        };

        return targetDb ? await runWithDatabase(targetDb, handleGet) : await handleGet();
    } catch (error: any) {
        console.error('Fetch companies error:', error);
        return NextResponse.json({
            success: false,
            message: error.message
        }, { status: 500 });
    }
}
