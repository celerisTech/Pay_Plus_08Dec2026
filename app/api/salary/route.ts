import { NextRequest, NextResponse } from 'next/server';
import { 
    getSalaryHistory, 
    getActiveSalaryStructure, 
    getEmployeesForSalary, 
    getEmployeesForSalaryPaginated,
    getEmployeeIdsForSalary,
    saveSalaryStructure, 
    deactivateSalaryStructure 
} from '@/lib/db-salary';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
    try {
        const { verifyAuth, checkPermission } = await import('@/app/api/utils/auth');
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated || !user) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canView =
            (await checkPermission(user, 'SALARY_STRUCTURE', 'view')) ||
            (await checkPermission(user, 'PAYROLL', 'view')) ||
            (await checkPermission(user, 'CALCULATE_PAYROLL', 'view')) ||
            (await checkPermission(user, 'CALCULATE_WEEKLY', 'view')) ||
            (await checkPermission(user, 'CALCULATE_DAILY', 'view')) ||
            (await checkPermission(user, 'CALCULATE_HOURLY', 'view')) ||
            (await checkPermission(user, 'OVERTIME_HOURS', 'view')) ||
            (await checkPermission(user, 'EMPLOYEE', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const employeeId = searchParams.get('employeeId');
        const companyIdParam = searchParams.get('companyId') || searchParams.get('company_id') || undefined;

        // If employeeId is provided, fetch existing salary structure for that employee
        if (employeeId) {
            const history = searchParams.get('history') === 'true';

            if (history) {
                const historyData = await getSalaryHistory(parseInt(employeeId), companyIdParam);
                return NextResponse.json({ success: true, data: historyData });
            }

            const activeStructure = await getActiveSalaryStructure(parseInt(employeeId), companyIdParam);
            return NextResponse.json({ success: true, data: activeStructure });
        }

        // Otherwise, fetch employees (optionally paginated or IDs-only)
        const includeInactive = searchParams.get('include_inactive') === 'true';
        const companyId = searchParams.get('companyId') || undefined;
        const departmentId = searchParams.get('departmentId') || undefined;
        const subcategoryId = searchParams.get('subcategoryId') || searchParams.get('subcategory_id') || undefined;
        const designationId = searchParams.get('designationId') || searchParams.get('designation_id') || undefined;
        const salaryType = searchParams.get('salaryType') || searchParams.get('salary_type') || undefined;
        const search = searchParams.get('search') || undefined;
        const requireRate = searchParams.get('requireRate') === 'true';
        const lite = searchParams.get('lite') === 'true';
        const idsOnly = searchParams.get('idsOnly') === 'true';
        const lookupEmployeeId = searchParams.get('lookupEmployeeId') || undefined;
        const pageParam = searchParams.get('page');
        const limitParam = searchParams.get('limit');

        const queryOptions = { 
            companyId, 
            departmentId, 
            subcategoryId,
            designationId,
            salaryType,
            search,
            includeInactive,
            requireRate,
            lite,
            lookupEmployeeId
        };

        if (idsOnly) {
            const ids = await getEmployeeIdsForSalary(queryOptions);
            const res = NextResponse.json({ success: true, data: ids, total: ids.length });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        if (pageParam || limitParam) {
            const page = Math.max(1, parseInt(pageParam || '1', 10) || 1);
            const limit = Math.min(500, Math.max(1, parseInt(limitParam || '50', 10) || 50));
            const paged = await getEmployeesForSalaryPaginated({
                ...queryOptions,
                page,
                limit
            });
            const res = NextResponse.json({
                success: true,
                data: paged.rows,
                total: paged.total,
                page: paged.page,
                limit: paged.limit,
                totalPages: Math.max(1, Math.ceil(paged.total / paged.limit))
            });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        const employees = await getEmployeesForSalary(queryOptions);

        const res = NextResponse.json({ success: true, data: employees });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Fetch salary structure error:', error);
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

export async function POST(request: NextRequest) {
    try {
        const { verifyAuth, checkPermission } = await import('@/app/api/utils/auth');
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
        }
        const canWrite =
            (await checkPermission(user, 'SALARY_STRUCTURE', 'create')) ||
            (await checkPermission(user, 'SALARY_STRUCTURE', 'edit')) ||
            (await checkPermission(user, 'EMPLOYEE', 'edit'));
        if (!canWrite) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const data = await request.json();

        // Validate component configuration & negative values when components division is enabled
        if (data?.pr_has_components_division !== 0) {
            const pctFields = [
                'pr_basic_percent',
                'pr_da_percent',
                'pr_hra_percent',
                'pr_conveyance_percent',
                'pr_medical_percent',
                'pr_lta_percent',
                'pr_other_allowance_percent',
            ];
            for (const f of pctFields) {
                if (data[f] !== undefined && data[f] !== null && Number(data[f]) < 0) {
                    return NextResponse.json(
                        { success: false, message: `${f} cannot be negative` },
                        { status: 400 }
                    );
                }
            }
            if (data.pr_components_config) {
                const {
                    parseCompanySalaryComponentsConfig,
                    validateCompanySalaryComponentsConfig,
                    calculateDynamicSalaryComponents,
                } = await import('@/lib/salary-components-config');
                const parsedCfg = parseCompanySalaryComponentsConfig(data.pr_components_config);
                if (parsedCfg) {
                    const cfgValidation = validateCompanySalaryComponentsConfig(parsedCfg);
                    if (!cfgValidation.valid) {
                        return NextResponse.json(
                            { success: false, message: cfgValidation.errors[0] },
                            { status: 400 }
                        );
                    }
                    const grossMonthly = Number(data.pr_ctc_monthly) || 0;
                    if (grossMonthly > 0) {
                        const calc = calculateDynamicSalaryComponents({
                            grossMonthly,
                            config: parsedCfg,
                        });
                        if (calc.exceedsGross) {
                            return NextResponse.json(
                                { success: false, message: calc.errors[0] || 'Total components exceed Gross Salary' },
                                { status: 400 }
                            );
                        }
                    }
                }
            }
        }

        const id = await saveSalaryStructure(data, user.userId);

        return NextResponse.json({
            success: true,
            message: 'Salary structure saved successfully',
            salaryStructureId: id
        });
    } catch (error: any) {
        console.error('Save salary structure error:', error);
        const status = error?.status === 400 ? 400 : 500;
        return NextResponse.json({
            success: false,
            message: error.message
        }, { status });
    }
}

export async function DELETE(request: NextRequest) {
    try {
        const { verifyAuth, checkPermission } = await import('@/app/api/utils/auth');
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
        }
        const canDelete =
            (await checkPermission(user, 'SALARY_STRUCTURE', 'delete')) ||
            (await checkPermission(user, 'EMPLOYEE', 'delete'));
        if (!canDelete) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const id = searchParams.get('id');

        if (!id) {
            return NextResponse.json({ success: false, message: 'ID is required' }, { status: 400 });
        }

        const success = await deactivateSalaryStructure(parseInt(id), user.userId);

        if (!success) {
            return NextResponse.json({ success: false, message: 'Record not found' }, { status: 404 });
        }

        const res = NextResponse.json({ success: true, message: 'Salary structure deactivated successfully' });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Delete salary structure error:', error);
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
