import { NextRequest, NextResponse } from 'next/server';
import { getConsolidatedPayrollWithBankDetails } from '@/lib/db-payroll';
import * as XLSX from 'xlsx-js-style';
import { format } from 'date-fns';
import pool from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { verifyAuth, checkPermission } from '../../../utils/auth';
import { applyNetPayableRounding } from '@/lib/payroll-calculator';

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
        const { month, employeeIds, payrollIds, includeOT = true } = body;

        if (!month) {
            return NextResponse.json({ success: false, message: 'Month parameter is required' }, { status: 400 });
        }

        const data = await getConsolidatedPayrollWithBankDetails(month, employeeIds, undefined, payrollIds);

        if (!data || data.employees.length === 0) {
            return NextResponse.json({ success: false, message: `No payroll records found for ${month}` }, { status: 404 });
        }

        // Format Month String for Title (e.g. 2026-07 -> JULY - 2026)
        let monthTitle = month.toUpperCase();
        if (month.includes('-')) {
            const [year, m] = month.split('-');
            const monthNames = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
            monthTitle = `${monthNames[parseInt(m) - 1]} - ${year}`;
        }

        // 1. Construct Worksheet Data (AOA)
        const wsData: any[][] = [];

        // Row 1: Company Name
        wsData.push([
            data.company.pr_company_name.toUpperCase(),
            ...Array(17).fill('')
        ]);
        // Row 2: Title
        wsData.push([
            `WAGES REPORT FOR THE MONTH OF ${monthTitle}`,
            ...Array(17).fill('')
        ]);
        // Row 3: Spacer
        wsData.push(Array(18).fill(''));
        // Row 4: Spacer
        wsData.push(Array(18).fill(''));

        // Row 5: Table Header Columns (18 columns A to R)
        wsData.push([
            'SL.No',
            'Name of the Employee',
            'PF UAN NUMBER',
            'PF NUMBER',
            'ESI NUMBER',
            'No.of Days Worked',
            'Monthly Rate of Wages',
            'daily rate',
            'Basic Wages',
            'Dearness Allowance',
            'Basic + D.A',
            'TOTAL WAGES',
            'Provident Fund',
            'E.S.I',
            'Advance Loan',
            'Total Deductions',
            'BALANCE ADVANCE',
            'Net Wages Paid'
        ]);

        // Row 6+: Employee Data rows
        let slNo = 1;
        
        let totalWorkingDaysRate = 0;
        let totalDailyRate = 0;
        let totalBasicWages = 0;
        let totalDa = 0;
        let totalBasicPlusDa = 0;
        let totalWages = 0;
        let totalPf = 0;
        let totalEsi = 0;
        let totalEsiEmployer = 0;
        let totalAdvance = 0;
        let totalDeductions = 0;
        let totalNet = 0;
        let totalDaysWorked = 0;
        let totalBalanceAdvance = 0;

        // Statistics for bottom summary
        let pfTotalWages = 0;
        let esiTotalWages = 0;

        for (const emp of data.employees) {
            const standardWorkingDays = parseFloat(emp.pr_total_working_days) || data.company.pr_working_days_per_month || 26;
            const monthlyRate = parseFloat(emp.pr_ctc_monthly) || 0;
            const dailyRate = standardWorkingDays > 0 ? (monthlyRate / standardWorkingDays) : 0;
            
            const basic = parseFloat(emp.pr_basic_salary) || 0;
            const da = parseFloat(emp.pr_da) || 0;
            const basicPlusDa = basic + da;
            const rawOt = parseFloat(emp.pr_ot_amount) || 0;
            const grossWages = includeOT ? (parseFloat(emp.pr_gross_salary) || 0) : Math.max(0, (parseFloat(emp.pr_gross_salary) || 0) - rawOt);
            
            const pf = parseFloat(emp.pr_pf_employee) || 0;
            const esi = parseFloat(emp.pr_esi_employee) || 0;
            const esiEmployer = parseFloat(emp.pr_esi_employer) || 0;
            const advance = parseFloat(emp.pr_advance_deduction) || 0;
            const deductions = parseFloat(emp.pr_total_deductions) || 0;
            const net = includeOT
                ? (parseFloat(emp.pr_net_salary) || 0)
                : applyNetPayableRounding(Math.max(0, grossWages - deductions), emp.pr_net_payable_rounding ?? data.company?.pr_net_payable_rounding);
            const daysWorked = parseFloat(emp.pr_present_days) || 0;

            // Calculate dynamic balance advance (Outstanding Balance)
            let balanceAdvance = 0;
            try {
                // Total payments given up to the end of the selected month
                const empLookupCol = emp.emp_db_id ? 'e.id' : 'e.pr_employee_id';
                const empLookupVal = emp.emp_db_id || emp.pr_employee_id;
                const [givenRows] = await pool.query<RowDataPacket[]>(
                    `SELECT COALESCE(SUM(ap.pr_amount), 0) as total_given
                     FROM pr_advance_payments ap
                     INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ap', 'e', { preference: 'pk_first', castAsChar: true })}
                     WHERE ${empLookupCol} = ? AND DATE_FORMAT(ap.pr_date_given, '%Y-%m') <= ?`,
                    [empLookupVal, month]
                );
                const totalGiven = parseFloat(givenRows[0]?.total_given || '0');

                // Total deductions recorded up to the end of the selected month (including current month's deduction)
                const [dedRows] = await pool.query<RowDataPacket[]>(
                    `SELECT COALESCE(SUM(ad.pr_amount), 0) as total_ded
                     FROM pr_advance_deductions ad
                     INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ad', 'e', { preference: 'pk_first', castAsChar: true })}
                     WHERE ${empLookupCol} = ? AND DATE_FORMAT(ad.pr_from_date, '%Y-%m') <= ?`,
                    [empLookupVal, month]
                );
                const totalDed = parseFloat(dedRows[0]?.total_ded || '0');

                balanceAdvance = Math.max(0, totalGiven - totalDed);
            } catch (e) {
                console.error('Error fetching balance advance:', e);
            }

            const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
            wsData.push([
                slNo,
                formatEmployeeName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name).toUpperCase(),
                emp.pr_pf_uan_number || '-',
                emp.pr_pf_number || '-',
                emp.pr_esi_number || '-',
                daysWorked,
                round2(monthlyRate),
                round2(dailyRate),
                round2(basic),
                round2(da),
                round2(basicPlusDa),
                round2(grossWages),
                round2(pf),
                round2(esi),
                round2(advance),
                round2(deductions),
                round2(balanceAdvance),
                round2(net)
            ]);

            // Running totals
            totalWorkingDaysRate += monthlyRate;
            totalDailyRate += dailyRate;
            totalBasicWages += basic;
            totalDa += da;
            totalBasicPlusDa += basicPlusDa;
            totalWages += grossWages;
            totalPf += pf;
            totalEsi += esi;
            totalEsiEmployer += esiEmployer;
            totalAdvance += advance;
            totalDeductions += deductions;
            totalNet += net;
            totalDaysWorked += daysWorked;
            totalBalanceAdvance += balanceAdvance;

            // Summary aggregates
            if (pf > 0) {
                pfTotalWages += Math.min(basic + da, 15000);
            }
            if (esi > 0 || (parseFloat(emp.pr_esi_employer) || 0) > 0) {
                esiTotalWages += grossWages; // ESI is on gross
            }

            slNo++;
        }

        // Add TOTAL Row
        const round2Total = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
        wsData.push([
            '',
            'TOTAL',
            '',
            '',
            '',
            totalDaysWorked,
            round2Total(totalWorkingDaysRate),
            round2Total(totalDailyRate),
            round2Total(totalBasicWages),
            round2Total(totalDa),
            round2Total(totalBasicPlusDa),
            round2Total(totalWages),
            round2Total(totalPf),
            round2Total(totalEsi),
            round2Total(totalAdvance),
            round2Total(totalDeductions),
            round2Total(totalBalanceAdvance),
            round2Total(totalNet)
        ]);

        // Add Spacer Rows
        wsData.push([]);
        wsData.push([]);

        // Add PF & ESI Summary Block
        const pfShareEmployee = Math.round(totalPf);
        const pfShareEmployer = Math.round(pfTotalWages * 0.13); // 13% employer share (includes admin charges)
        const totalPfAmount = pfShareEmployee + pfShareEmployer;

        const esiShareEmployee = Math.round(totalEsi); // Use actual accumulated employee ESI
        const esiShareEmployer = Math.round(totalEsiEmployer); // Use actual accumulated employer ESI
        const totalEsiAmount = esiShareEmployee + esiShareEmployer;

        // Rows for Summary Box
        const summaryStartRow = wsData.length;
        wsData.push(['', '', '', '', '', '', '', '', '', 'PF TOTAL WAGES', Math.round(pfTotalWages), '', '', 'ESI TOTAL WAGES', '', '', '', Math.round(esiTotalWages)]);
        wsData.push(['', '', '', '', '', '', '', '', '', 'PF EMPLOYEES SHARE 12%', pfShareEmployee, '', '', 'ESI EMPLOYEES SHARE 0.75%', '', '', '', esiShareEmployee]);
        wsData.push(['', '', '', '', '', '', '', '', '', 'PF EMPLOYERS SHARE 13%', pfShareEmployer, '', '', 'ESI EMPLOYERS SHARE 3.25%', '', '', '', esiShareEmployer]);
        wsData.push(['', '', '', '', '', '', '', '', '', 'TOTAL PF AMOUNT', totalPfAmount, '', '', 'TOTAL ESI AMOUNT', '', '', '', totalEsiAmount]);

        // 2. Build Worksheet
        const ws = XLSX.utils.aoa_to_sheet(wsData);

        // 3. Merges setup
        ws['!merges'] = [
            // Merges for Headings
            { s: { r: 0, c: 0 }, e: { r: 0, c: 17 } },
            { s: { r: 1, c: 0 }, e: { r: 1, c: 17 } },

            // Merges for Summary Block
            { s: { r: summaryStartRow, c: 10 }, e: { r: summaryStartRow, c: 12 } },
            { s: { r: summaryStartRow + 1, c: 10 }, e: { r: summaryStartRow + 1, c: 12 } },
            { s: { r: summaryStartRow + 2, c: 10 }, e: { r: summaryStartRow + 2, c: 12 } },
            { s: { r: summaryStartRow + 3, c: 10 }, e: { r: summaryStartRow + 3, c: 12 } },
            
            { s: { r: summaryStartRow, c: 13 }, e: { r: summaryStartRow, c: 16 } },
            { s: { r: summaryStartRow + 1, c: 13 }, e: { r: summaryStartRow + 1, c: 16 } },
            { s: { r: summaryStartRow + 2, c: 13 }, e: { r: summaryStartRow + 2, c: 16 } },
            { s: { r: summaryStartRow + 3, c: 13 }, e: { r: summaryStartRow + 3, c: 16 } },
        ];

        // 4. Styles setup
        // Define fonts, borders, fills
        const headerFont = { name: 'Arial', sz: 12, bold: true, color: { rgb: '000000' } };
        const centerAlign = { horizontal: 'center', vertical: 'center' };
        const rightAlign = { horizontal: 'right', vertical: 'center' };
        const leftAlign = { horizontal: 'left', vertical: 'center' };
        
        const thinBorder = {
            top: { style: 'thin', color: { rgb: '000000' } },
            bottom: { style: 'thin', color: { rgb: '000000' } },
            left: { style: 'thin', color: { rgb: '000000' } },
            right: { style: 'thin', color: { rgb: '000000' } }
        };

        // Table headers (Row 5)
        const headerCols = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R'];
        const headerColors: { [key: string]: string } = {
            'A': 'E1D5E7', 'B': 'E1D5E7', // Light Purple
            'C': 'FFF2CC', 'D': 'FFF2CC', 'E': 'FFF2CC', // Light Peach
            'F': 'E2EFDA', 'G': 'E2EFDA', 'H': 'E2EFDA', // Light Green
            'I': 'FCE4D6', 'J': 'FCE4D6', 'K': 'FCE4D6', // Light Salmon
            'L': 'DDEBF7', // Light Blue
            'M': 'E1D5E7', 'N': 'E1D5E7', 'O': 'E1D5E7', 'P': 'E1D5E7', // Light Purple
            'Q': 'FFF2CC', // Light Yellow/Peach
            'R': 'DDEBF7' // Light Blue
        };
        headerCols.forEach(col => {
            const cellRef = `${col}5`;
            ws[cellRef].s = {
                font: { name: 'Arial', sz: 10, bold: true },
                fill: { fgColor: { rgb: headerColors[col] } },
                alignment: centerAlign,
                border: thinBorder
            };
        });

        // Apply formatting to headings
        if (ws['A1']) {
            ws['A1'].s = {
                font: { name: 'Arial', sz: 12, bold: true },
                alignment: centerAlign
            };
        }
        if (ws['A2']) {
            ws['A2'].s = {
                font: { name: 'Arial', sz: 11, bold: true },
                alignment: centerAlign
            };
        }

        // Apply formatting to data rows and total rows
        const range = XLSX.utils.decode_range(ws['!ref'] || 'A1:R5');
        const dataEndRow = 5 + data.employees.length; // Row index (0-indexed) where data ends

        for (let R = 5; R <= range.e.r; ++R) { // Start from row index 5 (Row 6) for data/summary rows
            const isTotalRow = R === dataEndRow;
            const isSummaryBox = R >= summaryStartRow;
            
            for (let C = range.s.c; C <= range.e.c; ++C) {
                const cell_address = XLSX.utils.encode_cell({ c: C, r: R });
                if (!ws[cell_address]) continue;

                if (isSummaryBox) {
                    // Summary block styling
                    const isLabel = C === 9 || C === 13;
                    const isTotalAmountRow = R === (summaryStartRow + 3);
                    ws[cell_address].s = {
                        font: { name: 'Arial', sz: 10, bold: true },
                        alignment: isLabel ? rightAlign : centerAlign,
                        border: thinBorder,
                        fill: { fgColor: { rgb: isTotalAmountRow ? 'FFFF00' : 'F2F2F2' } }
                    };
                } else {
                    // Data & Total Row styling
                    const isNumeric = C >= 5; // Columns F to R are numeric
                    let bgCol = undefined;
                    if (isTotalRow) {
                        bgCol = 'FFFF00'; // Bright Yellow for totals
                    } else if (C === 1) { // Column B (Name of Employee)
                        bgCol = 'E1D5E7'; // Light Purple background
                    }
                    ws[cell_address].s = {
                        font: { name: 'Arial', sz: 9, bold: isTotalRow },
                        alignment: isNumeric ? rightAlign : (C === 1 ? leftAlign : centerAlign),
                        border: thinBorder,
                        fill: bgCol ? { fgColor: { rgb: bgCol } } : undefined
                    };
                }
            }
        }

        // Set column widths
        const wscols = [
            { wch: 6 },  // SL.No
            { wch: 25 }, // Name
            { wch: 18 }, // PF UAN
            { wch: 28 }, // PF Number
            { wch: 15 }, // ESI Number
            { wch: 15 }, // Days Worked
            { wch: 20 }, // Monthly Rate
            { wch: 10 }, // daily rate
            { wch: 12 }, // Basic Wages
            { wch: 18 }, // DA
            { wch: 15 }, // Basic + DA
            { wch: 15 }, // TOTAL WAGES
            { wch: 15 }, // PF
            { wch: 10 }, // ESI
            { wch: 15 }, // Advance
            { wch: 15 }, // Total Deductions
            { wch: 18 }, // Balance Advance
            { wch: 15 }  // Net Paid
        ];
        ws['!cols'] = wscols;

        // 5. Write file & return response
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Wages Register");

        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

        return new NextResponse(buf, {
            status: 200,
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'Content-Disposition': `attachment; filename="wages_register_${month.replace(/[^a-zA-Z0-9_-]/g, '_')}.xlsx"`,
            },
        });

    } catch (error: any) {
        console.error('Error generating Wages Register Export:', error);
        return NextResponse.json({ success: false, message: error.message || 'Error generating Wages Register' }, { status: 500 });
    }
}
