import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ensureCompanySalaryPrepCols } from '@/lib/db';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

type CalcMode = 'monthly' | 'weekly' | 'daily' | 'hourly';
const VALID_MODES: CalcMode[] = ['monthly', 'weekly', 'daily', 'hourly'];

interface ModeToggles {
    includeOT: boolean;
    includeAdvanceGiven: boolean;
    includeAdvanceDeduction: boolean;
}

const DEFAULT_TOGGLES: ModeToggles = {
    includeOT: false,
    includeAdvanceGiven: false,
    includeAdvanceDeduction: false,
};

function parsePrefsJson(raw: unknown): Partial<Record<CalcMode, ModeToggles>> {
    if (!raw || typeof raw !== 'string') return {};
    try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
            return parsed as Partial<Record<CalcMode, ModeToggles>>;
        }
    } catch {}
    return {};
}

export async function GET(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated || !user) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }

        const { searchParams } = new URL(request.url);
        const companyId = Number(searchParams.get('companyId') || user?.companyId);
        const modeRaw = (searchParams.get('mode') || 'monthly').toLowerCase();
        const mode: CalcMode = VALID_MODES.includes(modeRaw as CalcMode) ? (modeRaw as CalcMode) : 'monthly';

        if (!Number.isInteger(companyId) || companyId <= 0) {
            return NextResponse.json({ success: true, data: DEFAULT_TOGGLES });
        }

        await ensureCompanySalaryPrepCols(pool);
        const [rows] = await pool.query<RowDataPacket[]>(
            'SELECT pr_calc_toggle_prefs FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
            [companyId]
        );

        const allPrefs = parsePrefsJson(rows?.[0]?.pr_calc_toggle_prefs);
        const modePrefs = allPrefs[mode];

        return NextResponse.json({
            success: true,
            data: {
                includeOT: Boolean(modePrefs?.includeOT),
                includeAdvanceGiven: Boolean(modePrefs?.includeAdvanceGiven),
                includeAdvanceDeduction: Boolean(modePrefs?.includeAdvanceDeduction),
            },
        });
    } catch (error: unknown) {
        console.error('Error fetching calc preferences:', error);
        return NextResponse.json(
            { success: false, message: error instanceof Error ? error.message : 'Error loading preferences' },
            { status: 500 }
        );
    }
}

export async function PUT(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated || !user) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }

        const canEdit =
            (await checkPermission(user, 'PAYROLL', 'view')) ||
            (await checkPermission(user, 'CALCULATE_PAYROLL', 'view')) ||
            (await checkPermission(user, 'CALCULATE_WEEKLY', 'view')) ||
            (await checkPermission(user, 'CALCULATE_DAILY', 'view')) ||
            (await checkPermission(user, 'CALCULATE_HOURLY', 'view'));
        if (!canEdit) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const body = await request.json();
        const companyId = Number(body?.companyId || user?.companyId);
        const modeRaw = String(body?.mode || 'monthly').toLowerCase();
        const mode: CalcMode = VALID_MODES.includes(modeRaw as CalcMode) ? (modeRaw as CalcMode) : 'monthly';

        if (!Number.isInteger(companyId) || companyId <= 0) {
            return NextResponse.json({ success: false, message: 'Valid companyId is required' }, { status: 400 });
        }

        await ensureCompanySalaryPrepCols(pool);
        const [rows] = await pool.query<RowDataPacket[]>(
            'SELECT pr_calc_toggle_prefs FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
            [companyId]
        );

        const allPrefs = parsePrefsJson(rows?.[0]?.pr_calc_toggle_prefs);
        const updatedMode: ModeToggles = {
            includeOT: Boolean(body?.includeOT),
            includeAdvanceGiven: Boolean(body?.includeAdvanceGiven),
            includeAdvanceDeduction: Boolean(body?.includeAdvanceDeduction),
        };
        allPrefs[mode] = updatedMode;

        await pool.query(
            'UPDATE pr_company_master SET pr_calc_toggle_prefs = ? WHERE pr_company_id = ?',
            [JSON.stringify(allPrefs), companyId]
        );

        await logActivity(
            companyId,
            'Payroll Preferences',
            'pr_company_master',
            companyId,
            'UPDATE',
            { pr_calc_toggle_prefs: rows?.[0]?.pr_calc_toggle_prefs || null },
            { pr_calc_toggle_prefs: allPrefs },
            user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
            null,
            'pr_company_master_activity_logs'
        );

        return NextResponse.json({
            success: true,
            data: updatedMode,
        });
    } catch (error: unknown) {
        console.error('Error saving calc preferences:', error);
        return NextResponse.json(
            { success: false, message: error instanceof Error ? error.message : 'Error saving preferences' },
            { status: 500 }
        );
    }
}

