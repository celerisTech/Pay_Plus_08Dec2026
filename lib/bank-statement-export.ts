import * as XLSX from 'xlsx-js-style';
import { format } from 'date-fns';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { applyNetPayableRounding } from '@/lib/payroll-calculator';

const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEPT', 'OCT', 'NOV', 'DEC'];

const THIN_BORDER = { style: 'thin', color: { rgb: '000000' } };

export interface BankExportOptions {
    includeOT?: boolean;
    includeAdvanceGiven?: boolean;
    includeAdvanceDeduction?: boolean;
    bankCharge?: number;
}

export interface BankEmployeeRecord {
    pr_first_name?: string | null;
    pr_middle_name?: string | null;
    pr_last_name?: string | null;
    emp_company_name?: string | null;
    pr_gross_salary?: number | string | null;
    pr_total_deductions?: number | string | null;
    pr_ot_amount?: number | string | null;
    pr_advance_payment?: number | string | null;
    pr_advance_payment_amount?: number | string | null;
    pr_advance_deduction?: number | string | null;
    pr_net_payable_rounding?: string | number | boolean | null;
    employee_account_number?: string | null;
    employee_ifsc_code?: string | null;
    employee_bank_name?: string | null;
    employee_bank_code?: string | null;
}

export interface ConsolidatedBankData {
    company?: {
        pr_company_name?: string | null;
        pr_account_number?: string | null;
        pr_branch_code?: string | null;
        pr_net_payable_rounding?: string | number | boolean | null;
    } | null;
    employees: BankEmployeeRecord[];
    month?: string;
}

export interface PreparedBankEmployee {
    name: string;
    accountNumber: string;
    ifscCode: string;
    bankName: string;
    netSalary: number;
}

type CellStyle = Record<string, unknown>;
type StyledCell = XLSX.CellObject & { s?: CellStyle };

export function isIndianBankEmployee(emp: BankEmployeeRecord): boolean {
    const ifsc = String(emp.employee_ifsc_code || '').trim().toUpperCase();
    const bankName = String(emp.employee_bank_name || '').trim().toUpperCase();
    return ifsc.startsWith('IDIB') || bankName.includes('INDIAN BANK');
}

export function formatStatementPeriod(month: string): string {
    if (month.includes(' to ')) {
        return month.toUpperCase();
    }
    if (month.includes('-')) {
        const parts = month.split('-');
        const year = parts[0];
        const monthIdx = parseInt(parts[1], 10) - 1;
        const monthLabel = MONTH_NAMES[monthIdx] || parts[1];
        return `${monthLabel} - ${year}`;
    }
    return month.toUpperCase();
}

export function getDynamicCompanyName(data: ConsolidatedBankData): string {
    const raw =
        data?.company?.pr_company_name ||
        data?.employees?.[0]?.emp_company_name ||
        '';
    return String(raw).trim().toUpperCase();
}

export function prepareBankEmployees(
    data: ConsolidatedBankData,
    options: BankExportOptions,
    filterFn: (emp: BankEmployeeRecord) => boolean
): PreparedBankEmployee[] {
    const {
        includeOT = true,
        includeAdvanceGiven = true,
        includeAdvanceDeduction = true,
    } = options;

    const results: PreparedBankEmployee[] = [];

    for (const emp of data.employees || []) {
        let gross = Number(emp.pr_gross_salary) || 0;
        let deductions = Number(emp.pr_total_deductions) || 0;

        if (!includeOT) {
            gross = Math.max(0, gross - (Number(emp.pr_ot_amount) || 0));
        }
        if (!includeAdvanceGiven) {
            const advGiven = Number(emp.pr_advance_payment || emp.pr_advance_payment_amount || 0);
            gross = Math.max(0, gross - advGiven);
        }
        if (!includeAdvanceDeduction) {
            const advDed = Number(emp.pr_advance_deduction || 0);
            deductions = Math.max(0, deductions - advDed);
        }

        const roundingPref = emp.pr_net_payable_rounding ?? data.company?.pr_net_payable_rounding;
        const netSalary = applyNetPayableRounding(
            Math.max(0, gross - deductions),
            roundingPref
        );

        if (netSalary <= 0) continue;
        if (!filterFn(emp)) continue;

        const fullName = [emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name]
            .filter(Boolean)
            .join(' ')
            .trim()
            .toUpperCase();

        results.push({
            name: fullName,
            accountNumber: String(emp.employee_account_number || '').trim(),
            ifscCode: String(emp.employee_ifsc_code || '').trim().toUpperCase(),
            bankName: String(emp.employee_bank_name || '').trim().toUpperCase(),
            netSalary,
        });
    }

    return results;
}

