import { NextRequest, NextResponse } from 'next/server';
import { getConsolidatedPayrollWithBankDetails } from '@/lib/db-payroll';
import { buildOtherBankWorkbook, buildOtherBankPDF } from '@/lib/bank-statement-export';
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
        const {
            month,
            employeeIds,
            payrollIds,
            companyId,
            includeOT = true,
            includeAdvanceGiven = true,
            includeAdvanceDeduction = true,
            bankCharge,
            format = 'excel',
        } = body;

        if (!month) {
            return NextResponse.json({ success: false, message: 'Month parameter is required' }, { status: 400 });
        }

        const data = await getConsolidatedPayrollWithBankDetails(month, employeeIds, companyId, payrollIds);

        if (!data || data.employees.length === 0) {
            return NextResponse.json({ success: false, message: `No payroll records found for ${month}` }, { status: 404 });
        }

        const exportOptions = {
            includeOT,
            includeAdvanceGiven,
            includeAdvanceDeduction,
            bankCharge,
        };
        const safeMonth = month.replace(/[^a-zA-Z0-9_-]/g, '_');

        if (format === 'pdf') {
            const pdfBuf = buildOtherBankPDF(data, month, exportOptions);
            return new NextResponse(new Uint8Array(pdfBuf), {
                status: 200,
                headers: {
                    'Content-Type': 'application/pdf',
                    'Content-Disposition': `attachment; filename="other_banks_statement_${safeMonth}.pdf"`,
                },
            });
        }

        const buf = buildOtherBankWorkbook(data, month, exportOptions);

        return new NextResponse(new Uint8Array(buf), {
            status: 200,
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'Content-Disposition': `attachment; filename="other_banks_statement_${safeMonth}.xlsx"`,
            },
        });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Error generating Other Banks Statement Export';
        console.error('Error generating Other Banks Statement Export:', error);
        return NextResponse.json(
            { success: false, message },
            { status: 500 }
        );
    }
}

