import { NextRequest, NextResponse } from 'next/server';
import * as XLSX from 'xlsx-js-style';
import { format } from 'date-fns';
import pool from '@/lib/db';
import { ensureSalaryComponentsCols } from '@/lib/db';
import { calculateDynamicSalaryComponents, parseCompanySalaryComponentsConfig } from '@/lib/salary-components-config';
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

        // 1. Fetch Consolidated Payroll with Structure Percents
        let payrollQuery = `
            SELECT 
                p.*,
                e.id as emp_db_id,
                e.pr_employee_id,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                d.pr_department_name,
                ss.pr_ctc_monthly,
                ss.pr_basic_percent,
                ss.pr_hra_percent,
                ss.pr_da_percent,
                ss.pr_components_config,
                eb.pr_bank_name as employee_bank_name,
                eb.pr_branch_name as employee_branch_name,
                eb.pr_account_number as employee_account_number,
                eb.pr_ifsc_code as employee_ifsc_code,
                eb.pr_bank_code as employee_bank_code,
                eb.pr_esi_number,
                eb.pr_pf_number,
                eb.pr_pf_uan_number
            FROM pr_payroll p
            INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('p', 'e', { preference: 'pk_first' })} AND e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE' AND e.pr_employee_type != 'DRIVER'
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            LEFT JOIN pr_salary_structure ss ON ${sqlEmployeeJoinOn('ss', 'e', { preference: 'pk_first' })} AND ss.pr_is_active = 1
            LEFT JOIN pr_employee_bank_details eb ON ${sqlEmployeeJoinOn('eb', 'e', { preference: 'pk_first' })}
            WHERE (p.pr_payroll_month = ? OR p.pr_payroll_month LIKE ?)
        `;
        const params: any[] = [month, `${month}%`];

        if (employeeIds && employeeIds.length > 0) {
            payrollQuery += ` AND p.pr_employee_id IN (?)`;
            params.push(employeeIds);
        }

        if (payrollIds && payrollIds.length > 0) {
            payrollQuery += ` AND p.pr_payroll_id IN (?)`;
            params.push(payrollIds);
        }

        payrollQuery += ` ORDER BY e.pr_employee_id ASC`;

        await ensureSalaryComponentsCols(pool);
        const [payrollRecords] = await pool.query<RowDataPacket[]>(payrollQuery, params);

        if (!payrollRecords || payrollRecords.length === 0) {
            return NextResponse.json({ success: false, message: `No payroll records found for ${month}` }, { status: 404 });
        }

        // Fetch Company Details
        const [companies] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_company_master LIMIT 1');
        const company = companies[0] || { pr_company_name: 'Company Name', pr_working_days_per_month: 26 };

        // Format Month String for Title (e.g. 2026-07 -> JULY - 2026)
        let monthTitle = month.toUpperCase();
        if (month.includes('-')) {
            const [year, m] = month.split('-');
            const monthNames = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
            monthTitle = `${monthNames[parseInt(m) - 1]} ${year}`;
        }

        // 2. Construct Worksheet Data (AOA)
        const wsData: any[][] = [];

        // Row 1: Company Name
        wsData.push([
            company.pr_company_name.toUpperCase(),
            ...Array(27).fill('')
        ]);
        // Row 2: Title
        let standardDays = 26;
        try {
            const basis = company.pr_salary_calculation_basis || 'calendar_days';
            if (basis === 'working_days') {
                standardDays = company.pr_working_days_per_month || 26;
            } else {
                if (month.includes('-')) {
                    const [yearStr, monthStr] = month.split('-');
                    standardDays = new Date(parseInt(yearStr), parseInt(monthStr), 0).getDate();
                } else {
                    standardDays = 30;
                }
            }
        } catch (e) {
            console.error('Error calculating standard days:', e);
        }

        wsData.push([
            `SALARY STATEMENT FOR THE MONTH OF ${monthTitle}`,
            ...Array(21).fill(''),
            'Worked Days',
            standardDays,
            ...Array(4).fill('')
        ]);

        // Row 3: Header Row (Main headers)
        wsData.push([
            'Sl.',
            'PF UAN No.',
            'E.S.I No.',
            'NAME OF THE STAFF',
            'DEPT',
            'BASIC+DA',
            'HRA',
            'TOTAL SALARY',
            'WKD',
            'LOP',
            'LOP',
            'BASIC+DA',
            'HRA',
            'BASIC+DA+HRA',
            'OT',
            'OT',
            'INCENTIV',
            'TTL',
            'PF',
            'ESI',
            'PF',
            'ESI',
            'ADV',
            'TDS',
            'MESS',
            'INSURANCE',
            'TTL',
            'NET'
        ]);

        // Row 4: Subheader Row (detailed names/sub-categories)
        wsData.push([
            'No.',
            '',
            '',
            '',
            '',
            'RATE',
            'RATE',
            'RATE',
            'DAYS',
            'DAYS',
            'AMT',
            'SALARY',
            'SALARY',
            'SALARY',
            'DAYS',
            'AMT',
            '',
            '',
            'DED',
            'DED',
            'CO',
            'CO',
            'DED',
            '',
            'DED',
            'DED',
            'DED',
            'SALARY'
        ]);

        let slNo = 1;

        // Running totals
        let totalBasicDaRate = 0;
        let totalHraRate = 0;
        let totalSalaryRate = 0;
        let totalWkdDays = 0;
        let totalLopDays = 0;
        let totalLopAmt = 0;
        let totalBasicDaEarned = 0;
        let totalHraEarned = 0;
        let totalBasicDaHraEarned = 0;
        let totalOtDays = 0;
        let totalOtAmt = 0;
        let totalIncentive = 0;
        let totalTtlGross = 0;
        let totalPfDed = 0;
        let totalEsiDed = 0;
        let totalPfCo = 0;
        let totalEsiCo = 0;
        let totalAdvDed = 0;
        let totalTds = 0;
        let totalMessDed = 0;
        let totalInsuranceDed = 0;
        let totalTtlDed = 0;
        let totalNetSalary = 0;

        for (const emp of payrollRecords) {
            // Rates from salary structure (aligned with new formula)
            const ctcMonthly = parseFloat(emp.pr_ctc_monthly) || 0;
            const basicPercent = parseFloat(emp.pr_basic_percent) || 0;
            const hraPercent = parseFloat(emp.pr_hra_percent) || 0;
            const daPercent = parseFloat(emp.pr_da_percent) || 0;

            const parsedCfg = parseCompanySalaryComponentsConfig(emp.pr_components_config);
            let basicDaRate = 0;
            let hraRate = 0;
            if (parsedCfg) {
                const dyn = calculateDynamicSalaryComponents({ grossMonthly: ctcMonthly, config: parsedCfg });
                basicDaRate = Math.round(dyn.amounts.basic + dyn.amounts.da);
                hraRate = Math.round(dyn.amounts.hra);
            } else {
                basicDaRate = Math.round(ctcMonthly * (basicPercent + daPercent) / 100);
                hraRate = Math.round(basicDaRate * hraPercent / 100);
            }
            const totalSalaryRateRow = basicDaRate + hraRate;

            // Attendance
            const wkdDays = parseFloat(emp.pr_present_days) || 0;
            const lopDays = parseFloat(emp.pr_lop_days) || 0;

            // Earned
            const basicEarned = parseFloat(emp.pr_basic_salary) || 0;
            const hraEarned = parseFloat(emp.pr_hra) || 0;
            const daEarned = parseFloat(emp.pr_da) || 0;

            const basicDaEarnedRow = Math.round(basicEarned + daEarned);
            const hraEarnedRow = Math.round(hraEarned);
            const basicDaHraEarnedRow = basicDaEarnedRow + hraEarnedRow;

            // LOP Amt (only if there are actual LOP days)
            const lopAmt = lopDays > 0 ? Math.round(Math.max(0, totalSalaryRateRow - basicDaHraEarnedRow)) : 0;

            // OT
            // In pr_payroll: pr_ot_hours, pr_ot_amount. Dynamic conversion using full day working hours
            const empFullDay = parseFloat(company?.pr_full_day_hours || '0');
            const rawOtHrs = includeOT ? (parseFloat(emp.pr_ot_hours) || 0) : 0;
            const otDays = rawOtHrs && empFullDay > 0
                ? Math.round((rawOtHrs / empFullDay) * 10) / 10
                : rawOtHrs;
            const rawOtAmt = parseFloat(emp.pr_ot_amount) || 0;
            const otAmt = includeOT ? Math.round(rawOtAmt) : 0;

            // Incentive
            const incentive = Math.round(parseFloat(emp.pr_incentive_amount) || 0);

            // Gross
            const adjustedGrossRaw = Math.max(0, (parseFloat(emp.pr_gross_salary) || 0) - (includeOT ? 0 : rawOtAmt));
            const ttlGross = applyNetPayableRounding(adjustedGrossRaw, emp.pr_net_payable_rounding ?? company?.pr_net_payable_rounding);

            // Deductions (Co & Ded)
            const pfDed = Math.round(parseFloat(emp.pr_pf_employee) || 0);
            const esiDed = Math.round(parseFloat(emp.pr_esi_employee) || 0);
            const pfCo = Math.round(parseFloat(emp.pr_pf_employer) || 0);
            const esiCo = Math.round(parseFloat(emp.pr_esi_employer) || 0);

            // Categorized advance deductions
            const [dedRows] = await pool.query<RowDataPacket[]>(
                `SELECT 
                    COALESCE(SUM(CASE WHEN UPPER(COALESCE(pr_advance_type, '')) LIKE '%MESS%' THEN pr_amount ELSE 0 END), 0) as mess_ded,
                    COALESCE(SUM(CASE WHEN UPPER(COALESCE(pr_advance_type, '')) LIKE '%INS%' THEN pr_amount ELSE 0 END), 0) as ins_ded,
                    COALESCE(SUM(CASE WHEN UPPER(COALESCE(pr_advance_type, '')) LIKE '%TDS%' THEN pr_amount ELSE 0 END), 0) as tds_ded,
                    COALESCE(SUM(CASE WHEN UPPER(COALESCE(pr_advance_type, '')) NOT LIKE '%MESS%' AND UPPER(COALESCE(pr_advance_type, '')) NOT LIKE '%INS%' AND UPPER(COALESCE(pr_advance_type, '')) NOT LIKE '%TDS%' THEN pr_amount ELSE 0 END), 0) as adv_ded
                 FROM pr_advance_deductions ad
                 INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ad', 'e', { preference: 'pk_first', castAsChar: true })}
                 WHERE e.id = ? AND DATE_FORMAT(ad.pr_from_date, '%Y-%m') = ?`,
                [emp.emp_db_id, month]
            );
            const messDed = Math.round(parseFloat(dedRows[0]?.mess_ded || '0'));
            const insuranceDed = Math.round(parseFloat(dedRows[0]?.ins_ded || '0'));
            const tdsDeductionFromAdvance = Math.round(parseFloat(dedRows[0]?.tds_ded || '0'));
            const advDed = Math.round(parseFloat(dedRows[0]?.adv_ded || '0'));

            // TDS / Income Tax
            const tds = Math.round(parseFloat(emp.pr_income_tax) || 0) + tdsDeductionFromAdvance;

            // Total Deduction & Net Salary
            const ttlDed = Math.round((parseFloat(emp.pr_total_deductions) || 0) * 100) / 100;
            const netSalary = includeOT
                ? Math.round((parseFloat(emp.pr_net_salary) || 0) * 100) / 100
                : applyNetPayableRounding(Math.max(0, adjustedGrossRaw - (parseFloat(emp.pr_total_deductions) || 0)), company?.pr_net_payable_rounding);

            // Add row
            wsData.push([
                slNo,
                emp.pr_pf_uan_number || '-',
                emp.pr_esi_number || '-',
                formatEmployeeName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name).toUpperCase(),
                (emp.pr_department_name || '-').toUpperCase(),
                basicDaRate,
                hraRate,
                totalSalaryRateRow,
                wkdDays,
                lopDays,
                lopAmt,
                basicDaEarnedRow,
                hraEarnedRow,
                basicDaHraEarnedRow,
                otDays,
                otAmt,
                incentive,
                ttlGross,
                pfDed,
                esiDed,
                pfCo,
                esiCo,
                advDed,
                tds,
                messDed,
                insuranceDed,
                ttlDed,
                netSalary
            ]);

            // Accumulate totals
            totalBasicDaRate += basicDaRate;
            totalHraRate += hraRate;
            totalSalaryRate += totalSalaryRateRow;
            totalWkdDays += wkdDays;
            totalLopDays += lopDays;
            totalLopAmt += lopAmt;
            totalBasicDaEarned += basicDaEarnedRow;
            totalHraEarned += hraEarnedRow;
            totalBasicDaHraEarned += basicDaHraEarnedRow;
            totalOtDays += otDays;
            totalOtAmt += otAmt;
            totalIncentive += incentive;
            totalTtlGross += ttlGross;
            totalPfDed += pfDed;
            totalEsiDed += esiDed;
            totalPfCo += pfCo;
            totalEsiCo += esiCo;
            totalAdvDed += advDed;
            totalTds += tds;
            totalMessDed += messDed;
            totalInsuranceDed += insuranceDed;
            totalTtlDed += ttlDed;
            totalNetSalary += netSalary;

            slNo++;
        }

        // Add TOTAL Row
        wsData.push([
            '', // Sl
            '', // PF UAN
            '', // ESI
            'TOTAL',
            '', // DEPT
            totalBasicDaRate,
            totalHraRate,
            totalSalaryRate,
            totalWkdDays,
            totalLopDays,
            totalLopAmt,
            totalBasicDaEarned,
            totalHraEarned,
            totalBasicDaHraEarned,
            totalOtDays,
            totalOtAmt,
            totalIncentive,
            totalTtlGross,
            totalPfDed,
            totalEsiDed,
            totalPfCo,
            totalEsiCo,
            totalAdvDed,
            totalTds,
            totalMessDed,
            totalInsuranceDed,
            totalTtlDed,
            totalNetSalary
        ]);

        // Build Worksheet
        const ws = XLSX.utils.aoa_to_sheet(wsData);

        // Merges
        ws['!merges'] = [
            { s: { r: 0, c: 0 }, e: { r: 0, c: 27 } }, // Company Name Header
            { s: { r: 1, c: 0 }, e: { r: 1, c: 21 } }, // Report Title Header
            { s: { r: 2, c: 0 }, e: { r: 3, c: 0 } }, // Sl.No
            { s: { r: 2, c: 1 }, e: { r: 3, c: 1 } }, // PF UAN
            { s: { r: 2, c: 2 }, e: { r: 3, c: 2 } }, // ESI No.
            { s: { r: 2, c: 3 }, e: { r: 3, c: 3 } }, // Name
            { s: { r: 2, c: 4 }, e: { r: 3, c: 4 } }, // Dept
            { s: { r: 2, c: 16 }, e: { r: 3, c: 16 } }, // Incentiv
            { s: { r: 2, c: 17 }, e: { r: 3, c: 17 } }, // TTL
            { s: { r: 2, c: 23 }, e: { r: 3, c: 23 } }, // TDS
            { s: { r: 2, c: 27 }, e: { r: 3, c: 27 } }  // Net Salary
        ];

        // Styles setup
        const headerFont = { name: 'Arial', sz: 9, bold: true };
        const centerAlign = { horizontal: 'center', vertical: 'center', wrapText: true };
        const rightAlign = { horizontal: 'right', vertical: 'center' };
        const leftAlign = { horizontal: 'left', vertical: 'center' };

        const thinBorder = {
            top: { style: 'thin', color: { rgb: '000000' } },
            bottom: { style: 'thin', color: { rgb: '000000' } },
            left: { style: 'thin', color: { rgb: '000000' } },
            right: { style: 'thin', color: { rgb: '000000' } }
        };

        // Header Backgrounds (light pastels to match the screenshot)
        const headerColors: { [key: number]: string } = {
            0: 'E2EFDA', 1: 'E2EFDA', 2: 'E2EFDA', // green
            3: 'FFF2CC', 4: 'FFF2CC', // yellow
            5: 'DDEBF7', 6: 'DDEBF7', 7: 'DDEBF7', // blue
            8: 'F2F2F2', 9: 'F2F2F2', 10: 'F2F2F2', // grey
            11: 'E2EFDA', 12: 'E2EFDA', 13: 'E2EFDA', // green
            14: 'FFF2CC', 15: 'FFF2CC', // yellow
            16: 'DDEBF7', 17: 'DDEBF7', // blue
            18: 'FCE4D6', 19: 'FCE4D6', 20: 'FCE4D6', 21: 'FCE4D6', 22: 'FCE4D6', 23: 'FCE4D6', 24: 'FCE4D6', 25: 'FCE4D6', 26: 'FCE4D6', // peach/reds
            27: 'E2EFDA' // green
        };

        // Apply Styles to headers
        for (let R = 2; R <= 3; ++R) {
            for (let C = 0; C <= 27; ++C) {
                const cellRef = XLSX.utils.encode_cell({ c: C, r: R });
                if (!ws[cellRef]) continue;
                ws[cellRef].s = {
                    font: headerFont,
                    fill: { fgColor: { rgb: headerColors[C] || 'FFFFFF' } },
                    alignment: centerAlign,
                    border: thinBorder
                };
            }
        }

        // Apply Title and Company styling
        if (ws['A1']) {
            ws['A1'].s = {
                font: { name: 'Arial', sz: 12, bold: true },
                alignment: leftAlign
            };
        }
        if (ws['A2']) {
            ws['A2'].s = {
                font: { name: 'Arial', sz: 10, bold: true },
                alignment: leftAlign
            };
        }
        // Style Worked Days label and value
        const workedDaysLabelRef = XLSX.utils.encode_cell({ c: 22, r: 1 });
        const workedDaysValRef = XLSX.utils.encode_cell({ c: 23, r: 1 });
        if (ws[workedDaysLabelRef]) {
            ws[workedDaysLabelRef].s = { font: { name: 'Arial', sz: 10, bold: true }, fill: { fgColor: { rgb: 'FFFF00' } }, alignment: centerAlign };
        }
        if (ws[workedDaysValRef]) {
            ws[workedDaysValRef].s = { font: { name: 'Arial', sz: 10, bold: true }, fill: { fgColor: { rgb: '92D050' } }, alignment: centerAlign };
        }

        // Apply formatting to data rows and total row
        const range = XLSX.utils.decode_range(ws['!ref'] || 'A1:AB4');
        const dataEndRow = 3 + payrollRecords.length; // 0-indexed row where data ends (TOTAL row index)

        for (let R = 4; R <= range.e.r; ++R) {
            const isTotalRow = R === dataEndRow;
            for (let C = 0; C <= 27; ++C) {
                const cell_address = XLSX.utils.encode_cell({ c: C, r: R });
                if (!ws[cell_address]) continue;

                const isNumeric = C >= 5; // Columns F to AB are numeric
                let bgCol = undefined;
                if (isTotalRow) {
                    bgCol = 'FFFF00'; // Yellow for total row
                } else if (C === 3) {
                    bgCol = 'FFF2CC'; // Light yellow for name column
                }

                ws[cell_address].s = {
                    font: { name: 'Arial', sz: 9, bold: isTotalRow },
                    alignment: isNumeric ? rightAlign : (C === 3 ? leftAlign : centerAlign),
                    border: thinBorder,
                    fill: bgCol ? { fgColor: { rgb: bgCol } } : undefined
                };
            }
        }

        // Column widths
        const wscols = [
            { wch: 5 },  // Sl
            { wch: 15 }, // PF UAN
            { wch: 15 }, // ESI
            { wch: 25 }, // Name
            { wch: 15 }, // Dept
            { wch: 10 }, // Basic+DA Rate
            { wch: 10 }, // HRA Rate
            { wch: 12 }, // Total Rate
            { wch: 6 },  // WKD Days
            { wch: 6 },  // LOP Days
            { wch: 10 }, // LOP Amt
            { wch: 12 }, // Basic+DA Earned
            { wch: 10 }, // HRA Earned
            { wch: 15 }, // Basic+DA+HRA Earned
            { wch: 6 },  // OT Days
            { wch: 10 }, // OT Amt
            { wch: 12 }, // Incentive
            { wch: 12 }, // TTL Gross
            { wch: 10 }, // PF Ded
            { wch: 10 }, // ESI Ded
            { wch: 10 }, // PF Co
            { wch: 10 }, // ESI Co
            { wch: 10 }, // Adv Ded
            { wch: 10 }, // TDS
            { wch: 10 }, // Mess Ded
            { wch: 12 }, // Insurance Ded
            { wch: 12 }, // TTL Ded
            { wch: 12 }  // Net Salary
        ];
        ws['!cols'] = wscols;

        // Write file and return
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Salary Register");

        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

        return new NextResponse(buf, {
            status: 200,
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'Content-Disposition': `attachment; filename="salary_statement_${month.replace(/[^a-zA-Z0-9_-]/g, '_')}.xlsx"`,
            },
        });

    } catch (error: any) {
        console.error('Error generating Salary Register Export:', error);
        return NextResponse.json({ success: false, message: error.message || 'Error generating Salary Register' }, { status: 500 });
    }
}
