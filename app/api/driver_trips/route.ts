import { NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { validateVehicleNumber, validateCalendarDate, validateDateRange } from '@/lib/validations';
import { verifyAuth, checkPermission } from '../utils/auth';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
    try {
        const { authenticated, user } = verifyAuth(req);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'DRIVER_TRIPS', 'view'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        // Fetch companies
        const [companies] = await pool.query<RowDataPacket[]>(
            `SELECT pr_company_id, pr_company_name 
       FROM pr_company_master 
       WHERE pr_is_active = 1 
       ORDER BY pr_company_name`
        );
        

        // Fetch drivers
        const [drivers] = await pool.query<RowDataPacket[]>(
            `SELECT 
        e.id,
        e.pr_employee_id,
        e.pr_company_id,
        e.pr_department_id,
        e.pr_first_name,
        e.pr_middle_name,
        e.pr_last_name,
        e.pr_phone
      FROM pr_employee_master e
      LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
      WHERE (d.pr_department_name = 'DRIVER' OR e.pr_employee_type = 'DRIVER')
        AND e.pr_is_active = 1
        AND e.pr_employment_status = 'ACTIVE'
      ORDER BY e.pr_first_name`
        );

        // Fetch trips
        const [trips] = await pool.query<RowDataPacket[]>(
            `SELECT 
        t.*,
        e.pr_employee_id,
        TRIM(CONCAT_WS(' ', e.pr_first_name, NULLIF(e.pr_middle_name, ''), e.pr_last_name)) AS driver_name,
        e.pr_phone,
        e.pr_department_id,
        c.pr_company_name
      FROM pr_trip_master t
      JOIN pr_employee_master e ON t.pr_driver_employee_id = e.id
      LEFT JOIN pr_company_master c ON t.pr_company_id = c.pr_company_id
      ORDER BY t.pr_trip_date DESC, t.pr_created_at DESC`
        );

        return NextResponse.json({
            success: true,
            companies,
            drivers,
            trips,
        });
    } catch (error) {
        console.error(error);
        return NextResponse.json({ success: false, message: 'Failed to fetch data' }, { status: 500 });
    }
}

export async function POST(req: Request) {
    try {
        const { authenticated, user } = verifyAuth(req);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'DRIVER_TRIPS', 'create'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const body = await req.json();

        // Validation: Vehicle Number
        if (body.pr_vehicle_no) {
            const vRes = validateVehicleNumber(body.pr_vehicle_no);
            if (!vRes.isValid) {
                return NextResponse.json({ success: false, message: vRes.message }, { status: 400 });
            }
        }

        // Validation: Trip Start Date
        if (body.pr_trip_date) {
            const dateRes = validateCalendarDate(body.pr_trip_date, 'Trip Start Date');
            if (!dateRes.isValid) {
                return NextResponse.json({ success: false, message: dateRes.message }, { status: 400 });
            }
        }

        // Validation: Trip End Date & Date Range
        if (body.pr_trip_end_date) {
            const endDateRes = validateCalendarDate(body.pr_trip_end_date, 'Trip End Date');
            if (!endDateRes.isValid) {
                return NextResponse.json({ success: false, message: endDateRes.message }, { status: 400 });
            }
            if (body.pr_trip_date) {
                const rangeRes = validateDateRange(body.pr_trip_date, body.pr_trip_end_date, 'Trip Start Date', 'Trip End Date');
                if (!rangeRes.isValid) {
                    return NextResponse.json({ success: false, message: rangeRes.message }, { status: 400 });
                }
            }
        }

        const [result] = await pool.query<ResultSetHeader>(
            `INSERT INTO pr_trip_master (
        pr_company_id,
        pr_driver_employee_id,
        pr_vehicle_no,
        pr_trip_date,
        pr_trip_end_date,
        pr_start_time,
        pr_end_time,
        pr_from_location,
        pr_to_location,
        pr_start_km,
        pr_end_km,
        pr_total_km,
        pr_trip_purpose,
        pr_trip_status,
        pr_driver_amount,
        pr_salary_status,
        pr_fuel_cost,
        pr_other_expenses,
        pr_remarks,
        pr_created_at,
        pr_created_by
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NOW(),?)`,
            [
                body.pr_company_id || null,
                body.pr_driver_employee_id || null,
                body.pr_vehicle_no || null,
                body.pr_trip_date || null,
                body.pr_trip_end_date || null,
                body.pr_start_time || null,
                body.pr_end_time || null,
                body.pr_from_location || null,
                body.pr_to_location || null,
                body.pr_start_km || null,
                body.pr_end_km || null,
                body.pr_total_km || null,
                body.pr_trip_purpose || null,
                body.pr_trip_status || 'PLANNED',
                body.pr_driver_amount || null,
                body.pr_salary_status || 'PENDING',
                body.pr_fuel_cost || null,
                body.pr_other_expenses || null,
                body.pr_remarks || null,
                body.pr_created_by || 'SYSTEM',
            ]
        );


        try {
            const [newTripRows] = await pool.query<RowDataPacket[]>(
                'SELECT * FROM pr_trip_master WHERE pr_trip_id = ? LIMIT 1',
                [result.insertId]
            );
            await logActivity(
                body.pr_company_id ? Number(body.pr_company_id) : (user?.companyId ? Number(user.companyId) : null),
                'Driver Trips',
                'pr_trip_master',
                result.insertId,
                'INSERT',
                null,
                newTripRows[0] || { pr_trip_id: result.insertId, ...body },
                user?.userId ? String(user.userId) : (body.pr_created_by || user?.username || 'SYSTEM'),
                body.pr_driver_employee_id ? Number(body.pr_driver_employee_id) : null,
                'pr_trip_master_activity_logs'
            );
        } catch (logErr) {
            console.error('[ActivityLogger] Failed to log driver trip INSERT:', logErr);
        }

        return NextResponse.json({ success: true, id: result.insertId });
    } catch (error) {
        console.error(error);
        return NextResponse.json({ success: false, message: 'Failed to create trip' }, { status: 500 });
    }
}

