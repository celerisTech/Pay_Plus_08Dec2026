import { NextRequest, NextResponse } from 'next/server';
import { getConsolidatedPayrollWithBankDetails } from '@/lib/db-payroll';
import { ALL_CUSTOM_EXPORT_FIELDS, CustomExportColumn, isCustomEmptyColumnKey, resolveCustomExportValue } from '@/lib/custom-export-fields';
import { applyNetPayableRounding } from '@/lib/payroll-calculator';
import * as XLSX from 'xlsx-js-style';
import { verifyAuth, checkPermission } from '../../../utils/auth';

export const dynamic = 'force-dynamic';

function formatMonthTitle(month: string): string {
    if (month.includes(' to ')) {
        return month.toUpperCase();
    }
    if (month.includes('-')) {
        const [year, m] = month.split('-');
        const monthNames = [
            'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
            'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'
        ];
        const idx = parseInt(m, 10) - 1;
        if (idx >= 0 && idx < 12) {
            return `${monthNames[idx]} - ${year}`;
        }
    }
    return month.toUpperCase();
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
            columns,
            templateName = 'Custom Export',
            includeOT = true,
            includeAdvanceGiven = true,
            includeAdvanceDeduction = true
        } = body;

        if (!month) {
            return NextResponse.json({ success: false, message: 'Month parameter is required' }, { status: 400 });
        }
        if (!Array.isArray(columns) || columns.length === 0) {
            return NextResponse.json({ success: false, message: 'At least one export column is required' }, { status: 400 });
        }

        const data = await getConsolidatedPayrollWithBankDetails(month, employeeIds, companyId, payrollIds);
        if (!data || data.employees.length === 0) {
            return NextResponse.json({ success: false, message: `No payroll records found for ${month}` }, { status: 404 });
        }

        // Apply OT / Advance toggles consistent with Consolidated Slip UI
        data.employees.forEach((emp: any) => {
            if (!includeOT) {
                const ot = Number(emp.pr_ot_amount) || 0;
                emp.pr_ot_amount = 0;
                emp.pr_ot_hours = 0;
                emp.pr_gross_salary = Math.max(0, (Number(emp.pr_gross_salary) || 0) - ot);
            }
            if (!includeAdvanceGiven) {
                const advancePayment = Number(emp.pr_advance_payment || emp.pr_advance_payment_amount) || 0;
                emp.pr_advance_payment = 0;
                emp.pr_advance_payment_amount = 0;
                emp.pr_gross_salary = Math.max(0, (Number(emp.pr_gross_salary) || 0) - advancePayment);
            }
            if (!includeAdvanceDeduction) {
                const advanceDeduction = Number(emp.pr_advance_deduction) || 0;
                const messFees = Number(emp.pr_mess_fees) || 0;
                emp.pr_advance_deduction = 0;
                emp.pr_mess_fees = 0;
                emp.pr_total_deductions = Math.max(0, (Number(emp.pr_total_deductions) || 0) - advanceDeduction - messFees);
            }
            emp.pr_net_salary = applyNetPayableRounding(
                Math.max(0, (Number(emp.pr_gross_salary) || 0) - (Number(emp.pr_total_deductions) || 0)),
                emp.pr_net_payable_rounding ?? data.company?.pr_net_payable_rounding
            );
        });

        const selectedCols: CustomExportColumn[] = columns;
        const colCount = selectedCols.length;
        const fieldMetaMap = new Map(ALL_CUSTOM_EXPORT_FIELDS.map(f => [f.key, f]));

        const wsData: any[][] = [];
        const company = data.company || {};
        const companyName = String(company.pr_company_name || 'Salary Report').toUpperCase();
        const companyAddressParts = [
            company.pr_address_line1,
            company.pr_address_line2,
            company.pr_city,
            company.pr_state,
            company.pr_pincode
        ].filter(Boolean);
        const companyContactParts = [
            companyAddressParts.join(', '),
            company.pr_phone ? `Ph: ${company.pr_phone}` : '',
            company.pr_email ? `Email: ${company.pr_email}` : ''
        ].filter(Boolean);
        const companySubline = companyContactParts.join(' | ');
        const monthTitle = formatMonthTitle(month);
        const reportTitle = `${String(templateName || 'SALARY REPORT').toUpperCase()} FOR THE MONTH OF ${monthTitle}`;

        // Top Company Details Rows
        const padRow = (firstCell: string) => [firstCell, ...Array(Math.max(0, colCount - 1)).fill('')];
        const titleRowIndices: number[] = [];

        const companyRowIdx = wsData.length;
        wsData.push(padRow(companyName));
        titleRowIndices.push(companyRowIdx);

        let companySubRowIdx: number | null = null;
        if (companySubline) {
            companySubRowIdx = wsData.length;
            wsData.push(padRow(companySubline));
            titleRowIndices.push(companySubRowIdx);
        }

        const reportTitleRowIdx = wsData.length;
        wsData.push(padRow(reportTitle));
        titleRowIndices.push(reportTitleRowIdx);

        // Blank spacer row
        wsData.push(Array(colCount).fill(''));

        // Table Header Row
        const headerRowIdx = wsData.length;
        wsData.push(selectedCols.map(c => (isCustomEmptyColumnKey(c.key) ? (c.label ?? '') : (c.label || c.key))));

        // Data Rows & PF/ESI Accumulators
        const numericTotals = new Array(colCount).fill(0);
        let totalPfEmployee = 0;
        let totalPfEmployer = 0;
        let totalEsiEmployee = 0;
        let totalEsiEmployer = 0;
        let pfTotalWages = 0;
        let esiTotalWages = 0;

        for (const emp of data.employees) {
            const row = selectedCols.map((col, idx) => {
                const val = resolveCustomExportValue(emp, col.key);
                const meta = fieldMetaMap.get(col.key);
                if (meta?.isNumeric && typeof val === 'number') {
                    numericTotals[idx] += val;
                }
                return val;
            });
            wsData.push(row);

            const basic = Number(emp.pr_basic_salary) || 0;
            const da = Number(emp.pr_da) || 0;
            const gross = Number(emp.pr_gross_salary) || 0;
            const pfEe = Number(emp.pr_pf_employee) || 0;
            const pfEr = Number(emp.pr_pf_employer) || 0;
            const esiEe = Number(emp.pr_esi_employee) || 0;
            const esiEr = Number(emp.pr_esi_employer) || 0;

            totalPfEmployee += pfEe;
            totalPfEmployer += pfEr;
            totalEsiEmployee += esiEe;
            totalEsiEmployer += esiEr;

            if (pfEe > 0 || pfEr > 0) {
                pfTotalWages += Math.min(basic + da, 15000);
            }
            if (esiEe > 0 || esiEr > 0) {
                esiTotalWages += gross;
            }
        }

        // Table Total Row
        const totalRowIdx = wsData.length;
        const totalRow = selectedCols.map((col, idx) => {
            const meta = fieldMetaMap.get(col.key);
            if (meta?.isNumeric) {
                return Math.round((numericTotals[idx] + Number.EPSILON) * 100) / 100;
            }
            if (idx === 0) {
                return `TOTAL (${data.employees.length})`;
            }
            return '';
        });
        wsData.push(totalRow);

        // Spacer rows before PF & ESI Footer Summary
        wsData.push([]);
        wsData.push([]);

        // PF & ESI Footer Summary (matching Wages Register reference)
        const pfShareEmployee = Math.round(totalPfEmployee);
        const pfShareEmployer = totalPfEmployer > 0
            ? Math.round(totalPfEmployer)
            : (pfTotalWages > 0 ? Math.round(pfTotalWages * 0.13) : 0);
        const totalPfAmount = pfShareEmployee + pfShareEmployer;

        const esiShareEmployee = Math.round(totalEsiEmployee);
        const esiShareEmployer = Math.round(totalEsiEmployer);
        const totalEsiAmount = esiShareEmployee + esiShareEmployer;

        const summaryStartRow = wsData.length;
        const merges: XLSX.Range[] = [];

        if (colCount > 1) {
            const headerMergeEnd = Math.min(colCount - 1, 9);
            for (const rIdx of titleRowIndices) {
                merges.push({ s: { r: rIdx, c: 0 }, e: { r: rIdx, c: headerMergeEnd } });
            }
        }

        const summaryCells: Array<{ r: number; c: number; isTotal: boolean; isNumeric: boolean }> = [];

        if (colCount >= 6) {
            // Compact 6-column side-by-side summary (A-B: PF Label, C: PF Value, D-E: ESI Label, F: ESI Value)
            const pfRows: Array<[string, number]> = [
                ['PF TOTAL WAGES', Math.round(pfTotalWages)],
                ['PF EMPLOYEES SHARE 12%', pfShareEmployee],
                ['PF EMPLOYERS SHARE 13%', pfShareEmployer],
                ['TOTAL PF AMOUNT', totalPfAmount]
            ];
            const esiRows: Array<[string, number]> = [
                ['ESI TOTAL WAGES', Math.round(esiTotalWages)],
                ['ESI EMPLOYEES SHARE 0.75%', esiShareEmployee],
                ['ESI EMPLOYERS SHARE 3.25%', esiShareEmployer],
                ['TOTAL ESI AMOUNT', totalEsiAmount]
            ];

            for (let i = 0; i < 4; i++) {
                const rIdx = summaryStartRow + i;
                const rowArr = Array(colCount).fill('');
                rowArr[0] = pfRows[i][0];
                rowArr[2] = pfRows[i][1];
                rowArr[3] = esiRows[i][0];
                rowArr[5] = esiRows[i][1];
                wsData.push(rowArr);

                merges.push({ s: { r: rIdx, c: 0 }, e: { r: rIdx, c: 1 } });
                merges.push({ s: { r: rIdx, c: 3 }, e: { r: rIdx, c: 4 } });

                const isTotal = i === 3;
                for (let c = 0; c <= 5; c++) {
                    summaryCells.push({
                        r: rIdx,
                        c,
                        isTotal,
                        isNumeric: c === 2 || c === 5
                    });
                }
            }
        } else if (colCount >= 4) {
            const pfRows: Array<[string, number]> = [
                ['PF TOTAL WAGES', Math.round(pfTotalWages)],
                ['PF EMPLOYEES SHARE 12%', pfShareEmployee],
                ['PF EMPLOYERS SHARE 13%', pfShareEmployer],
                ['TOTAL PF AMOUNT', totalPfAmount]
            ];
            const esiRows: Array<[string, number]> = [
                ['ESI TOTAL WAGES', Math.round(esiTotalWages)],
                ['ESI EMPLOYEES SHARE 0.75%', esiShareEmployee],
                ['ESI EMPLOYERS SHARE 3.25%', esiShareEmployer],
                ['TOTAL ESI AMOUNT', totalEsiAmount]
            ];

            for (let i = 0; i < 4; i++) {
                const rIdx = summaryStartRow + i;
                const rowArr = Array(colCount).fill('');
                rowArr[0] = pfRows[i][0];
                rowArr[1] = pfRows[i][1];
                rowArr[2] = esiRows[i][0];
                rowArr[3] = esiRows[i][1];
                wsData.push(rowArr);

                const isTotal = i === 3;
                for (let c = 0; c <= 3; c++) {
                    summaryCells.push({
                        r: rIdx,
                        c,
                        isTotal,
                        isNumeric: c === 1 || c === 3
                    });
                }
            }
        } else {
            const stackedRows: Array<[string, number, boolean]> = [
                ['PF TOTAL WAGES', Math.round(pfTotalWages), false],
                ['PF EMPLOYEES SHARE 12%', pfShareEmployee, false],
                ['PF EMPLOYERS SHARE 13%', pfShareEmployer, false],
                ['TOTAL PF AMOUNT', totalPfAmount, true],
                ['ESI TOTAL WAGES', Math.round(esiTotalWages), false],
                ['ESI EMPLOYEES SHARE 0.75%', esiShareEmployee, false],
                ['ESI EMPLOYERS SHARE 3.25%', esiShareEmployer, false],
                ['TOTAL ESI AMOUNT', totalEsiAmount, true]
            ];

            for (let i = 0; i < stackedRows.length; i++) {
                const rIdx = summaryStartRow + i;
                const rowArr = Array(Math.max(2, colCount)).fill('');
                rowArr[0] = stackedRows[i][0];
                rowArr[1] = stackedRows[i][1];
                wsData.push(rowArr);

                summaryCells.push({ r: rIdx, c: 0, isTotal: stackedRows[i][2], isNumeric: false });
                summaryCells.push({ r: rIdx, c: 1, isTotal: stackedRows[i][2], isNumeric: true });
            }
        }

        const ws = XLSX.utils.aoa_to_sheet(wsData);
        if (merges.length > 0) {
            ws['!merges'] = merges;
        }

        const thinBorder = {
            top: { style: 'thin', color: { rgb: '94A3B8' } },
            bottom: { style: 'thin', color: { rgb: '94A3B8' } },
            left: { style: 'thin', color: { rgb: '94A3B8' } },
            right: { style: 'thin', color: { rgb: '94A3B8' } }
        };
        const summaryBorder = {
            top: { style: 'thin', color: { rgb: '000000' } },
            bottom: { style: 'thin', color: { rgb: '000000' } },
            left: { style: 'thin', color: { rgb: '000000' } },
            right: { style: 'thin', color: { rgb: '000000' } }
        };

        // Style Top Company Rows
        for (let c = 0; c < colCount; c++) {
            const compAddr = XLSX.utils.encode_cell({ r: companyRowIdx, c });
            if (ws[compAddr]) {
                ws[compAddr].s = {
                    font: { bold: true, sz: 14, color: { rgb: '0F172A' } },
                    alignment: { horizontal: 'center', vertical: 'center' }
                };
            }
            if (companySubRowIdx !== null) {
                const subAddr = XLSX.utils.encode_cell({ r: companySubRowIdx, c });
                if (ws[subAddr]) {
                    ws[subAddr].s = {
                        font: { sz: 9, color: { rgb: '475569' } },
                        alignment: { horizontal: 'center', vertical: 'center' }
                    };
                }
            }
            const titleAddr = XLSX.utils.encode_cell({ r: reportTitleRowIdx, c });
            if (ws[titleAddr]) {
                ws[titleAddr].s = {
                    font: { bold: true, sz: 11, color: { rgb: '1E293B' } },
                    alignment: { horizontal: 'center', vertical: 'center' }
                };
            }
        }

        // Style Data Table (Header, Body, Total)
        for (let r = headerRowIdx; r <= totalRowIdx; r++) {
            for (let c = 0; c < colCount; c++) {
                const addr = XLSX.utils.encode_cell({ r, c });
                if (!ws[addr]) continue;
                const colMeta = fieldMetaMap.get(selectedCols[c]?.key);

                if (r === headerRowIdx) {
                    ws[addr].s = {
                        font: { bold: true, sz: 10, color: { rgb: 'FFFFFF' } },
                        fill: { fgColor: { rgb: '2563EB' } },
                        alignment: { horizontal: colMeta?.isNumeric ? 'right' : 'left', vertical: 'center' },
                        border: thinBorder
                    };
                } else if (r === totalRowIdx) {
                    ws[addr].s = {
                        font: { bold: true, sz: 10, color: { rgb: '0F172A' } },
                        fill: { fgColor: { rgb: 'F1F5F9' } },
                        alignment: { horizontal: colMeta?.isNumeric ? 'right' : 'left', vertical: 'center' },
                        border: thinBorder
                    };
                } else {
                    ws[addr].s = {
                        font: { sz: 10, color: { rgb: '1E293B' } },
                        alignment: { horizontal: colMeta?.isNumeric ? 'right' : 'left', vertical: 'center' },
                        border: thinBorder
                    };
                }
            }
        }

        // Style PF & ESI Footer Summary Block
        for (const sc of summaryCells) {
            const addr = XLSX.utils.encode_cell({ r: sc.r, c: sc.c });
            if (!ws[addr]) {
                ws[addr] = { t: 's', v: '' };
            }
            ws[addr].s = {
                font: { bold: true, sz: 10, color: { rgb: '000000' } },
                fill: { fgColor: { rgb: sc.isTotal ? 'FFFF00' : 'F1F5F9' } },
                alignment: { horizontal: sc.isNumeric ? 'right' : 'left', vertical: 'center' },
                border: summaryBorder
            };
        }

        // Auto-size columns
        ws['!cols'] = selectedCols.map((col, idx) => {
            let maxLen = (isCustomEmptyColumnKey(col.key) ? (col.label ?? '') : (col.label || col.key)).length;
            for (let r = headerRowIdx + 1; r <= totalRowIdx; r++) {
                const cellVal = wsData[r]?.[idx];
                const len = cellVal !== undefined && cellVal !== null ? String(cellVal).length : 0;
                if (len > maxLen) maxLen = len;
            }
            return { wch: Math.min(Math.max(maxLen + 4, 14), 40) };
        });

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Salary Export');
        const excelBuffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

        const safeName = String(templateName || 'custom_export')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_|_$/g, '') || 'custom_export';

        return new NextResponse(excelBuffer, {
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'Content-Disposition': `attachment; filename="${safeName}_${month}.xlsx"`,
                'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate'
            }
        });
    } catch (error: any) {
        console.error('Error generating custom Excel export:', error);
        return NextResponse.json({ success: false, message: error.message || 'Error generating custom Excel export' }, { status: 500 });
    }
}
