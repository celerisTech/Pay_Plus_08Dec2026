import { NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader, runWithDatabase, ensureCompanyAutoSundayCol } from '@/lib/db';
import { normalizeHolidayDateStr, parseAutoSundayHistory, transitionAutoSundayHistory } from '@/lib/holiday-utils';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

function formatLocalYMD(d: Date): string {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function getLocalTodayYMD(): string {
    return formatLocalYMD(new Date());
}

function getLocalYesterdayYMD(): string {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return formatLocalYMD(d);
}

function withNoStoreHeaders(res: NextResponse) {
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
}

export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }
    const canView = (await checkPermission(user, 'LEAVE_ALLOCATION', 'view')) || (await checkPermission(user, 'HOLIDAY', 'view'));
    if (!canView) {
        return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
    }

    try {
        const targetDb = request.headers.get('x-database-name')?.trim() || user?.dbName;
        const { searchParams } = new URL(request.url);
        const companyIdParam = searchParams.get('companyId') || searchParams.get('company_id');
        if (!companyIdParam) {
            return NextResponse.json({ success: false, message: 'Company ID is required' }, { status: 400 });
        }
        const companyId = parseInt(companyIdParam, 10);

        const handleGet = async () => {
            if (!pool) {
                return NextResponse.json({ success: false, message: 'Database not available' }, { status: 500 });
            }

            await ensureCompanyAutoSundayCol(pool);

            const [rows] = await pool.query<RowDataPacket[]>(
                `SELECT pr_company_id, pr_company_name, pr_auto_sunday_week_off,
                        DATE_FORMAT(pr_auto_sunday_week_off_until, '%Y-%m-%d') AS pr_auto_sunday_week_off_until,
                        pr_auto_sunday_week_off_history
                 FROM pr_company_master
                 WHERE pr_company_id = ?`,
                [companyId]
            );

            if (!rows || rows.length === 0) {
                return NextResponse.json({ success: false, message: 'Company not found' }, { status: 404 });
            }

            // Default OFF (false) unless explicitly enabled (1 / true)
            const autoSunday = Number(rows[0].pr_auto_sunday_week_off || 0) === 1 || rows[0].pr_auto_sunday_week_off === true;
            const autoSundayUntil = normalizeHolidayDateStr(rows[0].pr_auto_sunday_week_off_until) || null;
            const autoSundayHistory = parseAutoSundayHistory(rows[0].pr_auto_sunday_week_off_history);

            return withNoStoreHeaders(NextResponse.json({
                success: true,
                companyId,
                companyName: rows[0].pr_company_name,
                autoSundayWeekOff: autoSunday,
                autoSundayWeekOffUntil: autoSundayUntil,
                autoSundayWeekOffHistory: autoSundayHistory
            }));
        };

        return targetDb ? await runWithDatabase(targetDb, handleGet) : await handleGet();
    } catch (error: any) {
        console.error('Error fetching week-off toggle:', error);
        return NextResponse.json({ success: false, message: 'Failed to fetch week-off setting', error: error.message }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }
    const canEdit = (await checkPermission(user, 'LEAVE_ALLOCATION', 'edit')) || (await checkPermission(user, 'HOLIDAY', 'edit'));
    if (!canEdit) {
        return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
    }

    try {
        const targetDb = request.headers.get('x-database-name')?.trim() || user?.dbName;
        const body = await request.json();
        const { companyId, autoSundayWeekOff } = body;

        if (!companyId) {
            return NextResponse.json({ success: false, message: 'Company ID is required' }, { status: 400 });
        }

        const handlePost = async () => {
            if (!pool) {
                return NextResponse.json({ success: false, message: 'Database not available' }, { status: 500 });
            }

            await ensureCompanyAutoSundayCol(pool);

            const [existingRows] = await pool.query<RowDataPacket[]>(
                `SELECT *,
                        DATE_FORMAT(pr_auto_sunday_week_off_until, '%Y-%m-%d') AS pr_auto_sunday_week_off_until
                 FROM pr_company_master
                 WHERE pr_company_id = ?`,
                [companyId]
            );

            if (!existingRows || existingRows.length === 0) {
                return NextResponse.json({ success: false, message: 'Company not found' }, { status: 404 });
            }

            const prevRow = existingRows[0];
            const wasEnabled = Number(prevRow.pr_auto_sunday_week_off || 0) === 1 || prevRow.pr_auto_sunday_week_off === true;
            const nextEnabled = Boolean(autoSundayWeekOff);
            const toggleVal = nextEnabled ? 1 : 0;

            const { history: nextHistory, until: nextUntil } = transitionAutoSundayHistory({
                existingHistoryRaw: prevRow.pr_auto_sunday_week_off_history,
                wasEnabled,
                existingUntil: prevRow.pr_auto_sunday_week_off_until,
                nextEnabled,
                todayYMD: getLocalTodayYMD(),
                yesterdayYMD: getLocalYesterdayYMD(),
            });

            await pool.query<ResultSetHeader>(
                `UPDATE pr_company_master
                 SET pr_auto_sunday_week_off = ?,
                     pr_auto_sunday_week_off_until = ?,
                     pr_auto_sunday_week_off_history = ?
                 WHERE pr_company_id = ?`,
                [toggleVal, nextUntil, JSON.stringify(nextHistory), companyId]
            );

            const [updatedRows] = await pool.query<RowDataPacket[]>(
                `SELECT *,
                        DATE_FORMAT(pr_auto_sunday_week_off_until, '%Y-%m-%d') AS pr_auto_sunday_week_off_until
                 FROM pr_company_master
                 WHERE pr_company_id = ?`,
                [companyId]
            );
            await logActivity(
                Number(companyId),
                'Company',
                'pr_company_master',
                companyId,
                'UPDATE',
                prevRow,
                updatedRows[0] || { ...prevRow, pr_auto_sunday_week_off: toggleVal, pr_auto_sunday_week_off_until: nextUntil, pr_auto_sunday_week_off_history: JSON.stringify(nextHistory) },
                user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
                null,
                'pr_company_master_activity_logs'
            );

            return withNoStoreHeaders(NextResponse.json({
                success: true,
                companyId,
                autoSundayWeekOff: nextEnabled,
                autoSundayWeekOffUntil: nextUntil,
                autoSundayWeekOffHistory: nextHistory,
                message: nextEnabled 
                    ? 'Automatic Sunday Week-Off enabled from today.' 
                    : nextUntil
                        ? `Automatic Sunday Week-Off disabled from today. Past Sundays up to ${nextUntil} remain Week-Off; only custom allocated days apply going forward.`
                        : 'Automatic Sunday Week-Off disabled. Only custom allocated Week-Off days will apply.'
            }));
        };

        return targetDb ? await runWithDatabase(targetDb, handlePost) : await handlePost();
    } catch (error: any) {
        console.error('Error updating week-off toggle:', error);
        return NextResponse.json({ success: false, message: 'Failed to update week-off setting', error: error.message }, { status: 500 });
    }
}
