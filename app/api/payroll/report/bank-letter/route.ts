import { NextRequest, NextResponse } from 'next/server';
import { getConsolidatedPayrollWithBankDetails } from '@/lib/db-payroll';
import { generateBankLetterPDF } from '@/lib/pdf-payroll';
import { applyNetPayableRounding } from '@/lib/payroll-calculator';
import { verifyAuth, checkPermission } from '../../../utils/auth';

export const dynamic = 'force-dynamic';

/**
 * POST /api/payroll/report/bank-letter
 * Generate a formal bank transfer letter PDF for a specific month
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
        const { month, employeeIds, payrollIds, companyId, includeOT = true, includeAdvanceGiven = true, includeAdvanceDeduction = true } = body;

        if (!month) {
            const res = NextResponse.json({
                success: false,
                message: 'Month parameter (YYYY-MM) is required'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        // Fetch consolidated data including company and employee bank details
        const data = await getConsolidatedPayrollWithBankDetails(month, employeeIds, companyId, payrollIds);

        if (!data || data.employees.length === 0) {
            const res = NextResponse.json({
                success: false,
                message: `No payroll records found for ${month}`
            }, { status: 404 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        // Adjust payroll values dynamically based on settings
        data.employees.forEach((emp: any) => {
            if (!includeOT) {
                const ot = Number(emp.pr_ot_amount) || 0;
                emp.pr_ot_amount = 0;
                emp.pr_ot_hours = 0;
                emp.pr_gross_salary = Math.max(0, (Number(emp.pr_gross_salary) || 0) - ot);
            }
            if (!includeAdvanceGiven) {
                const advancePayment = emp.pr_advance_payment || emp.pr_advance_payment_amount || 0;
                emp.pr_advance_payment = 0;
                emp.pr_advance_payment_amount = 0;
                emp.pr_gross_salary = Math.max(0, emp.pr_gross_salary - advancePayment);
            }
            if (!includeAdvanceDeduction) {
                const advanceDeduction = emp.pr_advance_deduction || 0;
                const messFees = emp.pr_mess_fees || 0;
                emp.pr_advance_deduction = 0;
                emp.pr_mess_fees = 0;
                emp.pr_total_deductions = Math.max(0, emp.pr_total_deductions - advanceDeduction - messFees);
            }
            emp.pr_net_salary = applyNetPayableRounding(
                Math.max(0, emp.pr_gross_salary - emp.pr_total_deductions),
                emp.pr_net_payable_rounding ?? data.company?.pr_net_payable_rounding
            );
        });

        // Generate the Bank Letter PDF
        const doc = generateBankLetterPDF(data);

        // Convert to buffer
        const pdfBuffer = Buffer.from(doc.output('arraybuffer'));

        // Return PDF as response
        const res = new NextResponse(pdfBuffer, {
            headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': `attachment; filename="Bank_Salary_Letter_${month}.pdf"`,
            },
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error generating bank salary letter:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error generating bank salary letter'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}