function setCell(
    ws: XLSX.WorkSheet,
    r: number,
    c: number,
    cellObj: StyledCell
) {
    const addr = XLSX.utils.encode_cell({ r, c });
    ws[addr] = cellObj;
}

function fullBorder() {
    return { top: THIN_BORDER, bottom: THIN_BORDER, left: THIN_BORDER, right: THIN_BORDER };
}

export function buildIndianBankWorkbook(data: ConsolidatedBankData, month: string, options: BankExportOptions): Buffer {
    const employees = prepareBankEmployees(data, options, isIndianBankEmployee);
    const companyName = getDynamicCompanyName(data);
    const periodLabel = formatStatementPeriod(month);
    const dateStr = format(new Date(), 'dd.MM.yyyy');

    const ws: XLSX.WorkSheet = {};
    const merges: XLSX.Range[] = [
        { s: { r: 1, c: 0 }, e: { r: 1, c: 4 } }, // A2:E2
        { s: { r: 3, c: 0 }, e: { r: 3, c: 4 } }, // A4:E4
        { s: { r: 4, c: 0 }, e: { r: 4, c: 4 } }, // A5:E5
    ];

    // Row 2: Company Name
    for (let c = 0; c <= 4; c++) {
        setCell(ws, 1, c, {
            v: c === 0 ? companyName : '',
            t: 's',
            s: {
                font: { name: 'Bookman Old Style', sz: 20, bold: true },
                alignment: { horizontal: 'center', vertical: 'center' },
                border: {
                    top: THIN_BORDER,
                    left: c === 0 ? THIN_BORDER : undefined,
                    right: c === 4 ? THIN_BORDER : undefined,
                },
            },
        });
    }

    // Row 3: Spacer with outer borders
    setCell(ws, 2, 0, { v: '', t: 's', s: { border: { left: THIN_BORDER } } });
    setCell(ws, 2, 4, { v: '', t: 's', s: { border: { right: THIN_BORDER } } });

    // Row 4: Statement Title
    for (let c = 0; c <= 4; c++) {
        setCell(ws, 3, c, {
            v: c === 0 ? `SALARY STATEMENT FOR MONTH OF ${periodLabel}` : '',
            t: 's',
            s: {
                font: { name: 'Bookman Old Style', sz: 18, bold: true },
                alignment: { horizontal: 'center', vertical: 'center' },
                border: {
                    left: c === 0 ? THIN_BORDER : undefined,
                    right: c === 4 ? THIN_BORDER : undefined,
                },
            },
        });
    }

    // Row 5: Date
    for (let c = 0; c <= 4; c++) {
        setCell(ws, 4, c, {
            v: c === 0 ? dateStr : '',
            t: 's',
            s: {
                font: { name: 'Calibri', sz: 14, bold: true },
                alignment: { horizontal: 'left', vertical: 'center' },
                border: {
                    bottom: THIN_BORDER,
                    left: c === 0 ? THIN_BORDER : undefined,
                    right: c === 4 ? THIN_BORDER : undefined,
                },
            },
        });
    }

    // Row 6: Table Headers
    const headers = ['S.NO', 'NAME', 'ACCOUNT NUMBER', 'IFSC CODE ', 'SALARY AMOUNT'];
    headers.forEach((h, c) => {
        setCell(ws, 5, c, {
            v: h,
            t: 's',
            s: {
                font: { name: 'Bookman Old Style', sz: 11, bold: true },
                alignment: {
                    horizontal: c <= 1 ? 'left' : 'center',
                    vertical: 'center',
                    wrapText: c === 2 || c === 4,
                },
                border: fullBorder(),
            },
        });
    });

    // Data rows starting at Row 7 (index 6)
    let totalSalary = 0;
    const hasPaise = employees.some((emp) => emp.netSalary % 1 !== 0);
    const amountFmt = hasPaise ? '0.00' : '0';
    const startRowExcel = 7;
    employees.forEach((emp, idx) => {
        const r = 6 + idx;
        totalSalary += emp.netSalary;
        const baseStyle = {
            font: { name: 'Bookman Old Style', sz: 11, bold: true },
            border: fullBorder(),
        };

        setCell(ws, r, 0, { v: idx + 1, t: 'n', s: { ...baseStyle, alignment: { horizontal: 'center', vertical: 'center' } } });
        setCell(ws, r, 1, { v: emp.name, t: 's', s: { ...baseStyle, alignment: { horizontal: 'left', vertical: 'center' } } });
        setCell(ws, r, 2, { v: emp.accountNumber, t: 's', s: { ...baseStyle, alignment: { horizontal: 'center', vertical: 'center' } } });
        setCell(ws, r, 3, { v: emp.ifscCode, t: 's', s: { ...baseStyle, alignment: { horizontal: 'center', vertical: 'center' } } });
        setCell(ws, r, 4, {
            v: emp.netSalary,
            t: 'n',
            z: amountFmt,
            s: { ...baseStyle, alignment: { horizontal: 'center', vertical: 'center' } },
        });
    });

    const totalRowIdx = 6 + employees.length;
    const lastDataRowExcel = startRowExcel + Math.max(0, employees.length - 1);
    merges.push({ s: { r: totalRowIdx, c: 2 }, e: { r: totalRowIdx, c: 3 } });

    setCell(ws, totalRowIdx, 0, { v: '', t: 's', s: { border: fullBorder() } });
    setCell(ws, totalRowIdx, 1, { v: '', t: 's', s: { border: fullBorder() } });
    setCell(ws, totalRowIdx, 2, {
        v: 'TOTAL',
        t: 's',
        s: {
            font: { name: 'Bookman Old Style', sz: 12, bold: true },
            alignment: { horizontal: 'right', vertical: 'center' },
            border: fullBorder(),
        },
    });
    setCell(ws, totalRowIdx, 3, { v: '', t: 's', s: { border: fullBorder() } });
    setCell(ws, totalRowIdx, 4, {
        v: totalSalary,
        f: employees.length > 0 ? `SUM(E${startRowExcel}:E${lastDataRowExcel})` : '0',
        t: 'n',
        z: amountFmt,
        s: {
            font: { name: 'Bookman Old Style', sz: 12, bold: true },
            alignment: { horizontal: 'center', vertical: 'center' },
            border: fullBorder(),
        },
    });

    // Signature Row (3 rows below Total, in Column D)
    const sigRowIdx = totalRowIdx + 3;
    setCell(ws, sigRowIdx, 3, {
        v: companyName ? `For ${companyName}` : '',
        t: 's',
        s: { font: { name: 'Bookman Old Style', sz: 11, bold: true } },
    });

    ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: sigRowIdx, c: 4 } });
    ws['!merges'] = merges;
    ws['!cols'] = [
        { wch: 8 },
        { wch: 38 },
        { wch: 21 },
        { wch: 18 },
        { wch: 19 },
    ];
    const rowsMeta: XLSX.RowInfo[] = [
        {},
        { hpt: 25.2 },
        { hpt: 25.2 },
        { hpt: 22.8 },
        { hpt: 38.25 },
        { hpt: 27.6 },
        ...employees.map(() => ({ hpt: 47.25 })),
        { hpt: 18 },
    ];
    ws['!rows'] = rowsMeta;

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'INDIAN BANK');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

