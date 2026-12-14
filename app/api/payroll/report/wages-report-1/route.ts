import { NextRequest, NextResponse } from 'next/server';
import { getConsolidatedPayrollWithBankDetails } from '@/lib/db-payroll';
import * as XLSX from 'xlsx-js-style';
import pool from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { verifyAuth, checkPermission } from '../../../utils/auth';
import { applyNetPayableRounding } from '@/lib/payroll-calculator';

export const dynamic = 'force-dynamic';

const SHORT_MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUNE', 'JULY', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const SHEET_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function formatShortMonthTitle(month: string): { titleMonth: string; sheetName: string } {
    if (month.includes('-')) {
        const [year, m] = month.split('-');
        const idx = parseInt(m, 10) - 1;
        if (!Number.isNaN(idx) && idx >= 0 && idx < 12) {
            return {
                titleMonth: `${SHORT_MONTHS[idx]} - ${year}`,
                sheetName: `${SHEET_MONTHS[idx]}-${year.slice(-2)}`,
            };
        }
    }
    return {
        titleMonth: month.toUpperCase(),
        sheetName: 'Wages Report 1',
    };
}

function makeBorder(
    top: 'thin' | 'medium' | undefined = 'thin',
    bottom: 'thin' | 'medium' | undefined = 'thin',
    left: 'thin' | 'medium' | undefined = 'thin',
    right: 'thin' | 'medium' | undefined = 'thin'
) {
    const b: Record<string, { style: string; color: { rgb: string } }> = {};
    if (top) b.top = { style: top, color: { rgb: '000000' } };
    if (bottom) b.bottom = { style: bottom, color: { rgb: '000000' } };
    if (left) b.left = { style: left, color: { rgb: '000000' } };
    if (right) b.right = { style: right, color: { rgb: '000000' } };
    return b;
}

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
        } = body;

        if (!month) {
            return NextResponse.json({ success: false, message: 'Month parameter is required' }, { status: 400 });
        }

        const data = await getConsolidatedPayrollWithBankDetails(month, employeeIds, companyId, payrollIds);

        if (!data || data.employees.length === 0) {
            return NextResponse.json({ success: false, message: `No payroll records found for ${month}` }, { status: 404 });
        }

        const { titleMonth, sheetName } = formatShortMonthTitle(month);

        const companyName = (data.company?.pr_company_name || 'COMPANY').toUpperCase();
        const companyAddress = [data.company?.pr_address_line1, data.company?.pr_address_line2]
            .filter(Boolean)
            .join(', ')
            .toUpperCase();
        const companyCityPin = [
            data.company?.pr_city ? String(data.company.pr_city).toUpperCase() : '',
            data.company?.pr_pincode ? String(data.company.pr_pincode).trim() : '',
        ]
            .filter(Boolean)
            .join(' -');

        // Build worksheet grid (21 columns: A..U)
        const COL_COUNT = 21;
        const emptyRow = () => Array(COL_COUNT).fill('');
        const wsData: any[][] = [];

        // Row 1 (index 0): Act Title
        const r1 = emptyRow();
        r1[0] = 'PAYMENT OF WAGES ACT 1936';
        wsData.push(r1);

        // Row 2 (index 1): Rules Subtitle
        const r2 = emptyRow();
        r2[0] = '( Tamil Nadu payment of wages rules,1937 )';
        wsData.push(r2);

        // Row 3 (index 2): Register Month Title
        const r3 = emptyRow();
        r3[0] = `WAGES REGISTER FOR THE MONTH OF ${titleMonth}`;
        wsData.push(r3);

        // Row 4 (index 3): Company Details
        const r4 = emptyRow();
        r4[0] = 'M/s.';
        r4[1] = companyName;
        r4[8] = companyAddress;
        r4[18] = companyCityPin;
        wsData.push(r4);

        // Row 5 (index 4): Table Header (A5:U5)
        wsData.push([
            'Sl.No',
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
            ' ',
            'TOTAL WAGES',
            'Provident Fund',
            'E.S.I',
            'Debit note ',
            'Advance Loan',
            'Total Deductions',
            'BALANCE ADVANCE ',
            'Net Wages Paid',
            'Signature of the Employee',
        ]);

        // Employee rows (Row 6+)
        let slNo = 1;
        let totalDaysWorked = 0;
        let totalMonthlyRate = 0;
        let totalDailyRate = 0;
        let totalBasic = 0;
        let totalDa = 0;
        let totalBasicPlusDa = 0;
        let totalWages = 0;
        let totalPf = 0;
        let totalEsi = 0;
        let totalEsiEmployer = 0;
        let totalDebitNote = 0;
        let totalAdvance = 0;
        let totalDeductions = 0;
        let totalBalanceAdvance = 0;
        let totalNet = 0;

        let pfTotalWages = 0;
        let esiTotalWages = 0;

        const rowMetadata: Array<{ standardWorkingDays: number; hasFormulaDeductions: boolean; hasFormulaNet: boolean }> = [];

        const daysInSelectedMonth = (() => {
            if (month.includes('-')) {
                const [y, m] = month.split('-').map(Number);
                if (y && m) return new Date(y, m, 0).getDate();
            }
            return 31;
        })();

        for (const emp of data.employees) {
            const standardWorkingDays =
                parseFloat(emp.pr_total_working_days) ||
                data.company?.pr_working_days_per_month ||
                daysInSelectedMonth;
            const daysWorked = parseFloat(emp.pr_present_days) || 0;
            const rawMonthlyRate = parseFloat(emp.pr_ctc_monthly) || parseFloat(emp.pr_gross_salary) || 0;
            const monthlyRate = Math.round(rawMonthlyRate);
            const dailyRate = standardWorkingDays > 0 ? Math.round(monthlyRate / standardWorkingDays) : 0;

            const basic = Math.round(parseFloat(emp.pr_basic_salary) || 0);
            const da = Math.round(parseFloat(emp.pr_da) || 0);
            const basicPlusDa = basic + da;

            let rawGross = parseFloat(emp.pr_gross_salary) || 0;
            if (!includeOT) {
                rawGross = Math.max(0, rawGross - (parseFloat(emp.pr_ot_amount) || 0));
            }
            if (!includeAdvanceGiven) {
                rawGross = Math.max(0, rawGross - (parseFloat(emp.pr_advance_payment) || 0));
            }
            const grossWages = applyNetPayableRounding(rawGross, emp.pr_net_payable_rounding ?? data.company?.pr_net_payable_rounding);

            const pf = Math.round(parseFloat(emp.pr_pf_employee) || 0);
            const esi = Math.round(parseFloat(emp.pr_esi_employee) || 0);
            const esiEmployer = parseFloat(emp.pr_esi_employer) || 0;
            const messFees = includeAdvanceDeduction ? (parseFloat(emp.pr_mess_fees) || 0) : 0;
            const debitNote = Math.round(
                (parseFloat(emp.pr_custom_deduction_amount) || 0) +
                (parseFloat(emp.pr_professional_tax) || 0) +
                (parseFloat(emp.pr_income_tax) || 0) +
                messFees
            );
            const advance = includeAdvanceDeduction ? Math.round(parseFloat(emp.pr_advance_deduction) || 0) : 0;

            let rawDeductions = parseFloat(emp.pr_total_deductions) || (pf + esi + debitNote + advance);
            if (!includeAdvanceDeduction) {
                rawDeductions = Math.max(
                    0,
                    rawDeductions - (parseFloat(emp.pr_advance_deduction) || 0) - (parseFloat(emp.pr_mess_fees) || 0)
                );
            }
            const deductions = Math.round(rawDeductions * 100) / 100;

            const allOptionsDefault = includeOT && includeAdvanceGiven && includeAdvanceDeduction;
            const net = allOptionsDefault && emp.pr_net_salary !== undefined && emp.pr_net_salary !== null
                ? Math.round((parseFloat(emp.pr_net_salary) || 0) * 100) / 100
                : applyNetPayableRounding(Math.max(0, rawGross - rawDeductions), emp.pr_net_payable_rounding ?? data.company?.pr_net_payable_rounding);

            // Dynamic balance advance (Outstanding Balance)
            let balanceAdvance = 0;
            try {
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

                const [dedRows] = await pool.query<RowDataPacket[]>(
                    `SELECT COALESCE(SUM(ad.pr_amount), 0) as total_ded
                     FROM pr_advance_deductions ad
                     INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ad', 'e', { preference: 'pk_first', castAsChar: true })}
                     WHERE ${empLookupCol} = ? AND DATE_FORMAT(ad.pr_from_date, '%Y-%m') <= ?`,
                    [empLookupVal, month]
                );
                const totalDed = parseFloat(dedRows[0]?.total_ded || '0');
                balanceAdvance = Math.round(Math.max(0, totalGiven - totalDed));
            } catch (e) {
                console.error('Error fetching balance advance:', e);
            }

            const uanRaw = emp.pr_pf_uan_number ? String(emp.pr_pf_uan_number).trim() : '';
            const uanVal: string | number = uanRaw && /^\d+$/.test(uanRaw) ? Number(uanRaw) : (uanRaw || '-');
            const pfNumVal = emp.pr_pf_number ? String(emp.pr_pf_number).trim() : '-';
            const esiRaw = emp.pr_esi_number ? String(emp.pr_esi_number).trim() : '';
            const esiNumVal: string | number = esiRaw && /^\d+$/.test(esiRaw) ? Number(esiRaw) : (esiRaw || '-');

            wsData.push([
                slNo,
                formatEmployeeName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name).toUpperCase(),
                uanVal,
                pfNumVal,
                esiNumVal,
                daysWorked,
                monthlyRate,
                dailyRate,
                basic,
                da,
                basicPlusDa,
                '',
                grossWages,
                pf,
                esi,
                debitNote,
                advance,
                deductions,
                balanceAdvance,
                net,
                '',
            ]);

            rowMetadata.push({
                standardWorkingDays,
                hasFormulaDeductions: pf + esi + debitNote + advance === deductions,
                hasFormulaNet: grossWages - deductions === net,
            });

            totalDaysWorked += daysWorked;
            totalMonthlyRate += monthlyRate;
            totalDailyRate += dailyRate;
            totalBasic += basic;
            totalDa += da;
            totalBasicPlusDa += basicPlusDa;
            totalWages += grossWages;
            totalPf += pf;
            totalEsi += esi;
            totalEsiEmployer += esiEmployer;
            totalDebitNote += debitNote;
            totalAdvance += advance;
            totalDeductions += deductions;
            totalBalanceAdvance += balanceAdvance;
            totalNet += net;

            if (pf > 0) {
                pfTotalWages += Math.min(basicPlusDa, 15000);
            }
            if (esi > 0 || esiEmployer > 0) {
                esiTotalWages += grossWages;
            }

            slNo++;
        }

        const firstDataRow = 6; // 1-indexed Excel row
        const lastDataRow = 5 + data.employees.length;
        const totalRowNum = lastDataRow + 1;

        // TOTAL Row
        wsData.push([
            '',
            'TOTAL',
            '',
            '',
            '',
            totalDaysWorked,
            totalMonthlyRate,
            totalDailyRate,
            totalBasic,
            totalDa,
            totalBasicPlusDa,
            '',
            totalWages,
            totalPf,
            totalEsi,
            totalDebitNote,
            totalAdvance,
            totalDeductions,
            totalBalanceAdvance,
            totalNet,
            '',
        ]);

        // Spacer row
        wsData.push(emptyRow());

        // PF & ESI Summary Block (4 rows)
        const summaryStartIdx = wsData.length; // 0-indexed
        const summaryStartNum = summaryStartIdx + 1; // 1-indexed

        const pfWagesRounded = Math.round(pfTotalWages);
        const pfEmpShare = Math.round(totalPf);
        const pfEmprShare = Math.round(pfWagesRounded * 0.13);
        const pfTotalAmount = pfEmpShare + pfEmprShare;

        const esiWagesRounded = Math.round(esiTotalWages);
        const esiEmpShare = Math.round(totalEsi);
        const esiEmprShare = Math.round(totalEsiEmployer);
        const esiTotalAmount = esiEmpShare + esiEmprShare;

        const sumRow1 = emptyRow();
        sumRow1[1] = 'PF TOTAL WAGES';
        sumRow1[10] = pfWagesRounded;
        sumRow1[12] = 'ESI TOTAL WAGES';
        sumRow1[19] = esiWagesRounded;
        wsData.push(sumRow1);

        const sumRow2 = emptyRow();
        sumRow2[1] = 'PF EMPLOYEES SHARE  12%';
        sumRow2[10] = pfEmpShare;
        sumRow2[12] = 'ESI EMPLOYEES SHARE  0.75%';
        sumRow2[19] = esiEmpShare;
        wsData.push(sumRow2);

        const sumRow3 = emptyRow();
        sumRow3[1] = 'PF EMPLOYERS SHARE  13%';
        sumRow3[10] = pfEmprShare;
        sumRow3[12] = 'ESI EMPLOYERS SHARE  3.25%';
        sumRow3[19] = esiEmprShare;
        wsData.push(sumRow3);

        const sumRow4 = emptyRow();
        sumRow4[1] = 'TOTAL PF AMOUNT';
        sumRow4[10] = pfTotalAmount;
        sumRow4[12] = 'TOTAL ESI AMOUNT';
        sumRow4[19] = esiTotalAmount;
        wsData.push(sumRow4);

        // Create worksheet
        const ws = XLSX.utils.aoa_to_sheet(wsData);

        // Merges (0-indexed)
        ws['!merges'] = [
            { s: { r: 0, c: 0 }, e: { r: 0, c: 20 } }, // A1:U1
            { s: { r: 1, c: 0 }, e: { r: 1, c: 20 } }, // A2:U2
            { s: { r: 2, c: 0 }, e: { r: 2, c: 20 } }, // A3:U3
            { s: { r: 3, c: 1 }, e: { r: 3, c: 7 } },  // B4:H4
            { s: { r: 3, c: 8 }, e: { r: 3, c: 17 } }, // I4:R4
            { s: { r: 3, c: 18 }, e: { r: 3, c: 20 } }, // S4:U4
            // Summary labels B..J and M..R
            { s: { r: summaryStartIdx, c: 1 }, e: { r: summaryStartIdx, c: 9 } },
            { s: { r: summaryStartIdx + 1, c: 1 }, e: { r: summaryStartIdx + 1, c: 9 } },
            { s: { r: summaryStartIdx + 2, c: 1 }, e: { r: summaryStartIdx + 2, c: 9 } },
            { s: { r: summaryStartIdx + 3, c: 1 }, e: { r: summaryStartIdx + 3, c: 9 } },
            { s: { r: summaryStartIdx, c: 12 }, e: { r: summaryStartIdx, c: 17 } },
            { s: { r: summaryStartIdx + 1, c: 12 }, e: { r: summaryStartIdx + 1, c: 17 } },
            { s: { r: summaryStartIdx + 2, c: 12 }, e: { r: summaryStartIdx + 2, c: 17 } },
            { s: { r: summaryStartIdx + 3, c: 12 }, e: { r: summaryStartIdx + 3, c: 17 } },
            // Summary ESI values S..T
            { s: { r: summaryStartIdx, c: 18 }, e: { r: summaryStartIdx, c: 19 } },
            { s: { r: summaryStartIdx + 1, c: 18 }, e: { r: summaryStartIdx + 1, c: 19 } },
            { s: { r: summaryStartIdx + 2, c: 18 }, e: { r: summaryStartIdx + 2, c: 19 } },
            { s: { r: summaryStartIdx + 3, c: 18 }, e: { r: summaryStartIdx + 3, c: 19 } },
        ];

        // Colors matching 7.SRT(TOOLS) SALARY OCT -26 .xlsx
        const FILL_YELLOW = { fgColor: { rgb: 'FFFF00' } };
        const FILL_GRAY = { fgColor: { rgb: 'D9D9D9' } };
        const FILL_PEACH = { fgColor: { rgb: 'F2DCDB' } };
        const FILL_GREEN = { fgColor: { rgb: 'EBF1DE' } };
        const FILL_PURPLE = { fgColor: { rgb: 'CCC0DA' } };
        const FILL_AQUA = { fgColor: { rgb: 'DAEEF3' } };

        const centerAlign = { horizontal: 'center', vertical: 'center' };
        const centerWrapAlign = { horizontal: 'center', vertical: 'center', wrapText: true };
        const nameLeftAlign = { horizontal: 'left', vertical: 'center', indent: 1 };
        const vCenterAlign = { vertical: 'center' };

        // Style Rows 1..3 (A..U)
        for (let r = 0; r <= 2; r++) {
            for (let c = 0; c < COL_COUNT; c++) {
                const ref = XLSX.utils.encode_cell({ r, c });
                if (!ws[ref]) ws[ref] = { t: 's', v: '' };
                ws[ref].s = {
                    font: {
                        name: 'Palatino Linotype',
                        sz: r === 2 ? 14 : 13,
                        bold: true,
                        color: { rgb: '000000' },
                    },
                    fill: r === 2 ? FILL_YELLOW : undefined,
                    alignment: centerAlign,
                    border: makeBorder(
                        r === 0 ? 'medium' : 'thin',
                        'thin',
                        c === 0 ? 'medium' : 'thin',
                        c === COL_COUNT - 1 ? 'medium' : 'thin'
                    ),
                };
            }
        }

        // Style Row 4 (Company Details)
        for (let c = 0; c < COL_COUNT; c++) {
            const ref = XLSX.utils.encode_cell({ r: 3, c });
            if (!ws[ref]) ws[ref] = { t: 's', v: '' };
            const isMs = c === 0;
            const isName = c >= 1 && c <= 7;
            const isAddr = c >= 8 && c <= 17;
            const fontSz = isMs ? 13 : isName ? 16 : isAddr ? 13 : 13;
            ws[ref].s = {
                font: {
                    name: 'Bookman Old Style',
                    sz: fontSz,
                    bold: true,
                    color: { rgb: '0070C0' },
                },
                alignment: isMs ? vCenterAlign : centerWrapAlign,
                border: makeBorder(
                    'thin',
                    'thin',
                    c === 0 ? 'medium' : c === 1 || c === 8 || c === 18 ? 'thin' : undefined,
                    c === COL_COUNT - 1 ? 'medium' : c === 0 || c === 7 || c === 17 ? 'thin' : undefined
                ),
            };
        }

        // Style Row 5 (Table Headers)
        for (let c = 0; c < COL_COUNT; c++) {
            const ref = XLSX.utils.encode_cell({ r: 4, c });
            if (!ws[ref]) ws[ref] = { t: 's', v: '' };
            let fill = FILL_GRAY;
            if (c >= 2 && c <= 4) fill = FILL_PEACH;
            else if (c === 5) fill = FILL_GREEN;
            else if (c === 12 || c === 19) fill = FILL_AQUA;

            const isDailyRate = c === 7;
            ws[ref].s = {
                font: {
                    name: 'Palatino Linotype',
                    sz: isDailyRate ? 13 : 12,
                    bold: true,
                    color: { rgb: isDailyRate ? 'FF0000' : '000000' },
                },
                fill,
                alignment: centerWrapAlign,
                border: makeBorder(
                    'thin',
                    'thin',
                    c === 0 ? 'medium' : 'thin',
                    c === COL_COUNT - 1 ? 'medium' : 'thin'
                ),
            };
        }

        // Style Employee Data Rows (Row 6 .. lastDataRow) and inject Excel formulas
        for (let i = 0; i < data.employees.length; i++) {
            const rIdx = 5 + i;
            const rowNum = rIdx + 1;
            const meta = rowMetadata[i];

            // Inject live formulas for H (daily rate), K (Basic+DA), R (Total Deductions), T (Net Wages Paid)
            const hRef = `H${rowNum}`;
            if (meta.standardWorkingDays > 0) {
                ws[hRef] = { t: 'n', f: `G${rowNum}/${meta.standardWorkingDays}`, v: ws[hRef]?.v ?? 0 };
            }
            const kRef = `K${rowNum}`;
            ws[kRef] = { t: 'n', f: `I${rowNum}+J${rowNum}`, v: ws[kRef]?.v ?? 0 };

            const rRef = `R${rowNum}`;
            if (meta.hasFormulaDeductions) {
                ws[rRef] = { t: 'n', f: `N${rowNum}+O${rowNum}+P${rowNum}+Q${rowNum}`, v: ws[rRef]?.v ?? 0 };
            }

            const tRef = `T${rowNum}`;
            if (meta.hasFormulaNet) {
                ws[tRef] = { t: 'n', f: `M${rowNum}-R${rowNum}`, v: ws[tRef]?.v ?? 0 };
            }

            for (let c = 0; c < COL_COUNT; c++) {
                const ref = XLSX.utils.encode_cell({ r: rIdx, c });
                if (!ws[ref]) ws[ref] = { t: 's', v: '' };

                let fontName = 'Arial';
                let fontSz = 14;
                if (c === 0 || c === 20) {
                    fontName = 'Arial';
                    fontSz = 13;
                } else if (c === 1 || c === 2 || c === 5 || c === 6) {
                    fontName = 'Bookman Old Style';
                    fontSz = 13;
                } else if (c === 3 || c === 4) {
                    fontName = 'Cambria';
                    fontSz = 13;
                }

                let fill: { fgColor: { rgb: string } } | undefined;
                if (c === 1) fill = FILL_PURPLE;
                else if (c === 5) fill = FILL_GREEN;
                else if (c === 12 || c === 19) fill = FILL_AQUA;

                const alignment: { horizontal?: string; vertical: string; indent?: number } =
                    c === 1 ? nameLeftAlign : centerAlign;

                let numFmt = 'General';
                if (c === 5) numFmt = '0.0';
                else if (c === 2 && typeof ws[ref].v === 'number') numFmt = '0';
                else if (c >= 6 && c <= 19 && c !== 11) {
                    numFmt = c >= 14 && c <= 16 ? '#,##0;(#,##0);"-"' : '#,##0';
                }

                ws[ref].z = numFmt;
                ws[ref].s = {
                    font: { name: fontName, sz: fontSz, bold: true, color: { rgb: '000000' } },
                    fill,
                    alignment,
                    numFmt,
                    border: makeBorder(
                        'thin',
                        'thin',
                        c === 0 ? 'medium' : 'thin',
                        c === COL_COUNT - 1 ? 'medium' : 'thin'
                    ),
                };
            }
        }

        // Style TOTAL Row & inject SUM formulas
        const totalRowIdx = totalRowNum - 1;
        const colLetters = 'ABCDEFGHIJKLMNOPQRSTU'.split('');
        for (let c = 0; c < COL_COUNT; c++) {
            const ref = XLSX.utils.encode_cell({ r: totalRowIdx, c });
            if (!ws[ref]) ws[ref] = { t: 's', v: '' };

            const isSumCol = (c >= 5 && c <= 10) || (c >= 12 && c <= 19);
            if (isSumCol) {
                const colL = colLetters[c];
                ws[ref] = {
                    t: 'n',
                    f: `SUM(${colL}${firstDataRow}:${colL}${lastDataRow})`,
                    v: ws[ref].v ?? 0,
                };
            }

            const fill = isSumCol ? FILL_GREEN : FILL_YELLOW;
            const numFmt = c === 5 ? '0.0' : isSumCol ? '#,##0' : 'General';
            ws[ref].z = numFmt;
            ws[ref].s = {
                font: {
                    name: c === 5 ? 'Bookman Old Style' : 'Arial',
                    sz: c === 5 ? 13 : 14,
                    bold: true,
                    color: { rgb: '000000' },
                },
                fill,
                alignment: centerAlign,
                numFmt,
                border: makeBorder(
                    'thin',
                    'thin',
                    c === 0 ? 'medium' : 'thin',
                    c === COL_COUNT - 1 ? 'medium' : 'thin'
                ),
            };
        }

        // Style Summary Block (4 rows) & inject formulas
        const summaryFormulaMap: Record<number, { k?: string; t?: string }> = {
            1: { k: `N${totalRowNum}`, t: `O${totalRowNum}` },
            2: { k: `K${summaryStartNum}*13/100`, t: `T${summaryStartNum}*3.25/100` },
            3: { k: `K${summaryStartNum + 2}+K${summaryStartNum + 1}`, t: `T${summaryStartNum + 2}+T${summaryStartNum + 1}` },
        };

        for (let offset = 0; offset < 4; offset++) {
            const rIdx = summaryStartIdx + offset;
            const rowNum = rIdx + 1;
            const formulas = summaryFormulaMap[offset];
            if (formulas?.k) {
                ws[`K${rowNum}`] = { t: 'n', f: formulas.k, v: ws[`K${rowNum}`]?.v ?? 0 };
            }
            // Move ESI summary value into S{rowNum} (start of merged S:T cell)
            const esiValCell = ws[`T${rowNum}`];
            if (esiValCell) {
                ws[`S${rowNum}`] = { ...esiValCell };
                ws[`T${rowNum}`] = { t: 's', v: '' };
            }
            if (formulas?.t) {
                ws[`S${rowNum}`] = { t: 'n', f: formulas.t, v: ws[`S${rowNum}`]?.v ?? 0 };
            }

            const rowFill = offset === 0 ? FILL_GRAY : offset === 3 ? FILL_YELLOW : undefined;
            const bottomStyle: 'thin' | 'medium' = offset === 3 ? 'medium' : 'thin';

            // Left block: B..K (cols 1..10)
            for (let c = 1; c <= 10; c++) {
                const ref = XLSX.utils.encode_cell({ r: rIdx, c });
                if (!ws[ref]) ws[ref] = { t: 's', v: '' };
                const isVal = c === 10;
                const numFmt = isVal ? '#,##0' : 'General';
                ws[ref].z = numFmt;
                ws[ref].s = {
                    font: { name: 'Arial', sz: 13, bold: true, color: { rgb: '000000' } },
                    fill: rowFill,
                    alignment: centerAlign,
                    numFmt,
                    border: makeBorder('thin', bottomStyle, 'thin', 'thin'),
                };
            }

            // Right block: M..T (cols 12..19)
            for (let c = 12; c <= 19; c++) {
                const ref = XLSX.utils.encode_cell({ r: rIdx, c });
                if (!ws[ref]) ws[ref] = { t: 's', v: '' };
                const isVal = c === 18 || c === 19;
                const numFmt = isVal ? '#,##0' : 'General';
                ws[ref].z = numFmt;
                ws[ref].s = {
                    font: { name: 'Arial', sz: 13, bold: true, color: { rgb: '000000' } },
                    fill: rowFill,
                    alignment: centerAlign,
                    numFmt,
                    border: makeBorder('thin', bottomStyle, 'thin', 'thin'),
                };
            }
        }

        // Also update ESI summary formula references from T to S
        ws[`S${summaryStartNum + 2}`] = {
            t: 'n',
            f: `S${summaryStartNum}*3.25/100`,
            v: esiEmprShare,
            z: '#,##0',
            s: ws[`S${summaryStartNum + 2}`].s,
        };
        ws[`S${summaryStartNum + 3}`] = {
            t: 'n',
            f: `S${summaryStartNum + 2}+S${summaryStartNum + 1}`,
            v: esiTotalAmount,
            z: '#,##0',
            s: ws[`S${summaryStartNum + 3}`].s,
        };

        // Column widths tuned so no header word breaks mid-word
        ws['!cols'] = [
            { wch: 7 },                   // A: Sl.No
            { wch: 35 },                  // B: Name of the Employee
            { wch: 20.5, hidden: true },  // C: PF UAN NUMBER
            { wch: 34, hidden: true },    // D: PF NUMBER
            { wch: 16, hidden: true },    // E: ESI NUMBER
            { wch: 13 },                  // F: No.of Days Worked
            { wch: 15 },                  // G: Monthly Rate of Wages
            { wch: 12 },                  // H: daily rate
            { wch: 13 },                  // I: Basic Wages
            { wch: 15 },                  // J: Dearness Allowance
            { wch: 14 },                  // K: Basic + D.A
            { wch: 5.2, hidden: true },   // L: Spacer
            { wch: 14 },                  // M: TOTAL WAGES
            { wch: 14 },                  // N: Provident Fund
            { wch: 9 },                   // O: E.S.I
            { wch: 10, hidden: true },    // P: Debit note
            { wch: 13 },                  // Q: Advance Loan
            { wch: 15 },                  // R: Total Deductions
            { wch: 14 },                  // S: BALANCE ADVANCE
            { wch: 15 },                  // T: Net Wages Paid
            { wch: 15 },                  // U: Signature of the Employee
        ];

        // Row heights
        const wsrows: Array<{ hpt: number }> = [
            { hpt: 22 }, // Row 1
            { hpt: 22 }, // Row 2
            { hpt: 24 }, // Row 3
            { hpt: 34 }, // Row 4 (plenty of room for wrapped address/city-pincode)
            { hpt: 62 }, // Row 5 (header)
        ];
        for (let i = 0; i < data.employees.length; i++) {
            wsrows.push({ hpt: 21 });
        }
        wsrows.push({ hpt: 21 }); // TOTAL row
        wsrows.push({ hpt: 15 }); // Spacer row
        wsrows.push({ hpt: 21 }); // Summary 1
        wsrows.push({ hpt: 21 }); // Summary 2
        wsrows.push({ hpt: 21 }); // Summary 3
        wsrows.push({ hpt: 20 }); // Summary 4
        ws['!rows'] = wsrows;

        // Landscape A4 page setup (fit all 21 columns on 1 page wide)
        ws['!pageSetup'] = { orientation: 'landscape', paperSize: 9, fitToWidth: 1, fitToHeight: 0 };

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, sheetName);

        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

        return new NextResponse(buf, {
            status: 200,
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'Content-Disposition': `attachment; filename="wages_report_1_${month.replace(/[^a-zA-Z0-9_-]/g, '_')}.xlsx"`,
            },
        });
    } catch (error: any) {
        console.error('Error generating Wages Report 1 Export:', error);
        return NextResponse.json(
            { success: false, message: error.message || 'Error generating Wages Report 1' },
            { status: 500 }
        );
    }
}
