import { NextRequest, NextResponse } from 'next/server';
import { getConsolidatedPayrollWithBankDetails } from '@/lib/db-payroll';
import * as XLSX from 'xlsx-js-style';
import { format } from 'date-fns';
import { applyNetPayableRounding } from '@/lib/payroll-calculator';
import { verifyAuth, checkPermission } from '../../../utils/auth';

export const dynamic = 'force-dynamic';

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
        const { month, employeeIds, payrollIds, includeOT = true, includeAdvanceGiven = true, includeAdvanceDeduction = true } = body;

        if (!month) {
            return NextResponse.json({ success: false, message: 'Month parameter is required' }, { status: 400 });
        }

        const data = await getConsolidatedPayrollWithBankDetails(month, employeeIds, undefined, payrollIds);

        if (!data || data.employees.length === 0) {
            return NextResponse.json({ success: false, message: `No payroll records found for ${month}` }, { status: 404 });
        }

        data.employees.forEach((emp: Record<string, unknown>) => {
            if (!includeOT) {
                const ot = Number(emp.pr_ot_amount) || 0;
                emp.pr_ot_amount = 0;
                emp.pr_ot_hours = 0;
                emp.pr_gross_salary = Math.max(0, (Number(emp.pr_gross_salary) || 0) - ot);
            }
            if (!includeAdvanceGiven) {
                const advancePayment = Number(emp.pr_advance_payment || emp.pr_advance_payment_amount || 0);
                emp.pr_advance_payment = 0;
                emp.pr_advance_payment_amount = 0;
                emp.pr_gross_salary = Math.max(0, Number(emp.pr_gross_salary || 0) - advancePayment);
            }
            if (!includeAdvanceDeduction) {
                const advanceDeduction = Number(emp.pr_advance_deduction || 0);
                emp.pr_advance_deduction = 0;
                emp.pr_total_deductions = Math.max(0, Number(emp.pr_total_deductions || 0) - advanceDeduction);
            }
            emp.pr_net_salary = applyNetPayableRounding(
                Math.max(0, Number(emp.pr_gross_salary || 0) - Number(emp.pr_total_deductions || 0)),
                emp.pr_net_payable_rounding ?? data.company?.pr_net_payable_rounding
            );
        });

        // Generate worksheet data
        const wsData: (string | number)[][] = [];

        // Row 1: Headers
        wsData.push([
            'Headers',
            'DEBIT / CREDIT ACCOUNT NUMBER',
            'BRANCH CODE / IFSC CODE',
            'DATE (DD/MM/YYYY)',
            'DEBIT AMOUNT',
            'CREDIT AMOUNT',
            'UNIQUE REFERENCE NUMBER',
            'DESCRIPTION',
            'PAYMENT IDENTIFIER'
        ]);

        // Row 2: MAX LENGTH
        wsData.push([
            'MAX LENGTH',
            '17',
            '5 for debit and 11 for Credit account',
            '10',
            '25',
            '25',
            '15',
            '240',
            '4'
        ]);

        const dateStr = format(new Date(), 'dd/MM/yyyy');
        let description = 'SALARY';
        
        if (month.includes(' to ')) {
            description = `SALARY FOR ${month}`;
        } else if (month.includes('-')) {
            const monthParts = month.split('-');
            const monthNames = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
            description = `SALARY FOR ${monthNames[parseInt(monthParts[1]) - 1]} ${monthParts[0]}`;
        }

        // Calculate total debit amount
        const totalDebitAmount = data.employees.reduce((sum: number, emp: Record<string, unknown>) => sum + (Number(emp.pr_net_salary) || 0), 0);
        
        const companyAccount = data.company.pr_account_number || '';
        const companyBranch = data.company.pr_branch_code || '';
        const baseRef = format(new Date(), 'yyyyMMdd');

        // Row 3: Debit Account Details
        wsData.push([
            'Debit Account Details',
            companyAccount,
            companyBranch,
            dateStr,
            totalDebitAmount.toFixed(2),
            '',
            `${baseRef}000`, // e.g. 20170105000
            description,
            'NEFT'
        ]);

        // Row 4+: Credit Account details
        let i = 1;
        for (const emp of data.employees) {
            const netSalary = Number(emp.pr_net_salary) || 0;
            if (netSalary <= 0) continue; // Skip zero salary

            const empAccount = emp.employee_account_number || '';
            const empBranch = emp.employee_ifsc_code || ''; // Using IFSC code as specified
            const refSuffix = i.toString().padStart(3, '0');

            wsData.push([
                `Credit Account details ${i}`,
                empAccount,
                empBranch,
                dateStr,
                '',
                netSalary.toFixed(2),
                `${baseRef}${refSuffix}`,
                description,
                'NEFT'
            ]);
            i++;
        }

        const ws = XLSX.utils.aoa_to_sheet(wsData);
        
        // Auto-size columns slightly
        const wscols = [
            {wch: 25}, // Headers
            {wch: 35}, // Account Number
            {wch: 35}, // Branch/IFSC
            {wch: 15}, // Date
            {wch: 15}, // Debit Amount
            {wch: 15}, // Credit Amount
            {wch: 25}, // Reference
            {wch: 30}, // Description
            {wch: 20}  // Payment Identifier
        ];
        ws['!cols'] = wscols;

        // Apply right alignment to all cells
        const range = XLSX.utils.decode_range(ws['!ref'] || 'A1:I1');
        for (let R = range.s.r; R <= range.e.r; ++R) {
            for (let C = range.s.c; C <= range.e.c; ++C) {
                const cell_address = XLSX.utils.encode_cell({c: C, r: R});
                if (!ws[cell_address]) continue;
                if (!ws[cell_address].s) ws[cell_address].s = {};
                ws[cell_address].s.alignment = { horizontal: 'right' };
            }
        }

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Other Bank Export");

        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

        return new NextResponse(buf, {
            status: 200,
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'Content-Disposition': `attachment; filename="other_bank_export_${month.replace(/[^a-zA-Z0-9_-]/g, '_')}.xlsx"`,
            },
        });

    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Error generating Other Bank Export';
        console.error('Error generating Other Bank Export:', error);
        return NextResponse.json({ success: false, message }, { status: 500 });
    }
}
