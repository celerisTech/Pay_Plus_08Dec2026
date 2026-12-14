import { NextResponse, NextRequest } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader, ensureCompanyBranchCodeCol, ensureCompanyRoundingCol, ensureCompanySalaryPrepCols, ensureCompanyAttendanceSettingsCols, ensureCompanySalaryComponentsConfigCol, runWithDatabase } from '@/lib/db';
import { logActivity } from '@/lib/activity-logger';
import { parseCompanyWritePayload } from '@/lib/payload-parsers';
import { parseExportFormats, serializeExportFormats } from '@/lib/export-formats';
import { parseCompanySalaryComponentsConfig, serializeCompanySalaryComponentsConfig, validateCompanySalaryComponentsConfig } from '@/lib/salary-components-config';
import { normalizeCompanyDeviceAccess } from '@/lib/device-access';

export const dynamic = "force-dynamic";

async function ensureCompanyTanCol(db: typeof pool) {
    try {
        const [cols] = await db.query<RowDataPacket[]>(
            `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pr_company_master' AND COLUMN_NAME = 'pr_tan_number'
             LIMIT 1`
        );
        if (cols.length === 0) {
            await db.query(`ALTER TABLE pr_company_master ADD COLUMN pr_tan_number VARCHAR(20) NULL DEFAULT NULL`);
        }
    } catch {}
}

async function ensureCompanyExportFormatsCol(db: typeof pool) {
    try {
        const [cols] = await db.query<RowDataPacket[]>(
            `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pr_company_master' AND COLUMN_NAME = 'pr_export_formats'
             LIMIT 1`
        );
        if (cols.length === 0) {
            await db.query(`ALTER TABLE pr_company_master ADD COLUMN pr_export_formats TEXT NULL DEFAULT NULL`);
        }
    } catch {}
}

/**
 * GET /api/company/[id]
 * Get company by ID
 */
