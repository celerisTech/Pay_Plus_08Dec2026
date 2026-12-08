import { NextResponse } from 'next/server';
import { getPayrollDetails, getPastMonthsPayrollDetails } from '@/lib/db-payroll';
import { generatePayrollPDF, generateThreeMonthsPayslipPDF } from '@/lib/pdf-payroll';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import { applyNetPayableRounding } from '@/lib/payroll-calculator';
import { verifyAuth, checkPermission } from '../../../utils/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/payroll/report/[employeeId]
 * Generate PDF report for individual employee
 */
export async function GET(
    request: Request,
    { params }: { params: Promise<{ employeeId: string }> }
) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const resolvedParamsPre = await params;
        const canView =
            (await checkPermission(user, 'PAYROLL', 'view')) ||
            (await checkPermission(user, 'CALCULATE_PAYROLL', 'view')) ||
            (await checkPermission(user, 'CALCULATE_WEEKLY', 'view')) ||
            (await checkPermission(user, 'CALCULATE_DAILY', 'view')) ||
            (await checkPermission(user, 'CALCULATE_HOURLY', 'view')) ||
            (await checkPermission(user, 'CONSOLIDATED_SALARY_SLIP', 'view')) ||
            (await checkPermission(user, 'REPORTS', 'view'));
        const isSelf = Boolean(user?.employeeId && Number(user.employeeId) === Number(resolvedParamsPre.employeeId));
        if (!canView && !isSelf) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const { searchParams } = new URL(request.url);
        const month = searchParams.get('month');
        const monthsCountParam = searchParams.get('months') || searchParams.get('count') || '1';
        const limitCount = Math.max(1, parseInt(monthsCountParam) || 1);
        const type = searchParams.get('type') || searchParams.get('mode') || (limitCount > 1 ? 'multi' : 'single');
        const employeeId = parseInt(resolvedParamsPre.employeeId);

        if (!month) {
            return NextResponse.json({
                success: false,
                message: 'Month parameter is required'
            }, { status: 400 });
        }

        const includeAdvGiven = searchParams.get('includeAdvanceGiven') !== 'false';
        const includeAdvDeduction = searchParams.get('includeAdvanceDeduction') !== 'false';
        const includeOT = searchParams.get('includeOT') !== 'false';

        let doc;
        let empNameStr = '';
        let targetEmpId = employeeId;

        const adjustPayrollData = (p: any) => {
            p.includeOT = includeOT;
            p.includeAdvanceGiven = includeAdvGiven;
            p.includeAdvanceDeduction = includeAdvDeduction;

            if (!includeOT) {
                p.pr_ot_amount = 0;
                p.pr_ot_hours = 0;
            }
            if (!includeAdvGiven) {
                p.pr_advance_payment = 0;
                p.pr_advance_payment_amount = 0;
            }
            if (!includeAdvDeduction) {
                p.pr_advance_deduction = 0;
                p.pr_mess_fees = 0;
            }

            const conv = (p.pr_conveyance !== undefined && p.pr_conveyance !== null && !isNaN(Number(p.pr_conveyance)))
                ? Number(p.pr_conveyance)
                : (Number(p.pr_da) || 0);

            const med = (p.pr_medical !== undefined && p.pr_medical !== null && !isNaN(Number(p.pr_medical)))
                ? Number(p.pr_medical)
                : (Number(p.pr_lta) || 0);

            p.pr_conveyance = conv;
            p.pr_medical = med;
            
            p.pr_gross_salary = 
                (Number(p.pr_basic_salary) || 0) + 
                (Number(p.pr_hra) || 0) + 
                conv + 
                med + 
                (Number(p.pr_special_allowance) || 0) + 
                (Number(p.pr_bonus) || 0) + 
                (Number(p.pr_ot_amount) || 0) + 
                (Number(p.pr_incentive_amount) || 0) + 
                (Number(p.pr_advance_payment) || 0);

            p.pr_total_deductions = 
                (Number(p.pr_pf_employee) || 0) + 
                (Number(p.pr_esi_employee) || 0) + 
                (Number(p.pr_professional_tax) || 0) + 
                (Number(p.pr_income_tax) || 0) + 
                (Number(p.pr_custom_deduction_amount) || 0) + 
                (Number(p.pr_advance_deduction) || 0) + 
                (Number(p.pr_mess_fees) || 0);

            p.pr_net_salary = applyNetPayableRounding(
                Math.max(0, p.pr_gross_salary - p.pr_total_deductions),
                p.pr_net_payable_rounding
            );
        };

        if (type === 'single') {
            const payrollData = await getPayrollDetails(employeeId, month);
            if (!payrollData) {
                return NextResponse.json({
                    success: false,
                    message: 'Payroll not found for this employee and month'
                }, { status: 404 });
            }
            adjustPayrollData(payrollData);
            targetEmpId = payrollData.raw_employee_id || payrollData.pr_employee_id || employeeId;
            empNameStr = formatEmployeeName(payrollData.pr_first_name, payrollData.pr_middle_name, payrollData.pr_last_name).replace(/\s+/g, '_');
            doc = generatePayrollPDF(payrollData);
        } else {
            // Fetch past N months half-page payslips report
            const payrolls = await getPastMonthsPayrollDetails(employeeId, month, limitCount);
            if (!payrolls || payrolls.length === 0) {
                const single = await getPayrollDetails(employeeId, month);
                if (!single) {
                    return NextResponse.json({
                        success: false,
                        message: 'Payroll not found for this employee'
                    }, { status: 404 });
                }
                adjustPayrollData(single);
                targetEmpId = single.raw_employee_id || single.pr_employee_id || employeeId;
                empNameStr = formatEmployeeName(single.pr_first_name, single.pr_middle_name, single.pr_last_name).replace(/\s+/g, '_');
                doc = generateThreeMonthsPayslipPDF([single]);
            } else {
                payrolls.forEach(adjustPayrollData);
                targetEmpId = payrolls[0].raw_employee_id || payrolls[0].pr_employee_id || employeeId;
                empNameStr = formatEmployeeName(payrolls[0].pr_first_name, payrolls[0].pr_middle_name, payrolls[0].pr_last_name).replace(/\s+/g, '_');
                doc = generateThreeMonthsPayslipPDF(payrolls);
            }
        }

        const safeEmpName = empNameStr ? `_${empNameStr}` : '';
        const pdfFilename = `Payslip_${targetEmpId}${safeEmpName}_${limitCount}M_${month}.pdf`;

        // Convert to buffer
        const pdfBuffer = Buffer.from(doc.output('arraybuffer'));

        const dispositionType = (searchParams.get('disposition') === 'attachment' || searchParams.get('download') === 'true')
            ? 'attachment'
            : 'inline';

        // Return PDF as response
        const res = new NextResponse(pdfBuffer, {
            headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': `${dispositionType}; filename="${pdfFilename}"`,
            },
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error generating PDF report:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error generating PDF report'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

