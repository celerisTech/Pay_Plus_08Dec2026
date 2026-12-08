import { NextRequest, NextResponse } from 'next/server';
import { getPayrollDetails } from '@/lib/db-payroll';
import { generateBulkPayrollPDF } from '@/lib/pdf-payroll';
import { applyNetPayableRounding } from '@/lib/payroll-calculator';
import { verifyAuth, checkPermission } from '../../../utils/auth';

export const dynamic = 'force-dynamic';

/**
 * POST /api/payroll/report/bulk
 * Generate bulk PDF report for multiple employees
 */
export async function POST(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canView =
            (await checkPermission(user, 'CONSOLIDATED_SALARY_SLIP', 'view')) ||
            (await checkPermission(user, 'REPORTS', 'view')) ||
            (await checkPermission(user, 'PAYROLL', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const body = await request.json();
        const { employeeIds, payrollIds, month, includeOT = true, includeAdvanceGiven = true, includeAdvanceDeduction = true } = body;

        if (!employeeIds || !Array.isArray(employeeIds) || employeeIds.length === 0) {
            const res = NextResponse.json({
                success: false,
                message: 'Employee IDs array is required'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        if (!month) {
            const res = NextResponse.json({
                success: false,
                message: 'Month parameter is required'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        const adjustPayrollData = (p: any) => {
            p.includeOT = includeOT;
            p.includeAdvanceGiven = includeAdvanceGiven;
            p.includeAdvanceDeduction = includeAdvanceDeduction;

            if (!includeOT) {
                p.pr_ot_amount = 0;
                p.pr_ot_hours = 0;
            }
            if (!includeAdvanceGiven) {
                p.pr_advance_payment = 0;
                p.pr_advance_payment_amount = 0;
            }
            if (!includeAdvanceDeduction) {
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
                p.pr_net_payable_rounding ?? p.company?.pr_net_payable_rounding
            );
        };

        // Fetch payroll details for all selected payroll records (or employees)
        const payrollDataArray = [];
        if (payrollIds && Array.isArray(payrollIds) && payrollIds.length > 0) {
            for (const payrollId of payrollIds) {
                const payrollData = await getPayrollDetails(0, month, parseInt(payrollId));
                if (payrollData) {
                    adjustPayrollData(payrollData);
                    payrollDataArray.push(payrollData);
                }
            }
        } else {
            for (const employeeId of employeeIds) {
                const payrollData = await getPayrollDetails(parseInt(employeeId), month);
                if (payrollData) {
                    adjustPayrollData(payrollData);
                    payrollDataArray.push(payrollData);
                }
            }
        }

        if (payrollDataArray.length === 0) {
            return NextResponse.json({
                success: false,
                message: 'No payroll data found for the selected employees'
            }, { status: 404 });
        }

        // Generate PDF
        const doc = generateBulkPayrollPDF(payrollDataArray);

        // Convert to buffer
        const pdfBuffer = Buffer.from(doc.output('arraybuffer'));

        // Return PDF as response
        const res = new NextResponse(pdfBuffer, {
            headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': `attachment; filename="Payroll_Bulk_${month}.pdf"`,
            },
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error generating bulk PDF report:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error generating bulk PDF report'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