export function buildOtherBankWorkbook(data: ConsolidatedBankData, month: string, options: BankExportOptions): Buffer {
    const employees = prepareBankEmployees(data, options, (emp) => !isIndianBankEmployee(emp));
    const companyName = getDynamicCompanyName(data);
    const periodLabel = formatStatementPeriod(month);
    const dateStr = format(new Date(), 'dd.MM.yyyy');
    const bankCharge = Number.isFinite(Number(options.bankCharge)) ? Number(options.bankCharge) : 5;

    const ws: XLSX.WorkSheet = {};
    const merges: XLSX.Range[] = [
        { s: { r: 1, c: 0 }, e: { r: 1, c: 6 } }, // A2:G2
        { s: { r: 2, c: 0 }, e: { r: 2, c: 4 } }, // A3:E3
    ];

    // Row 2: Company Name (OTHER BANK DETAILS)
    for (let c = 0; c <= 6; c++) {
        setCell(ws, 1, c, {
            v: c === 0 ? `${companyName} (OTHER BANK DETAILS)`.trim() : '',
            t: 's',
            s: {
                font: { name: 'Bookman Old Style', sz: 15, bold: true },
                alignment: { horizontal: 'left', vertical: 'center' },
                border: {
                    top: THIN_BORDER,
                    bottom: THIN_BORDER,
                    left: c === 0 ? THIN_BORDER : undefined,
                    right: c === 6 ? THIN_BORDER : undefined,
                },
            },
        });
    }

    // Row 3: Statement Title + Date
    for (let c = 0; c <= 4; c++) {
        setCell(ws, 2, c, {
            v: c === 0 ? `SALARY STATEMENT FOR MONTH OF ${periodLabel}` : '',
            t: 's',
            s: {
                font: { name: 'Bookman Old Style', sz: 15, bold: true },
                alignment: { horizontal: 'left', vertical: 'center' },
                border: {
                    top: THIN_BORDER,
                    bottom: THIN_BORDER,
                    left: c === 0 ? THIN_BORDER : undefined,
                    right: c === 4 ? THIN_BORDER : undefined,
                },
            },
        });
    }
    setCell(ws, 2, 5, {
        v: 'DATE:',
        t: 's',
        s: {
            font: { name: 'Bookman Old Style', sz: 11, bold: true },
            alignment: { horizontal: 'center', vertical: 'center' },
            border: fullBorder(),
        },
    });
    setCell(ws, 2, 6, {
        v: dateStr,
        t: 's',
        s: {
            font: { name: 'Bookman Old Style', sz: 11, bold: true },
            alignment: { horizontal: 'center', vertical: 'center' },
            border: fullBorder(),
        },
    });

    // Row 4: Table Headers
    const headers = ['SL NO', 'A/C NAME', 'A/C NUMBER', 'IFSC CODE', 'BANK', 'AMOUNT', 'BANK CHARGES'];
    headers.forEach((h, c) => {
        setCell(ws, 3, c, {
            v: h,
            t: 's',
            s: {
                font: { name: 'Bookman Old Style', sz: 11, bold: true },
                alignment: {
                    horizontal: 'center',
                    vertical: 'center',
                    wrapText: c === 6,
                },
                border: fullBorder(),
            },
        });
    });

    // Data rows starting at Row 5 (index 4)
    let totalSalary = 0;
    let totalCharges = 0;
    const hasPaise = employees.some((emp) => emp.netSalary % 1 !== 0);
    const amountFmt = hasPaise ? '0.00' : '0';
    const startRowExcel = 5;

    employees.forEach((emp, idx) => {
        const r = 4 + idx;
        totalSalary += emp.netSalary;
        totalCharges += bankCharge;
        const baseStyle = {
            font: { name: 'Bookman Old Style', sz: 11, bold: true },
            border: fullBorder(),
        };

        setCell(ws, r, 0, { v: idx + 1, t: 'n', s: { ...baseStyle, alignment: { horizontal: 'center', vertical: 'center' } } });
        setCell(ws, r, 1, { v: emp.name, t: 's', s: { ...baseStyle, alignment: { horizontal: 'left', vertical: 'center' } } });
        setCell(ws, r, 2, { v: emp.accountNumber, t: 's', s: { ...baseStyle, alignment: { horizontal: 'left', vertical: 'center' } } });
        setCell(ws, r, 3, { v: emp.ifscCode, t: 's', s: { ...baseStyle, alignment: { horizontal: 'left', vertical: 'center' } } });
        setCell(ws, r, 4, { v: emp.bankName, t: 's', s: { ...baseStyle, alignment: { horizontal: 'left', vertical: 'center' } } });
        setCell(ws, r, 5, { v: emp.netSalary, t: 'n', z: amountFmt, s: { ...baseStyle, alignment: { horizontal: 'center', vertical: 'center' } } });
        setCell(ws, r, 6, { v: bankCharge, t: 'n', z: '0', s: { ...baseStyle, alignment: { horizontal: 'center', vertical: 'center' } } });
    });

    const totalRowIdx = 4 + employees.length;
    const totalRowExcel = totalRowIdx + 1;
    const lastDataRowExcel = startRowExcel + Math.max(0, employees.length - 1);

    for (let c = 0; c <= 3; c++) {
        setCell(ws, totalRowIdx, c, { v: '', t: 's', s: { border: fullBorder() } });
    }
    setCell(ws, totalRowIdx, 4, {
        v: 'TOTAL',
        t: 's',
        s: {
            font: { name: 'Bookman Old Style', sz: 11, bold: true },
            alignment: { horizontal: 'left', vertical: 'center' },
            border: fullBorder(),
        },
    });
    setCell(ws, totalRowIdx, 5, {
        v: totalSalary,
        f: employees.length > 0 ? `SUM(F${startRowExcel}:F${lastDataRowExcel})` : '0',
        t: 'n',
        z: amountFmt,
        s: {
            font: { name: 'Bookman Old Style', sz: 11, bold: true },
            alignment: { horizontal: 'center', vertical: 'center' },
            border: fullBorder(),
        },
    });
    setCell(ws, totalRowIdx, 6, {
        v: totalCharges,
        f: employees.length > 0 ? `SUM(G${startRowExcel}:G${lastDataRowExcel})` : '0',
        t: 'n',
        z: '0',
        s: {
            font: { name: 'Bookman Old Style', sz: 11, bold: true },
            alignment: { horizontal: 'center', vertical: 'center' },
            border: fullBorder(),
        },
    });

    // Spacer Row
    const spacerIdx = totalRowIdx + 1;
    setCell(ws, spacerIdx, 0, { v: '', t: 's', s: { border: { left: THIN_BORDER } } });
    setCell(ws, spacerIdx, 6, { v: '', t: 's', s: { border: { right: THIN_BORDER } } });

    // Grand Total Row: SALARY WITH CHARGES TOTAL
    const grandRowIdx = totalRowIdx + 2;
    for (let c = 0; c <= 3; c++) {
        setCell(ws, grandRowIdx, c, {
            v: '',
            t: 's',
            s: { border: { bottom: THIN_BORDER, left: c === 0 ? THIN_BORDER : undefined } },
        });
    }
    setCell(ws, grandRowIdx, 4, {
        v: 'SALARY WITH CHARGES TOTAL',
        t: 's',
        s: {
            font: { name: 'Bookman Old Style', sz: 11, bold: true },
            alignment: { horizontal: 'left', vertical: 'center' },
            border: fullBorder(),
        },
    });
    setCell(ws, grandRowIdx, 5, {
        v: totalSalary + totalCharges,
        f: `F${totalRowExcel}+G${totalRowExcel}`,
        t: 'n',
        z: amountFmt,
        s: {
            font: { name: 'Bookman Old Style', sz: 11, bold: true },
            alignment: { horizontal: 'center', vertical: 'center' },
            border: fullBorder(),
        },
    });
    setCell(ws, grandRowIdx, 6, {
        v: '',
        t: 's',
        s: { border: { bottom: THIN_BORDER, right: THIN_BORDER } },
    });

    ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: grandRowIdx, c: 6 } });
    ws['!merges'] = merges;
    ws['!cols'] = [
        { wch: 7 },
        { wch: 29 },
        { wch: 29 },
        { wch: 19 },
        { wch: 41 },
        { wch: 17 },
        { wch: 15 },
    ];
    ws['!rows'] = [
        {},
        { hpt: 31.5 },
        { hpt: 21.75 },
        { hpt: 28.2 },
        ...employees.map(() => ({ hpt: 30 })),
        { hpt: 20 },
        { hpt: 12 },
        { hpt: 18 },
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'OTHER BANK');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function formatBankAmount(amount: number, hasPaise: boolean): string {
    return hasPaise ? amount.toFixed(2) : String(Math.round(amount));
}