export async function PUT(req: Request) {
    try {
        const { authenticated, user } = verifyAuth(req);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'DRIVER_TRIPS', 'edit'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const body = await req.json();

        // Validation: Vehicle Number
        if (body.pr_vehicle_no) {
            const vRes = validateVehicleNumber(body.pr_vehicle_no);
            if (!vRes.isValid) {
                return NextResponse.json({ success: false, message: vRes.message }, { status: 400 });
            }
        }

        // Validation: Trip Start Date
        if (body.pr_trip_date) {
            const dateRes = validateCalendarDate(body.pr_trip_date, 'Trip Start Date');
            if (!dateRes.isValid) {
                return NextResponse.json({ success: false, message: dateRes.message }, { status: 400 });
            }
        }

        // Validation: Trip End Date & Date Range
        if (body.pr_trip_end_date) {
            const endDateRes = validateCalendarDate(body.pr_trip_end_date, 'Trip End Date');
            if (!endDateRes.isValid) {
                return NextResponse.json({ success: false, message: endDateRes.message }, { status: 400 });
            }
            if (body.pr_trip_date) {
                const rangeRes = validateDateRange(body.pr_trip_date, body.pr_trip_end_date, 'Trip Start Date', 'Trip End Date');
                if (!rangeRes.isValid) {
                    return NextResponse.json({ success: false, message: rangeRes.message }, { status: 400 });
                }
            }
        }

        const [oldRows] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_trip_master WHERE pr_trip_id = ?',
            [body.pr_trip_id]
        );

        await pool.query(
            `UPDATE pr_trip_master SET
        pr_company_id = ?,
        pr_driver_employee_id = ?,
        pr_vehicle_no = ?,
        pr_trip_date = ?,
        pr_trip_end_date = ?,
        pr_start_time = ?,
        pr_end_time = ?,
        pr_from_location = ?,
        pr_to_location = ?,
        pr_start_km = ?,
        pr_end_km = ?,
        pr_total_km = ?,
        pr_trip_purpose = ?,
        pr_trip_status = ?,
        pr_driver_amount = ?,
        pr_salary_status = ?,
        pr_fuel_cost = ?,
        pr_other_expenses = ?,
        pr_remarks = ?,
        pr_updated_at = NOW(),
        pr_updated_by = ?
      WHERE pr_trip_id = ?`,
            [
                body.pr_company_id || null,
                body.pr_driver_employee_id || null,
                body.pr_vehicle_no || null,
                body.pr_trip_date || null,
                body.pr_trip_end_date || null,
                body.pr_start_time || null,
                body.pr_end_time || null,
                body.pr_from_location || null,
                body.pr_to_location || null,
                body.pr_start_km || null,
                body.pr_end_km || null,
                body.pr_total_km || null,
                body.pr_trip_purpose || null,
                body.pr_trip_status || 'PLANNED',
                body.pr_driver_amount || null,
                body.pr_salary_status || 'PENDING',
                body.pr_fuel_cost || null,
                body.pr_other_expenses || null,
                body.pr_remarks || null,
                body.pr_updated_by || 'SYSTEM',
                body.pr_trip_id,
            ]
        );

        const [newRows] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_trip_master WHERE pr_trip_id = ?',
            [body.pr_trip_id]
        );
        if (oldRows.length > 0) {
            await logActivity(
                body.pr_company_id ? Number(body.pr_company_id) : (oldRows[0].pr_company_id ? Number(oldRows[0].pr_company_id) : null),
                'Driver Trips',
                'pr_trip_master',
                body.pr_trip_id,
                'UPDATE',
                oldRows[0],
                newRows[0] || null,
                user?.userId ? String(user.userId) : (body.pr_updated_by || user?.username || 'SYSTEM'),
                body.pr_driver_employee_id ? Number(body.pr_driver_employee_id) : (oldRows[0].pr_driver_employee_id ? Number(oldRows[0].pr_driver_employee_id) : null),
                'pr_trip_master_activity_logs'
            );
        }

        return NextResponse.json({ success: true });
    } catch (error) {
        console.error(error);
        return NextResponse.json({ success: false, message: 'Failed to update trip' }, { status: 500 });
    }
}

export async function DELETE(req: Request) {
    try {
        const { authenticated, user } = verifyAuth(req);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'DRIVER_TRIPS', 'delete'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const { searchParams } = new URL(req.url);
        const tripId = searchParams.get('id');

        if (!tripId) {
            return NextResponse.json({ success: false, message: 'Trip ID required' }, { status: 400 });
        }

        const [oldRows] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_trip_master WHERE pr_trip_id = ?',
            [tripId]
        );

        await pool.query('DELETE FROM pr_trip_master WHERE pr_trip_id = ?', [tripId]);

        if (oldRows.length > 0) {
            await logActivity(
                oldRows[0].pr_company_id ? Number(oldRows[0].pr_company_id) : (user?.companyId ? Number(user.companyId) : null),
                'Driver Trips',
                'pr_trip_master',
                tripId,
                'DELETE',
                oldRows[0],
                null,
                user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
                oldRows[0].pr_driver_employee_id ? Number(oldRows[0].pr_driver_employee_id) : null,
                'pr_trip_master_activity_logs'
            );
        }

        return NextResponse.json({ success: true });
    } catch (error) {
        console.error(error);
        return NextResponse.json({ success: false, message: 'Failed to delete trip' }, { status: 500 });
    }
}