export async function GET(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { verifyAuth, checkPermission } = await import('@/app/api/utils/auth');
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated || !user) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canViewCompany = await checkPermission(user, 'COMPANY', 'view');
        if (!canViewCompany) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const targetDb = request.headers.get('x-database-name')?.trim() || user?.dbName;
        const runGet = async () => {
            await ensureCompanyBranchCodeCol(pool);
            await ensureCompanyRoundingCol(pool);
            await ensureCompanySalaryPrepCols(pool);
            await ensureCompanyAttendanceSettingsCols(pool);
            await ensureCompanyExportFormatsCol(pool);
            await ensureCompanySalaryComponentsConfigCol(pool);
            const { id: companyId } = await params;

            if (!companyId) {
                return NextResponse.json({
                    success: false,
                    message: 'Company ID is required'
                }, { status: 400 });
            }

            const [rows] = await pool.query<RowDataPacket[]>(
                'SELECT * FROM pr_company_master WHERE pr_company_id = ?',
                [parseInt(companyId)]
            );

            if (rows.length === 0) {
                return NextResponse.json({
                    success: false,
                    message: 'Company not found'
                }, { status: 404 });
            }

            const [bankRows]: any = await pool.query(
                'SELECT * FROM pr_company_bank_details WHERE pr_company_id = ? LIMIT 1',
                [parseInt(companyId)]
            );

            const res = NextResponse.json({
                success: true,
                data: {
                    ...rows[0],
                    pr_device_access: normalizeCompanyDeviceAccess(rows[0].pr_device_access),
                    pr_enable_24h_duty_split: Number(rows[0].pr_enable_24h_duty_split || 0) === 1 ? 1 : 0,
                    pr_protect_manual_attendance_sync: Number(rows[0].pr_protect_manual_attendance_sync || 0) === 1 ? 1 : 0,
                    pr_export_formats: parseExportFormats(rows[0].pr_export_formats),
                    pr_salary_components_config: parseCompanySalaryComponentsConfig(rows[0].pr_salary_components_config),
                    bankDetails: bankRows[0] || null
                }
            });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        };

        return targetDb ? await runWithDatabase(targetDb, runGet) : await runGet();
    } catch (error: any) {
        console.error('Error fetching company:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error fetching company'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

/**
 * PUT /api/company/[id]
 * Update company by ID
 */
export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { verifyAuth, checkPermission } = await import('@/app/api/utils/auth');
        const authResult = verifyAuth(request);
        console.log('[API/Company] Auth Result:', authResult);
        const { authenticated, user } = authResult;
        if (!authenticated || !user) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const targetDb = request.headers.get('x-database-name')?.trim() || user?.dbName;

        const runPut = async () => {
            await ensureCompanyBranchCodeCol(pool);
            await ensureCompanySalaryPrepCols(pool);
            await ensureCompanyAttendanceSettingsCols(pool);
            await ensureCompanyExportFormatsCol(pool);
            await ensureCompanySalaryComponentsConfigCol(pool);
            await ensureCompanyTanCol(pool);
            const hasEditPermission = await checkPermission(user, 'COMPANY', 'edit');
            if (!hasEditPermission) {
                console.warn(`[API/Company] Permission denied: User '${user.username}' cannot edit company.`);
                return NextResponse.json({ success: false, message: 'Permission denied: You do not have permission to edit company profile.' }, { status: 403 });
            }
            const updatedBy = user.userId ? String(user.userId) : user.username;
            console.log('[API/Company] updatedBy determined as:', updatedBy);

        const { id: companyId } = await params;
        const data = await request.json();

        if (!companyId) {
            return NextResponse.json({
                success: false,
                message: 'Company ID is required'
            }, { status: 400 });
        }

        const parsed = parseCompanyWritePayload(data);
        if (!parsed.ok) {
            return NextResponse.json({
                success: false,
                message: parsed.message
            }, { status: 400 });
        }
        const companyPayload = parsed.data;
        const parsedSalaryConfig = parseCompanySalaryComponentsConfig(data.pr_salary_components_config);
        if (parsedSalaryConfig) {
            const cfgCheck = validateCompanySalaryComponentsConfig(parsedSalaryConfig);
            if (!cfgCheck.valid) {
                return NextResponse.json({
                    success: false,
                    message: cfgCheck.errors[0]
                }, { status: 400 });
            }
        }
        await ensureCompanyRoundingCol(pool);
        await ensureCompanySalaryComponentsConfigCol(pool);

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        const [oldCompanyRows] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
            [parseInt(companyId)]
        );
        const oldCompanyData = oldCompanyRows.length > 0 ? oldCompanyRows[0] : null;

        const query = `
            UPDATE pr_company_master SET
                pr_company_code = ?,
                pr_company_name = ?,
                pr_email = ?,
                pr_phone = ?,
                pr_website = ?,
                pr_address_line1 = ?,
                pr_address_line2 = ?,
                pr_city = ?,
                pr_district = ?,
                pr_state = ?,
                pr_country = ?,
                pr_pincode = ?,
                pr_pan_number = ?,
                pr_tan_number = ?,
                pr_gst_number = ?,
                pr_pf_number = ?,
                pr_esi_number = ?,
                pr_esi_limit = ?,
                pr_esi_employer_percent = ?,
                pr_incorporation_date = ?,
                pr_logo_url = ?,
                pr_payslip_format = ?,
                pr_working_days_per_month = ?,
                pr_salary_calculation_basis = ?,
                pr_net_payable_rounding = ?,
                pr_salary_prep_day = ?,
                pr_salary_prep_month_type = ?,
                pr_salary_prep_week_day = ?,
                pr_daily_prep_cycle = ?,
                pr_hourly_prep_cycle = ?,
                pr_export_formats = ?,
                pr_salary_components_config = ?,
                pr_device_access = ?,
                pr_enable_24h_duty_split = ?,
                pr_protect_manual_attendance_sync = ?,
                pr_full_day_hours = ?,
                pr_updated_at = ?,
                pr_updated_by = ?
            WHERE pr_company_id = ?
        `;

        const values = [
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
            companyPayload.pr_device_access,
            companyPayload.pr_enable_24h_duty_split,
            companyPayload.pr_protect_manual_attendance_sync,
            companyPayload.pr_full_day_hours,
            now,
            data.pr_updated_by || updatedBy,
            parseInt(companyId)
        ];

        const [result] = await pool.query<ResultSetHeader>(query, values);

        if (result.affectedRows === 0) {
            const [existingCompany] = await pool.query<RowDataPacket[]>('SELECT pr_company_id FROM pr_company_master WHERE pr_company_id = ?', [parseInt(companyId)]);
            if (existingCompany.length === 0) {
                const res = NextResponse.json({
                    success: false,
                    message: 'Company not found'
                }, { status: 404 });
                res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                res.headers.set('Pragma', 'no-cache');
                res.headers.set('Expires', '0');
                return res;
            }
        }

        const [newCompanyRows] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
            [parseInt(companyId)]
        );
        if (oldCompanyData && newCompanyRows.length > 0) {
            await logActivity(
                parseInt(companyId),
                'Company',
                'pr_company_master',
                companyId,
                'UPDATE',
                oldCompanyData,
                newCompanyRows[0],
                data.pr_updated_by || updatedBy,
                null,
                'pr_company_master_activity_logs'
            );
        }

        /* ---------------- Bank Details ---------------- */
        // Fetch old bank details
        const [oldBankRecords] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_company_bank_details WHERE pr_company_id = ?', [parseInt(companyId)]);
        const oldBankData = oldBankRecords.length > 0 ? oldBankRecords[0] : null;

        // Delete existing bank details
        await pool.query('DELETE FROM pr_company_bank_details WHERE pr_company_id = ?', [parseInt(companyId)]);

        const hasBankData = data.bankDetails && (
            data.bankDetails.pr_bank_name ||
            data.bankDetails.pr_account_number ||
            data.bankDetails.pr_ifsc_code ||
            data.bankDetails.pr_upi_number
        );

        if (oldBankData && !hasBankData) {
            await logActivity(
                parseInt(companyId),
                'Company Bank Details',
                'pr_company_bank_details',
                oldBankData.pr_bank_detail_id,
                'DELETE',
                oldBankData,
                null,
                data.pr_updated_by || updatedBy,
                null,
                'pr_company_bank_details_activity_logs'
            );
        }

        // Insert new bank details if provided
        if (hasBankData) {
            const bankQuery = `
                INSERT INTO pr_company_bank_details (
                    pr_company_id, pr_bank_name, pr_branch_name,
                    pr_account_number, pr_ifsc_code, pr_upi_number, pr_branch_code,
                    pr_to_designation, pr_to_bank_name, pr_to_branch_name,
                    pr_created_at, pr_created_by
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `;

            const [bankResult] = await pool.query<ResultSetHeader>(bankQuery, [
                parseInt(companyId),
                data.bankDetails.pr_bank_name || null,
                data.bankDetails.pr_branch_name || null,
                data.bankDetails.pr_account_number || null,
                data.bankDetails.pr_ifsc_code || null,
                data.bankDetails.pr_upi_number || null,
                data.bankDetails.pr_branch_code || null,
                data.bankDetails.pr_to_designation || null,
                data.bankDetails.pr_to_bank_name || null,
                data.bankDetails.pr_to_branch_name || null,
                now,
                data.pr_updated_by || 'SYSTEM'
            ]);

            const bankId = bankResult.insertId;
            const [newBankRecords] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_company_bank_details WHERE pr_bank_detail_id = ?', [bankId]);

            if (newBankRecords.length > 0) {
                await logActivity(
                    parseInt(companyId),
                    'Company Bank Details',
                    'pr_company_bank_details',
                    bankId,
                    oldBankData ? 'UPDATE' : 'INSERT',
                    oldBankData || null,
                    newBankRecords[0],
                    data.pr_updated_by || updatedBy,
                    null,
                    'pr_company_bank_details_activity_logs'
                );
            }
        }

        const res = NextResponse.json({
            success: true,
            message: 'Company updated successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
        };

        return targetDb ? await runWithDatabase(targetDb, runPut) : await runPut();
    } catch (error: any) {
        console.error('Company update error:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error updating company'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

/**
 * DELETE /api/company/[id]
 * Deactivate / Soft delete company by ID
 */
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { verifyAuth, checkPermission } = await import('@/app/api/utils/auth');
        const authResult = verifyAuth(request);
        const { authenticated, user } = authResult;

        if (!authenticated) {
            return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
        }

        const targetDb = request.headers.get('x-database-name')?.trim() || user?.dbName;
        const runDelete = async () => {
            const hasPermissionFlag = await checkPermission(user, 'COMPANY', 'delete');
            if (!hasPermissionFlag) {
                return NextResponse.json({ success: false, message: 'Permission denied: Cannot delete company' }, { status: 403 });
            }

            const { id: companyIdStr } = await params;
            const companyId = parseInt(companyIdStr);

            if (!companyId || isNaN(companyId)) {
                return NextResponse.json({ success: false, message: 'Valid Company ID is required' }, { status: 400 });
            }

            // Check how many active companies exist - prevent deleting the last active company
            const [activeCountRows]: any = await pool.query('SELECT COUNT(*) as active_count FROM pr_company_master WHERE pr_is_active = 1');
            const activeCount = activeCountRows[0]?.active_count || 0;
            if (activeCount <= 1) {
                return NextResponse.json({
                    success: false,
                    message: 'Cannot delete the only active company. At least one company must remain active.'
                }, { status: 400 });
            }

            // Soft delete company to preserve foreign key relationships and historical payroll records
            const [oldCompanyRows] = await pool.query<RowDataPacket[]>(
                'SELECT * FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
                [companyId]
            );
            const updatedBy = user?.userId ? String(user.userId) : (user?.username || 'SYSTEM');
            await pool.query(
                'UPDATE pr_company_master SET pr_is_active = 0, pr_updated_at = NOW(), pr_updated_by = ? WHERE pr_company_id = ?',
                [updatedBy, companyId]
            );

            if (oldCompanyRows.length > 0) {
                const [newCompanyRows] = await pool.query<RowDataPacket[]>(
                    'SELECT * FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
                    [companyId]
                );
                await logActivity(
                    companyId,
                    'Company',
                    'pr_company_master',
                    companyId,
                    'DELETE',
                    oldCompanyRows[0],
                    newCompanyRows.length > 0 ? newCompanyRows[0] : { ...oldCompanyRows[0], pr_is_active: 0 },
                    updatedBy,
                    null,
                    'pr_company_master_activity_logs'
                );
            }

            return NextResponse.json({
                success: true,
                message: 'Company deleted successfully'
            });
        };

        return targetDb ? await runWithDatabase(targetDb, runDelete) : await runDelete();
    } catch (error: any) {
        console.error('Company deletion error:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Error deleting company'
        }, { status: 500 });
    }
}