export function buildIndianBankPDF(data: ConsolidatedBankData, month: string, options: BankExportOptions): Buffer {
    const employees = prepareBankEmployees(data, options, isIndianBankEmployee);
    const companyName = getDynamicCompanyName(data);
    const periodLabel = formatStatementPeriod(month);
    const dateStr = format(new Date(), 'dd.MM.yyyy');
    const hasPaise = employees.some((emp) => emp.netSalary % 1 !== 0);

    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text(companyName || 'SALARY STATEMENT', pageWidth / 2, 16, { align: 'center' });

    doc.setFontSize(11);
    doc.text(`SALARY STATEMENT FOR MONTH OF ${periodLabel}`, pageWidth / 2, 23, { align: 'center' });

    doc.setFontSize(10);
    doc.text(`Date: ${dateStr}`, 14, 30, { align: 'left' });

    let totalSalary = 0;
    const bodyRows = employees.map((emp, idx) => {
        totalSalary += emp.netSalary;
        return [
            String(idx + 1),
            emp.name,
            emp.accountNumber,
            emp.ifscCode,
            formatBankAmount(emp.netSalary, hasPaise),
        ];
    });

    autoTable(doc, {
        startY: 34,
        head: [['S.NO', 'NAME', 'ACCOUNT NUMBER', 'IFSC CODE', 'SALARY AMOUNT']],
        body: bodyRows,
        foot: [['', '', '', 'TOTAL', formatBankAmount(totalSalary, hasPaise)]],
        theme: 'grid',
        styles: {
            font: 'helvetica',
            fontSize: 9,
            textColor: [15, 23, 42],
            lineColor: [0, 0, 0],
            lineWidth: 0.2,
            cellPadding: 2.5,
        },
        headStyles: {
            fillColor: [241, 245, 249],
            textColor: [15, 23, 42],
            fontStyle: 'bold',
            halign: 'center',
        },
        footStyles: {
            fillColor: [248, 250, 252],
            textColor: [15, 23, 42],
            fontStyle: 'bold',
        },
        columnStyles: {
            0: { halign: 'center', cellWidth: 14 },
            1: { halign: 'left' },
            2: { halign: 'center', cellWidth: 38 },
            3: { halign: 'center', cellWidth: 30 },
            4: { halign: 'right', cellWidth: 32 },
        },
    });

    const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 50;
    if (companyName) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.text(`For ${companyName}`, pageWidth - 14, Math.min(finalY + 18, doc.internal.pageSize.getHeight() - 14), { align: 'right' });
    }

    return Buffer.from(doc.output('arraybuffer'));
}

export function buildOtherBankPDF(data: ConsolidatedBankData, month: string, options: BankExportOptions): Buffer {
    const employees = prepareBankEmployees(data, options, (emp) => !isIndianBankEmployee(emp));
    const companyName = getDynamicCompanyName(data);
    const periodLabel = formatStatementPeriod(month);
    const dateStr = format(new Date(), 'dd.MM.yyyy');
    const bankCharge = Number.isFinite(Number(options.bankCharge)) ? Number(options.bankCharge) : 5;
    const hasPaise = employees.some((emp) => emp.netSalary % 1 !== 0);

    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(`${companyName} (OTHER BANK DETAILS)`.trim(), 14, 15, { align: 'left' });

    doc.setFontSize(11);
    doc.text(`SALARY STATEMENT FOR MONTH OF ${periodLabel}`, 14, 22, { align: 'left' });
    doc.text(`DATE: ${dateStr}`, pageWidth - 14, 22, { align: 'right' });

    let totalSalary = 0;
    let totalCharges = 0;
    const bodyRows = employees.map((emp, idx) => {
        totalSalary += emp.netSalary;
        totalCharges += bankCharge;
        return [
            String(idx + 1),
            emp.name,
            emp.accountNumber,
            emp.ifscCode,
            emp.bankName,
            formatBankAmount(emp.netSalary, hasPaise),
            String(bankCharge),
        ];
    });

    autoTable(doc, {
        startY: 26,
        head: [['SL NO', 'A/C NAME', 'A/C NUMBER', 'IFSC CODE', 'BANK', 'AMOUNT', 'BANK CHARGES']],
        body: bodyRows,
        foot: [
            ['', '', '', '', 'TOTAL', formatBankAmount(totalSalary, hasPaise), String(totalCharges)],
            ['', '', '', '', 'SALARY WITH CHARGES TOTAL', formatBankAmount(totalSalary + totalCharges, hasPaise), ''],
        ],
        theme: 'grid',
        styles: {
            font: 'helvetica',
            fontSize: 8.5,
            textColor: [15, 23, 42],
            lineColor: [0, 0, 0],
            lineWidth: 0.2,
            cellPadding: 2.2,
        },
        headStyles: {
            fillColor: [241, 245, 249],
            textColor: [15, 23, 42],
            fontStyle: 'bold',
            halign: 'center',
        },
        footStyles: {
            fillColor: [248, 250, 252],
            textColor: [15, 23, 42],
            fontStyle: 'bold',
        },
        columnStyles: {
            0: { halign: 'center', cellWidth: 15 },
            1: { halign: 'left' },
            2: { halign: 'left', cellWidth: 42 },
            3: { halign: 'left', cellWidth: 30 },
            4: { halign: 'left' },
            5: { halign: 'right', cellWidth: 28 },
            6: { halign: 'center', cellWidth: 26 },
        },
    });

    return Buffer.from(doc.output('arraybuffer'));
}
