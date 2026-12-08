import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { formatHoursToHM } from './centralized-ot-calculator';
import { formatEmployeeName } from './utils/employeeFilter';
import { applyNetPayableRounding } from './payroll-calculator';

interface PayrollData {
    pr_employee_id: number | string;
    raw_employee_id?: number | string;
    pr_employee_code?: string;
    pr_date_of_joining?: string;
    company_phone?: string;
    company_email?: string;
    company_website?: string;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_email?: string;
    pr_phone?: string;
    pr_department_name?: string;
    pr_designation_name?: string;
    pr_salary_type?: string;
    pr_company_name?: string;
    pr_company_code?: string;
    pr_company_address?: string;
    pr_company_address_line2?: string;
    pr_company_city?: string;
    pr_company_district?: string;
    pr_company_state?: string;
    pr_company_country?: string;
    pr_company_pincode?: string;
    pr_payroll_month: string;
    pr_total_working_days: number;
    pr_present_days: number;
    pr_lop_days: number;
    pr_basic_salary: number;
    pr_hra: number;
    pr_conveyance?: number;
    pr_medical?: number;
    pr_da: number;
    pr_lta: number;
    pr_special_allowance: number;
    pr_bonus: number;
    pr_ot_amount: number;
    pr_ot_hours?: number;
    pr_incentive_amount?: number;
    pr_custom_deduction_amount?: number;
    pr_advance_deduction?: number;
    pr_advance_payment?: number;
    pr_pf_employee: number;
    pr_esi_employee: number;
    pr_professional_tax: number;
    pr_income_tax: number;
    pr_pf_employer: number;
    pr_esi_employer: number;
    pr_total_deductions: number;
    pr_gross_salary: number;
    pr_net_salary: number;
    pr_ctc_monthly: number;
    pr_payroll_status: string;
    pr_logo_url?: string;
    pr_split_amount?: number;
    pr_payroll_type?: string;
    pr_hourly_rate?: number;
    pr_total_work_hours?: number;
    pr_mess_fees?: number;
    pr_payslip_format?: number;
    includeOT?: boolean;
    includeAdvanceGiven?: boolean;
    includeAdvanceDeduction?: boolean;
}

const cleanEmpName = formatEmployeeName;

/**
 * Format month string to readable format
 */
function formatMonth(monthStr: string): string {
    if (!monthStr) return '';
    if (monthStr.includes(' to ')) return monthStr;
    const parts = monthStr.split('-');
    if (parts.length < 2) return monthStr;
    const year = parts[0];
    const month = parts[1];
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const idx = parseInt(month) - 1;
    if (isNaN(idx) || idx < 0 || idx >= 12) return monthStr;
    return `${monthNames[idx]} ${year}`;
}

/**
 * Safe numeric helper to handle null, undefined, NaN, or string values safely
 */
function safeNum(val: any): number {
    if (val === null || val === undefined || val === '') return 0;
    const n = Number(val);
    return isNaN(n) ? 0 : n;
}

function safeFixed(val: any, decimals = 2): string {
    return safeNum(val).toFixed(decimals);
}

function safeRoundLocale(val: any): string {
    return Math.round(safeNum(val)).toLocaleString('en-IN');
}
/**
 * Generate individual payroll PDF report
 */
export function generatePayrollPDF(data: PayrollData): jsPDF {
    const doc = new jsPDF('p', 'mm', 'a4');
    if (data.pr_payslip_format === 2) {
        renderFormat2Payslip(doc, data);
    } else {
        renderSingleHalfPagePayslip(doc, data, 4);
    }
    return doc;
}

/**
 * Generate bulk payroll PDF report (multiple employees)
 */
export function generateBulkPayrollPDF(dataArray: PayrollData[]): jsPDF {
    const doc = new jsPDF('p', 'mm', 'a4');
    const pageWidth = doc.internal.pageSize.getWidth();

    dataArray.forEach((data, index) => {
        if (data.pr_payslip_format === 2) {
            if (index > 0) doc.addPage();
            renderFormat2Payslip(doc, data);
        } else {
            if (index > 0 && index % 2 === 0) {
                doc.addPage();
            }

            const isBottomHalf = (index % 2 === 1);
            const startY = isBottomHalf ? 151 : 4;

            renderSingleHalfPagePayslip(doc, data, startY);

            if (!isBottomHalf && index < dataArray.length - 1) {
                doc.setDrawColor(BORDER_COLOR[0], BORDER_COLOR[1], BORDER_COLOR[2]);
                doc.setLineWidth(0.3);
                doc.setLineDashPattern([2, 2], 0);
                doc.line(10, 148.5, pageWidth - 10, 148.5);
                doc.setLineDashPattern([], 0);
            }
        }
    });

    return doc;
}

/**
 * Helper to convert number to Indian words including Paise
 */
function numberToWords(amount: number): string {
    const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
    const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

    const inWords = (num: number): string => {
        if (num === 0) return '';
        if (num < 20) return a[num];
        if (num < 100) return `${b[Math.floor(num / 10)]}${num % 10 !== 0 ? ' ' + a[num % 10] : ''}`;
        if (num < 1000) return `${a[Math.floor(num / 100)]} Hundred${num % 100 !== 0 ? ' ' + inWords(num % 100) : ''}`;
        if (num < 100000) return `${inWords(Math.floor(num / 1000))} Thousand${num % 1000 !== 0 ? ' ' + inWords(num % 1000) : ''}`;
        if (num < 10000000) return `${inWords(Math.floor(num / 100000))} Lakh${num % 100000 !== 0 ? ' ' + inWords(num % 100000) : ''}`;
        return `${inWords(Math.floor(num / 10000000))} Crore${num % 10000000 !== 0 ? ' ' + inWords(num % 10000000) : ''}`;
    };

    const rounded = Math.round(amount * 100) / 100;
    if (rounded <= 0) return 'Zero Rupees Only';
    const rupees = Math.floor(rounded);
    const paise = Math.round((rounded - rupees) * 100);

    let result = rupees > 0 ? inWords(rupees) : '';
    if (paise > 0) {
        result += (result ? ' and ' : '') + `${inWords(paise)} Paise`;
    }
    return (result.trim() || 'Zero') + ' Only';
}

/**
 * Generate Bank Transfer Letter PDF
 */
export function generateBankLetterPDF(data: { company: any, employees: any[], month?: string }): jsPDF {
    const doc = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: 'a4'
    });

    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 14;
    let yPos = 18;

    const { company, employees, month: dataMonth } = data;
    const totalAmount = employees.reduce((sum, e) => sum + (e.pr_net_salary - (e.pr_split_amount || 0)), 0);
    const currentDate = new Date().toLocaleDateString('en-GB'); // DD/MM/YYYY

    // Format month string (e.g., "September 2026")
    const rawMonth = dataMonth || employees[0]?.pr_payroll_month || '';
    let monthYearStr = rawMonth;
    if (rawMonth && rawMonth.includes('-')) {
        const [y, m] = rawMonth.split('-');
        const dateObj = new Date(parseInt(y), parseInt(m) - 1, 1);
        if (!isNaN(dateObj.getTime())) {
            monthYearStr = dateObj.toLocaleString('en-US', { month: 'long', year: 'numeric' });
        }
    }

    // Company Name from pr_company_master table
    const compName = company?.pr_company_name || employees[0]?.emp_company_name || 'Company Name';
    const compPhone = company?.pr_phone || '';
    const compAddr1 = company?.pr_address_line1 || '';
    const compAddr2 = company?.pr_address_line2 || '';
    const compCity = company?.pr_city || '';
    const compPincode = company?.pr_pincode ? ` - ${company.pr_pincode}` : '';

    // To Bank details (from company bank or first employee bank)
    const toBank = company?.pr_to_bank_name || company?.pr_bank_name || employees[0]?.employee_bank_name || 'Indian Overseas Bank';
    const toBranch = company?.pr_to_branch_name || company?.pr_branch_name || employees[0]?.employee_branch_name || 'Gobichettipalayam';

    // --- FROM BLOCK ---
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(0, 0, 0);
    doc.text('From', margin, yPos);
    yPos += 4.5;

    doc.text(compName, margin, yPos);
    yPos += 4.5;

    if (compPhone) {
        doc.text(String(compPhone), margin, yPos);
        yPos += 4.5;
    }

    if (compAddr1) {
        doc.text(compAddr1, margin, yPos);
        yPos += 4.5;
    }
    if (compAddr2) {
        doc.text(compAddr2, margin, yPos);
        yPos += 4.5;
    }
    if (compCity) {
        doc.text(`${compCity}${compPincode}`, margin, yPos);
        yPos += 4.5;
    }

    doc.text(`Date: ${currentDate}`, margin, yPos);
    yPos += 7;

    // --- TO BLOCK ---
    doc.text('To', margin, yPos);
    yPos += 4.5;
    doc.text('The Branch Manager', margin, yPos);
    yPos += 4.5;
    doc.text(toBank, margin, yPos);
    yPos += 4.5;
    if (toBranch) {
        doc.text(toBranch, margin, yPos);
        yPos += 7;
    } else {
        yPos += 3;
    }

    // --- SUBJECT BLOCK ---
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text('Subject: Submission of Salary process request - regarding.', margin, yPos);
    yPos += 7;

    // --- SALUTATION & OPENING ---
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text('Dear Sir/Madam,', margin, yPos);
    yPos += 5;
    doc.text(`We request you to process the salary for below mentioned ${employees.length} employee(s) for the month of ${monthYearStr}.`, margin, yPos);
    yPos += 6;

    // --- COMPANY DETAILS BLOCK ---
    doc.setFont('helvetica', 'bold');
    doc.text('Company Details:', margin, yPos);
    yPos += 4.5;

    const printDetailLine = (label: string, val: string) => {
        doc.setFont('helvetica', 'bold');
        doc.text(label, margin, yPos);
        const labelWidth = doc.getTextWidth(label);
        doc.setFont('helvetica', 'normal');
        doc.text(val || '-', margin + labelWidth, yPos);
        yPos += 4.5;
    };

    printDetailLine('Name: ', compName);
    printDetailLine('Phone: ', compPhone || '-');
    printDetailLine('Bank: ', company?.pr_bank_name || toBank || '-');
    printDetailLine('Branch Name: ', company?.pr_branch_name || toBranch || '-');
    printDetailLine('Account: ', company?.pr_account_number || '-');
    printDetailLine('IFSC: ', company?.pr_ifsc_code || '-');
    printDetailLine('Amount to be debited: Rs. ', Math.round(totalAmount).toLocaleString('en-IN').replace(/,/g, ''));

    // Cheque line
    doc.setFont('helvetica', 'bold');
    const chqLabel = 'Cheque No: ';
    doc.text(chqLabel, margin, yPos);
    const chqWidth = doc.getTextWidth(chqLabel);
    doc.setFont('helvetica', 'normal');
    const chqLine = '___________________________________';
    doc.text(chqLine, margin + chqWidth, yPos);
    const lineW = doc.getTextWidth(chqLine);
    doc.setFont('helvetica', 'bold');
    doc.text(' | Date: ', margin + chqWidth + lineW, yPos);
    const dtLabelW = doc.getTextWidth(' | Date: ');
    doc.setFont('helvetica', 'normal');
    doc.text(currentDate, margin + chqWidth + lineW + dtLabelW, yPos);
    yPos += 6;

    // --- EMPLOYEE DETAILS TABLE ---
    doc.setFont('helvetica', 'bold');
    doc.text(`Employee Details (${employees.length} employee(s)):`, margin, yPos);
    yPos += 3;

    // Columns: Month/Year | Employee Name | Employee ID | Bank Name | Branch Name | Account No | IFSC | Net Salary (Rs.)
    const tableHeaders = ['Month/Year', 'Employee\nName', 'Employee\nID', 'Bank Name', 'Branch Name', 'Account No', 'IFSC', 'Net\nSalary (Rs.)'];

    const tableBody = employees.map((emp) => {
        const empName = cleanEmpName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name);
        const empId = String(emp.pr_employee_id || emp.emp_db_id || '-');
        const netSal = Math.round(emp.pr_net_salary - (emp.pr_split_amount || 0));
        return [
            emp.pr_payroll_month || rawMonth,
            empName,
            empId,
            emp.employee_bank_name || '-',
            emp.employee_branch_name || '-',
            emp.employee_account_number || '-',
            emp.employee_ifsc_code || '-',
            netSal.toLocaleString('en-IN').replace(/,/g, '')
        ];
    });

    const tableMargin = 11;
    autoTable(doc, {
        startY: yPos,
        head: [tableHeaders],
        body: tableBody,
        theme: 'grid',
        tableWidth: pageWidth - tableMargin * 2,
        showHead: 'everyPage',
        rowPageBreak: 'avoid',
        headStyles: {
            fillColor: [255, 255, 255],
            textColor: [0, 0, 0],
            fontStyle: 'bold',
            fontSize: 7.5,
            cellPadding: { top: 2, right: 1.8, bottom: 2, left: 1.8 },
            lineWidth: 0.1,
            lineColor: [0, 0, 0],
            halign: 'center',
            valign: 'middle'
        },
        bodyStyles: {
            fontSize: 7.5,
            cellPadding: { top: 2, right: 1.8, bottom: 2, left: 1.8 },
            textColor: [0, 0, 0],
            lineWidth: 0.1,
            lineColor: [0, 0, 0],
            valign: 'middle'
        },
        styles: {
            font: 'helvetica',
            overflow: 'linebreak',
            cellWidth: 'wrap'
        },
        margin: { top: 27, bottom: 18, left: tableMargin, right: tableMargin },
        columnStyles: {
            0: { cellWidth: 19, halign: 'center' },
            1: { cellWidth: 31, halign: 'left' },
            2: { cellWidth: 17, halign: 'center' },
            3: { cellWidth: 26, halign: 'left' },
            4: { cellWidth: 28, halign: 'left' },
            5: { cellWidth: 26, halign: 'center' },
            6: { cellWidth: 21, halign: 'center' },
            7: { cellWidth: 20, halign: 'center' }
        },
        didDrawPage: (dataHook) => {
            // Draw page header on continuation pages
            if (dataHook.pageNumber > 1) {
                doc.setFont('helvetica', 'bold');
                doc.setFontSize(10);
                doc.text(`Salary Letter - Continued (Page ${dataHook.pageNumber})`, pageWidth / 2, 13, { align: 'center' });
                doc.setFont('helvetica', 'normal');
                doc.setFontSize(8);
                doc.text('Continued from previous page...', margin, 18);
                doc.setFont('helvetica', 'bold');
                doc.text(`Employee Details - Continued (${employees.length} employee(s)):`, margin, 23);
            }
        }
    });

    let finalY = (doc as any).lastAutoTable.finalY + 4;

    // Check if total summary fits on current page
    if (finalY > pageHeight - 50) {
        doc.addPage();
        finalY = 20;
    }

    // Total Amount Line
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    const totalNetStr = `Total (${employees.length} employee(s)): Rs. ${Math.round(totalAmount).toLocaleString('en-IN').replace(/,/g, '')}`;
    doc.text(totalNetStr, pageWidth - margin, finalY, { align: 'right' });
    finalY += 6;

    // Amount in Words
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text(`Rs: ${numberToWords(Math.round(totalAmount))}`, margin, finalY);
    finalY += 5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text('Thank you.', margin, finalY);
    finalY += 5;

    doc.text('Yours sincerely,', margin, finalY);
    finalY += 8;

    doc.setFont('helvetica', 'bold');
    doc.text(compName, margin, finalY);
    finalY += 4;
    doc.setFont('helvetica', 'normal');
    doc.text(currentDate, margin, finalY);

    // Add Outer Borders & Page Numbering to All Pages
    const totalPages = doc.getNumberOfPages();
    for (let i = 1; i <= totalPages; i++) {
        doc.setPage(i);

        // Draw Outer Border
        doc.setDrawColor(0, 0, 0);
        doc.setLineWidth(0.15);
        doc.rect(7, 7, pageWidth - 14, pageHeight - 14);

        // Page Number
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(100, 100, 100);
        doc.text(`Page ${i} of ${totalPages}`, pageWidth / 2, pageHeight - 9, { align: 'center' });
    }

    return doc;
}

/**
 * Helper to format Date of Joining (e.g., 2025-12-03 -> 03 DEC 2025)
 */
function formatDOJ(dojStr?: string): string {
    if (!dojStr) return 'N/A';
    try {
        const dateObj = new Date(dojStr);
        if (isNaN(dateObj.getTime())) return String(dojStr);
        const day = String(dateObj.getDate()).padStart(2, '0');
        const monthNames = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
        const month = monthNames[dateObj.getMonth()];
        const year = dateObj.getFullYear();
        return `${day} ${month} ${year}`;
    } catch (e) {
        return String(dojStr);
    }
}

/**
 * Brand color palette matching the official modern payslip design
 */
const PRIMARY_BLUE: [number, number, number] = [0, 82, 180];       // #0052b4 Deep Royal Blue for main badges
const VIBRANT_BLUE: [number, number, number] = [11, 102, 194];     // #0b66c2 Vibrant Blue for total banners & pills
const HEADER_BG_BLUE: [number, number, number] = [222, 237, 254];  // #deedfe Soft pastel light blue for card headers
const HEADER_TEXT_BLUE: [number, number, number] = [14, 76, 146];  // #0e4c92 Dark royal blue for card header text & icons
const CARD_BG_LIGHT: [number, number, number] = [245, 249, 255];   // #f5f9ff Subtle blue tint for contribution & net payable cards
const TEXT_DARK: [number, number, number] = [15, 23, 42];          // #0f172a Slate 900
const TEXT_MUTED: [number, number, number] = [71, 85, 105];        // #475569 Slate 600
const BORDER_COLOR: [number, number, number] = [218, 232, 251];    // #dae8fb Soft blue border

/**
 * Format currency for Indian Rupees without broken glyphs, preserving exact decimals
 */
function formatCurrencyRupee(num: number | any, withDecimals = true): string {
    const val = safeNum(num);
    return val.toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

/**
 * Helper to dynamically format full company address from DB fields
 */
function formatCompanyAddress(data: PayrollData): string {
    const parts: string[] = [];
    const addr1 = data.pr_company_address ? String(data.pr_company_address).trim() : '';
    const addr2 = data.pr_company_address_line2 ? String(data.pr_company_address_line2).trim() : '';
    if (addr1) parts.push(addr1);
    if (addr2) parts.push(addr2);

    const city = data.pr_company_city ? String(data.pr_company_city).trim() : '';
    const pin = data.pr_company_pincode ? String(data.pr_company_pincode).trim() : '';
    if (city && pin) {
        parts.push(`${city}-${pin}`);
    } else if (city) {
        parts.push(city);
    } else if (pin) {
        parts.push(pin);
    }

    const district = data.pr_company_district ? String(data.pr_company_district).trim() : '';
    if (district && district !== city) parts.push(district);

    const state = data.pr_company_state ? String(data.pr_company_state).trim() : '';
    if (state) parts.push(state);

    const country = data.pr_company_country ? String(data.pr_company_country).trim() : '';
    if (country) parts.push(country);

    return parts.join(', ');
}

// Vector Icon Drawing Helpers (100% crisp at any resolution)
function drawLocationPin(doc: jsPDF, x: number, y: number, color: [number, number, number] = VIBRANT_BLUE) {
    doc.setFillColor(color[0], color[1], color[2]);
    doc.circle(x, y - 0.9, 1.1, 'F');
    doc.triangle(x - 1.0, y - 0.7, x + 1.0, y - 0.7, x, y + 1.5, 'F');
    doc.setFillColor(255, 255, 255);
    doc.circle(x, y - 0.9, 0.45, 'F');
}

function drawPhoneIcon(doc: jsPDF, x: number, y: number, color: [number, number, number] = VIBRANT_BLUE) {
    doc.setDrawColor(color[0], color[1], color[2]);
    doc.setFillColor(color[0], color[1], color[2]);
    doc.setLineWidth(0.35);
    doc.roundedRect(x - 1.1, y - 1.7, 2.2, 3.4, 0.5, 0.5, 'S');
    doc.line(x - 0.7, y - 1.0, x + 0.7, y - 1.0);
    doc.circle(x, y + 0.9, 0.25, 'F');
}

function drawCalendarIcon(doc: jsPDF, x: number, y: number, color: [number, number, number] = VIBRANT_BLUE) {
    doc.setDrawColor(color[0], color[1], color[2]);
    doc.setFillColor(color[0], color[1], color[2]);
    doc.setLineWidth(0.35);
    doc.roundedRect(x - 2.0, y - 2.0, 4.0, 4.0, 0.6, 0.6, 'S');
    doc.rect(x - 2.0, y - 2.0, 4.0, 1.2, 'F');
    doc.line(x - 1.1, y - 2.5, x - 1.1, y - 1.8);
    doc.line(x + 1.1, y - 2.5, x + 1.1, y - 1.8);
    doc.circle(x - 0.9, y + 0.3, 0.22, 'F');
    doc.circle(x, y + 0.3, 0.22, 'F');
    doc.circle(x + 0.9, y + 0.3, 0.22, 'F');
    doc.circle(x - 0.9, y + 1.1, 0.22, 'F');
    doc.circle(x, y + 1.1, 0.22, 'F');
    doc.circle(x + 0.9, y + 1.1, 0.22, 'F');
}

function drawUserIcon(doc: jsPDF, x: number, y: number, color: [number, number, number] = HEADER_TEXT_BLUE) {
    doc.setFillColor(color[0], color[1], color[2]);
    doc.circle(x, y - 0.9, 1.0, 'F');
    doc.roundedRect(x - 1.8, y + 0.4, 3.6, 1.8, 0.8, 0.8, 'F');
}

function drawLayersIcon(doc: jsPDF, x: number, y: number, color: [number, number, number] = HEADER_TEXT_BLUE) {
    doc.setDrawColor(color[0], color[1], color[2]);
    doc.setLineWidth(0.35);
    doc.line(x, y - 1.6, x + 1.9, y - 0.7);
    doc.line(x + 1.9, y - 0.7, x, y + 0.2);
    doc.line(x, y + 0.2, x - 1.9, y - 0.7);
    doc.line(x - 1.9, y - 0.7, x, y - 1.6);

    doc.line(x - 1.9, y + 0.2, x, y + 1.0);
    doc.line(x, y + 1.0, x + 1.9, y + 0.2);

    doc.line(x - 1.9, y + 1.0, x, y + 1.8);
    doc.line(x, y + 1.8, x + 1.9, y + 1.0);
}

function drawCoinsIcon(doc: jsPDF, x: number, y: number, color: [number, number, number] = HEADER_TEXT_BLUE) {
    doc.setDrawColor(color[0], color[1], color[2]);
    doc.setLineWidth(0.35);
    doc.ellipse(x, y - 0.8, 1.8, 0.7, 'S');
    doc.line(x - 1.8, y - 0.8, x - 1.8, y + 0.2);
    doc.line(x + 1.8, y - 0.8, x + 1.8, y + 0.2);
    doc.ellipse(x, y + 0.2, 1.8, 0.7, 'S');
    doc.line(x - 1.8, y + 0.2, x - 1.8, y + 1.2);
    doc.line(x + 1.8, y + 0.2, x + 1.8, y + 1.2);
    doc.ellipse(x, y + 1.2, 1.8, 0.7, 'S');
}

function drawDeductionsIcon(doc: jsPDF, x: number, y: number, color: [number, number, number] = HEADER_TEXT_BLUE) {
    doc.setDrawColor(color[0], color[1], color[2]);
    doc.setLineWidth(0.4);
    doc.circle(x, y, 1.8, 'S');
    doc.line(x - 1.0, y, x + 1.0, y);
}

function drawWalletIcon(doc: jsPDF, x: number, y: number, color: [number, number, number] = VIBRANT_BLUE) {
    doc.setDrawColor(color[0], color[1], color[2]);
    doc.setFillColor(color[0], color[1], color[2]);
    doc.setLineWidth(0.4);
    doc.roundedRect(x - 2.8, y - 2.3, 5.6, 4.6, 0.8, 0.8, 'S');
    doc.line(x - 2.0, y - 1.1, x + 1.4, y - 1.1);
    doc.roundedRect(x + 1.0, y - 0.8, 1.8, 1.6, 0.4, 0.4, 'F');
    doc.setFillColor(255, 255, 255);
    doc.circle(x + 1.8, y, 0.3, 'F');
}

/**
 * Render a single half-page payslip matching the exact company layout format
 */
export function renderSingleHalfPagePayslip(doc: jsPDF, data: PayrollData, startY: number): void {
    const leftMargin = 12;
    const contentWidth = 186;
    const rightMargin = leftMargin + contentWidth; // 198 mm
    const topY = startY + 2.5;

    // 1. Company Brand (Left Side) - 100% Dynamic from DB
    let infoX = leftMargin;
    if (data.pr_logo_url) {
        try {
            const logoW = 15;
            const logoH = 15;
            const format = (data.pr_logo_url.includes('image/png') || data.pr_logo_url.startsWith('data:image/png')) ? 'PNG' : 'JPEG';
            doc.addImage(data.pr_logo_url, format, leftMargin, topY, logoW, logoH);
            infoX = leftMargin + 18;
        } catch (e) {
            infoX = leftMargin;
        }
    }

    // Company Name
    if (data.pr_company_name) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(14);
        doc.setTextColor(TEXT_DARK[0], TEXT_DARK[1], TEXT_DARK[2]);
        doc.text(data.pr_company_name, infoX, topY + 4.2);
    }

    // Company Phone
    const phoneVal = data.company_phone || data.pr_phone;
    if (phoneVal) {
        drawPhoneIcon(doc, infoX + 1.2, topY + 9.0, VIBRANT_BLUE);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(TEXT_MUTED[0], TEXT_MUTED[1], TEXT_MUTED[2]);
        doc.text(String(phoneVal), infoX + 4.0, topY + 9.5);
    }

    // Company Address
    const addressStr = formatCompanyAddress(data);
    if (addressStr) {
        drawLocationPin(doc, infoX + 1.2, topY + 14.0, VIBRANT_BLUE);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(TEXT_MUTED[0], TEXT_MUTED[1], TEXT_MUTED[2]);
        const maxAddrW = 86; // limit width so it never collides with right badge
        const addrLines = doc.splitTextToSize(addressStr, maxAddrW);
        doc.text(addrLines.slice(0, 2), infoX + 4.0, topY + 14.5);
    }

    // 2. Right Side: PAYSLIP Badge & Month
    const badgeW = 56;
    const badgeX = rightMargin - badgeW; // 142 mm

    // "PAYSLIP" Blue Badge
    doc.setFillColor(PRIMARY_BLUE[0], PRIMARY_BLUE[1], PRIMARY_BLUE[2]);
    doc.rect(badgeX, topY, badgeW, 8.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(255, 255, 255);
    doc.text('PAYSLIP', badgeX + (badgeW / 2), topY + 5.8, { align: 'center' });

    // "For the Month of"
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(TEXT_MUTED[0], TEXT_MUTED[1], TEXT_MUTED[2]);
    doc.text('For the Month of', badgeX + (badgeW / 2), topY + 12.5, { align: 'center' });

    // Month box (borderless)
    doc.setFillColor(CARD_BG_LIGHT[0], CARD_BG_LIGHT[1], CARD_BG_LIGHT[2]);
    doc.rect(badgeX, topY + 14.5, badgeW, 7.5, 'F');

    // Calendar icon inside month capsule
    drawCalendarIcon(doc, badgeX + 10, topY + 18.25, VIBRANT_BLUE);

    const monthRaw = data.pr_payroll_month || '';
    const monthFormatted = formatMonth(monthRaw);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(monthFormatted.length > 18 ? 7.5 : 8.5);
    doc.setTextColor(TEXT_DARK[0], TEXT_DARK[1], TEXT_DARK[2]);
    doc.text(monthFormatted, badgeX + (badgeW / 2) + 4, topY + 19.3, { align: 'center' });

    // Header divider line (subtle light blue separator)
    doc.setDrawColor(228, 238, 252);
    doc.setLineWidth(0.4);
    doc.line(leftMargin, topY + 24.0, rightMargin, topY + 24.0);

    // 3. Middle Cards (EMPLOYEE DETAILS & ATTENDANCE / PAYROLL DETAILS)
    const cardsY = topY + 26.5;
    const cardGap = 4;
    const cardW = (contentWidth - cardGap) / 2; // 91 mm
    const cardH = 36.5;
    const cardRadius = 0;

    // LEFT CARD: EMPLOYEE DETAILS
    const leftCardX = leftMargin;
    doc.setFillColor(248, 250, 252);
    doc.rect(leftCardX, cardsY, cardW, cardH, 'F');

    // Left card header bar
    doc.setFillColor(241, 245, 249);
    doc.roundedRect(leftCardX, cardsY, cardW, 6.2, cardRadius, cardRadius, 'F');
    doc.rect(leftCardX, cardsY + 3.2, cardW, 3.0, 'F'); // flat bottom
    drawUserIcon(doc, leftCardX + 5.5, cardsY + 3.1, [51, 65, 85]);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    doc.text('EMPLOYEE DETAILS', leftCardX + 9.5, cardsY + 4.3);

    // Left card rows
    const empId = String(data.raw_employee_id || data.pr_employee_id || '-');
    const empName = cleanEmpName(data.pr_first_name, data.pr_middle_name, data.pr_last_name) || '-';
    const dept = data.pr_department_name || 'N/A';
    const desig = data.pr_designation_name || 'N/A';
    const doj = formatDOJ(data.pr_date_of_joining);
    const panNo = (data as any).pr_pan_number ? String((data as any).pr_pan_number).trim().toUpperCase() : '-';
    const payrollTypeVal = data.pr_payroll_type || (data.pr_payroll_month?.includes(' to ') ? 'WEEKLY' : 'MONTHLY');

    const leftRows = [
        ['Employee ID', empId],
        ['Name', empName],
        ['Department', dept],
        ['Designation', desig],
        ['DOJ', doj],
        ['PAN No', panNo],
        ['Payroll Type', payrollTypeVal],
    ];

    let rowY = cardsY + 10.0;
    const rowStep = 3.9;
    leftRows.forEach(([lbl, val]) => {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        doc.setTextColor(TEXT_DARK[0], TEXT_DARK[1], TEXT_DARK[2]);
        doc.text(lbl, leftCardX + 4, rowY);
        doc.text(':', leftCardX + 28, rowY);
        doc.setFont('helvetica', 'normal');
        const maxValW = cardW - 35;
        const valTrunc = doc.getTextWidth(val) > maxValW ? val.substring(0, 24) + '...' : val;
        doc.text(valTrunc, leftCardX + 31, rowY);
        rowY += rowStep;
    });

    // RIGHT CARD: ATTENDANCE & PAYROLL DETAILS
    const rightCardX = leftCardX + cardW + cardGap; // 107 mm
    doc.setFillColor(248, 250, 252);
    doc.rect(rightCardX, cardsY, cardW, cardH, 'F');

    // Right card header bar
    doc.setFillColor(241, 245, 249);
    doc.roundedRect(rightCardX, cardsY, cardW, 6.2, cardRadius, cardRadius, 'F');
    doc.rect(rightCardX, cardsY + 3.2, cardW, 3.0, 'F');
    drawLayersIcon(doc, rightCardX + 5.5, cardsY + 3.1, [51, 65, 85]);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    doc.text('ATTENDANCE & PAYROLL DETAILS', rightCardX + 9.5, cardsY + 4.3);

    // Compute Attendance & Hourly/Daily stats
    const totalWorkingDays = safeNum(data.pr_total_working_days);
    const presentDays = safeNum(data.pr_present_days);
    const lopDays = safeNum(data.pr_lop_days);
    const isHourly = payrollTypeVal === 'HOURLY' || data.pr_salary_type === 'HOURLY';
    const hourlyRate = safeNum(data.pr_hourly_rate) || (safeNum(data.pr_ctc_monthly) > 0 ? Math.round((safeNum(data.pr_ctc_monthly) / (30 * 8)) * 100) / 100 : 0);
    const totalWorkHours = safeNum(data.pr_total_work_hours) || (hourlyRate > 0 && safeNum(data.pr_basic_salary) > 0 ? Math.round((safeNum(data.pr_basic_salary) / hourlyRate) * 100) / 100 : 0);

    const isOtAssigned = (data as any).pr_ot_applicable === 'NO'
        ? false
        : ((data as any).is_ot_assigned !== undefined
            ? Boolean((data as any).is_ot_assigned)
            : ((data as any).pr_ot_applicable === 'YES'));

    const hasComponents = (data as any).pr_has_components_division !== 0 &&
        (data as any).pr_has_components_division !== '0' &&
        (data as any).hasComponentsDivision !== false;

    // Build complete Earnings list matching web screen (fixed structure when available + LOP in Deductions)
    const usesFixedEarnings = (data as any).fixed_basic_salary !== undefined;
    const dispBasic = safeNum((data as any).fixed_basic_salary ?? data.pr_basic_salary);
    const dispHra = safeNum((data as any).fixed_hra ?? data.pr_hra);
    const dispConv = safeNum((data as any).fixed_conveyance ?? ((data as any).pr_conveyance !== undefined ? (data as any).pr_conveyance : data.pr_da));
    const dispMed = safeNum((data as any).fixed_medical ?? ((data as any).pr_medical !== undefined ? (data as any).pr_medical : data.pr_lta));
    const dispSpec = safeNum((data as any).fixed_special_allowance ?? data.pr_special_allowance);
    const dispBonus = safeNum((data as any).fixed_bonus ?? data.pr_bonus);
    const dispLopDed = usesFixedEarnings ? safeNum((data as any).effective_lop_deduction ?? (data as any).pr_lop_deduction) : 0;

    const earnItems: [string, number][] = [
        ['Basic Salary', dispBasic],
    ];
    if (hasComponents) {
        earnItems.push(['HRA', dispHra]);
        earnItems.push(['Conveyance / Travel Allowance', dispConv]);
        earnItems.push(['Medical / Other Allowance', dispMed]);
        earnItems.push(['Special Allowance', dispSpec]);
    }
    const otRateVal = safeNum((data as any).pr_ot_rate_per_hour);
    const otHrsVal = safeNum(data.pr_ot_hours);
    const otIncluded = (data as any).includeOT !== false;
    const otAmountVal = (isOtAssigned && otIncluded) ? safeNum(data.pr_ot_amount) : 0;
    if (dispBonus > 0) earnItems.push(['Bonus', dispBonus]);
    if (safeNum(data.pr_incentive_amount) > 0) earnItems.push(['Incentive Amount', safeNum(data.pr_incentive_amount)]);
    if ((data as any).includeAdvanceGiven !== false && safeNum(data.pr_advance_payment) > 0) {
        earnItems.push(['Advance Given', safeNum(data.pr_advance_payment)]);
    }

    // Build complete Deductions list matching web screen
    const dedItems: [string, number][] = [];
    if (dispLopDed > 0) {
        dedItems.push(['Loss of Pay (LOP)', dispLopDed]);
    }
    if (hasComponents) {
        dedItems.push(['PF (Employee)', safeNum(data.pr_pf_employee)]);
        dedItems.push(['ESI (Employee)', safeNum(data.pr_esi_employee)]);
        dedItems.push(['Professional Tax', safeNum(data.pr_professional_tax)]);
        dedItems.push(['Income Tax', safeNum(data.pr_income_tax)]);
    }
    if (safeNum(data.pr_custom_deduction_amount) > 0) dedItems.push(['Custom Deductions', safeNum(data.pr_custom_deduction_amount)]);
    if ((data as any).includeAdvanceDeduction !== false && safeNum(data.pr_advance_deduction) > 0) {
        dedItems.push(['Advance Deductions', safeNum(data.pr_advance_deduction)]);
    }
    if ((data as any).includeAdvanceDeduction !== false && safeNum((data as any).pr_mess_fees) > 0) {
        dedItems.push(['Mess Fees', safeNum((data as any).pr_mess_fees)]);
    }
    if (dedItems.length === 0) {
        dedItems.push(['No Deductions', 0]);
    }

    const grossSalaryVal = earnItems.reduce((acc, item) => acc + item[1], 0);
    const totalDeductionsVal = dedItems.reduce((acc, item) => acc + item[1], 0);
    const netSalaryVal = applyNetPayableRounding(Math.max(0, grossSalaryVal - totalDeductionsVal + otAmountVal), (data as any).pr_net_payable_rounding);
    const ctcStr = formatCurrencyRupee(safeNum(data.pr_ctc_monthly) > 0 ? safeNum(data.pr_ctc_monthly) : grossSalaryVal);
    const netPayableStr = formatCurrencyRupee(netSalaryVal);

    let attRatioStr = `${presentDays} Present / ${totalWorkingDays || 30} Total`;
    if (lopDays > 0) attRatioStr += ` (${lopDays} LOP)`;

    const rightRows = [
        ['Pay Period', formatMonth(data.pr_payroll_month)],
        ['Attendance', attRatioStr],
    ];

    if (isHourly && totalWorkHours > 0) {
        rightRows.push(['Total Work Hours', `${totalWorkHours} hrs${hourlyRate > 0 ? ` (@ Rs. ${hourlyRate.toFixed(2)}/hr)` : ''}`]);
    } else if (totalWorkingDays > 0) {
        const attPct = ((presentDays / totalWorkingDays) * 100).toFixed(1);
        rightRows.push(['Attendance %', `${attPct}%`]);
    } else {
        rightRows.push(['LOP Days', String(lopDays)]);
    }

    if (isOtAssigned) {
        const otHoursVal = (data as any).includeOT !== false ? safeNum(data.pr_ot_hours) : 0;
        const otRate = safeNum((data as any).pr_ot_rate_per_hour);
        rightRows.push(['OT Hours', `${formatHoursToHM(otHoursVal)}${otRate > 0 && otHoursVal > 0 ? ` (@ Rs. ${otRate}/hr)` : ''}`]);
    } else {
        rightRows.push(['OT Hours', 'OT Not Assigned to this Employee']);
    }

    rightRows.push(['Monthly CTC', ctcStr]);
    rightRows.push(['Net Payable', netPayableStr]);

    rowY = cardsY + 10.0;
    rightRows.forEach(([lbl, val]) => {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        doc.setTextColor(TEXT_DARK[0], TEXT_DARK[1], TEXT_DARK[2]);
        doc.text(lbl, rightCardX + 4, rowY);
        doc.text(':', rightCardX + 32, rowY);
        doc.setFont('helvetica', 'normal');
        const maxValW = cardW - 38;
        const valTrunc = doc.getTextWidth(val) > maxValW ? val.substring(0, 24) + '...' : val;
        doc.text(valTrunc, rightCardX + 35, rowY);
        rowY += rowStep;
    });

    // 4. Earnings & Deductions Table (Side-by-Side 4 Columns)
    const tableStartY = cardsY + cardH + 3.0;

    const maxRows = Math.max(earnItems.length, dedItems.length);
    const earnBody: any[][] = [];
    const dedBody: any[][] = [];
    for (let i = 0; i < maxRows; i++) {
        const e = earnItems[i];
        const d = dedItems[i];
        earnBody.push([
            e ? e[0] : '',
            e ? formatCurrencyRupee(e[1]) : '',
        ]);
        dedBody.push([
            d ? d[0] : '',
            d ? formatCurrencyRupee(d[1]) : '',
        ]);
    }

    // Gross & Total Deductions summary rows
    earnBody.push(['Gross Salary', formatCurrencyRupee(grossSalaryVal)]);
    dedBody.push(['Total Deductions', formatCurrencyRupee(totalDeductionsVal)]);

    // 4A. Left Table: EARNINGS
    autoTable(doc, {
        startY: tableStartY,
        head: [['EARNINGS', 'MONTHLY']],
        body: earnBody,
        theme: 'plain',
        tableWidth: cardW,
        margin: { left: leftCardX },
        headStyles: {
            fillColor: [241, 245, 249],
            textColor: [51, 65, 85],
            fontStyle: 'bold',
            fontSize: 8.0,
            cellPadding: { top: 2.0, bottom: 2.0, left: 4, right: 4 }
        },
        bodyStyles: {
            fillColor: [255, 255, 255],
            fontSize: 7.5,
            textColor: [51, 65, 85],
            cellPadding: { top: 1.2, bottom: 1.2, left: 4, right: 4 }
        },
        columnStyles: {
            0: { cellWidth: 57, halign: 'left' },
            1: { cellWidth: 34, halign: 'right' }
        },
        willDrawCell: (hookData) => {
            if (hookData.section === 'head' && hookData.column.index === 0) {
                doc.setFillColor(241, 245, 249);
                doc.roundedRect(leftCardX, hookData.cell.y, cardW, hookData.cell.height, cardRadius, cardRadius, 'F');
                doc.rect(leftCardX, hookData.cell.y + (hookData.cell.height / 2), cardW, hookData.cell.height / 2, 'F');
            } else if (hookData.section === 'body' && hookData.row.index === earnBody.length - 1 && hookData.column.index === 0) {
                doc.setFillColor(255, 243, 232);
                doc.roundedRect(leftCardX, hookData.cell.y, cardW, hookData.cell.height, cardRadius, cardRadius, 'F');
                doc.rect(leftCardX, hookData.cell.y, cardW, hookData.cell.height / 2, 'F');
            }
        },
        didDrawCell: (hookData) => {
            if (hookData.section === 'head' && hookData.column.index === 0) {
                drawCoinsIcon(doc, hookData.cell.x + 4.5, hookData.cell.y + (hookData.cell.height / 2), [51, 65, 85]);
            }
        },
        didParseCell: (cellData) => {
            if (cellData.section === 'head' && cellData.column.index === 0) {
                cellData.cell.styles.cellPadding = { top: 2.0, bottom: 2.0, left: 9.5, right: 4 };
            }
            if (cellData.section === 'head' && cellData.column.index === 1) {
                cellData.cell.styles.halign = 'right';
            }
            if (cellData.row.index === earnBody.length - 1) {
                cellData.cell.styles.fillColor = [255, 243, 232];
                cellData.cell.styles.textColor = [30, 41, 59];
                cellData.cell.styles.fontStyle = 'bold';
                cellData.cell.styles.fontSize = 8.5;
            }
        }
    });
    const earnFinalY = (doc as any).lastAutoTable?.finalY || (tableStartY + 35);

    // 4B. Right Table: DEDUCTIONS
    autoTable(doc, {
        startY: tableStartY,
        head: [['DEDUCTIONS', 'MONTHLY']],
        body: dedBody,
        theme: 'plain',
        tableWidth: cardW,
        margin: { left: rightCardX },
        headStyles: {
            fillColor: [241, 245, 249],
            textColor: [51, 65, 85],
            fontStyle: 'bold',
            fontSize: 8.0,
            cellPadding: { top: 2.0, bottom: 2.0, left: 4, right: 4 }
        },
        bodyStyles: {
            fillColor: [255, 255, 255],
            fontSize: 7.5,
            textColor: [51, 65, 85],
            cellPadding: { top: 1.2, bottom: 1.2, left: 4, right: 4 }
        },
        columnStyles: {
            0: { cellWidth: 57, halign: 'left' },
            1: { cellWidth: 34, halign: 'right' }
        },
        willDrawCell: (hookData) => {
            if (hookData.section === 'head' && hookData.column.index === 0) {
                doc.setFillColor(241, 245, 249);
                doc.roundedRect(rightCardX, hookData.cell.y, cardW, hookData.cell.height, cardRadius, cardRadius, 'F');
                doc.rect(rightCardX, hookData.cell.y + (hookData.cell.height / 2), cardW, hookData.cell.height / 2, 'F');
            } else if (hookData.section === 'body' && hookData.row.index === dedBody.length - 1 && hookData.column.index === 0) {
                doc.setFillColor(241, 245, 249);
                doc.roundedRect(rightCardX, hookData.cell.y, cardW, hookData.cell.height, cardRadius, cardRadius, 'F');
                doc.rect(rightCardX, hookData.cell.y, cardW, hookData.cell.height / 2, 'F');
            }
        },
        didDrawCell: (hookData) => {
            if (hookData.section === 'head' && hookData.column.index === 0) {
                drawDeductionsIcon(doc, hookData.cell.x + 4.5, hookData.cell.y + (hookData.cell.height / 2), [51, 65, 85]);
            }
        },
        didParseCell: (cellData) => {
            if (cellData.section === 'head' && cellData.column.index === 0) {
                cellData.cell.styles.cellPadding = { top: 2.0, bottom: 2.0, left: 9.5, right: 4 };
            }
            if (cellData.section === 'head' && cellData.column.index === 1) {
                cellData.cell.styles.halign = 'right';
            }
            if (cellData.row.index === dedBody.length - 1) {
                cellData.cell.styles.fillColor = [241, 245, 249];
                cellData.cell.styles.textColor = [30, 41, 59];
                cellData.cell.styles.fontStyle = 'bold';
                cellData.cell.styles.fontSize = 8.5;
            }
        }
    });
    const dedFinalY = (doc as any).lastAutoTable?.finalY || (tableStartY + 35);

    let currentY = Math.max(earnFinalY, dedFinalY) + 2.5;

    // 4C. Separate Overtime Amount Strip (shown on all payslips, outside Earnings)
    const otStripH = 6.5;
    if (isOtAssigned) {
        doc.setFillColor(239, 246, 255);
    } else {
        doc.setFillColor(CARD_BG_LIGHT[0], CARD_BG_LIGHT[1], CARD_BG_LIGHT[2]);
    }
    doc.rect(leftMargin, currentY, contentWidth, otStripH, 'F');

    doc.setFillColor(isOtAssigned ? VIBRANT_BLUE[0] : 156, isOtAssigned ? VIBRANT_BLUE[1] : 163, isOtAssigned ? VIBRANT_BLUE[2] : 175);
    doc.circle(leftMargin + 4.5, currentY + 3.25, 0.9, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(TEXT_DARK[0], TEXT_DARK[1], TEXT_DARK[2]);
    doc.text('Overtime Amount', leftMargin + 7.5, currentY + 4.2);
    const otLabelEndX = leftMargin + 7.5 + doc.getTextWidth('Overtime Amount') + 2.5;

    const otSubtitle = !isOtAssigned
        ? 'OT Not Assigned to this Employee'
        : !otIncluded
            ? 'Overtime excluded from calculation'
            : `${formatHoursToHM(otHrsVal)}${otRateVal > 0 ? ` @ Rs. ${otRateVal}/hr` : ''}`;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.0);
    doc.setTextColor(TEXT_MUTED[0], TEXT_MUTED[1], TEXT_MUTED[2]);
    doc.text(`(${otSubtitle})`, otLabelEndX, currentY + 4.2);

    if (!isOtAssigned) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.2);
        doc.setTextColor(TEXT_MUTED[0], TEXT_MUTED[1], TEXT_MUTED[2]);
        doc.text('Not Assigned', rightMargin - 4, currentY + 4.2, { align: 'right' });
    } else {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.0);
        doc.setTextColor(VIBRANT_BLUE[0], VIBRANT_BLUE[1], VIBRANT_BLUE[2]);
        doc.text(`+ Rs. ${formatCurrencyRupee(otAmountVal)}`, rightMargin - 4, currentY + 4.3, { align: 'right' });
    }

    currentY += otStripH + 2.5;

    // 5. Employer Contributions Strip (PF & ESI Employer)
    const pfEmployer = safeNum(data.pr_pf_employer);
    const esiEmployer = safeNum(data.pr_esi_employer);
    const contribH = 6.5;

    doc.setFillColor(CARD_BG_LIGHT[0], CARD_BG_LIGHT[1], CARD_BG_LIGHT[2]);
    doc.rect(leftMargin, currentY, contentWidth, contribH, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(TEXT_DARK[0], TEXT_DARK[1], TEXT_DARK[2]);
    doc.text('Employer Contributions:', leftMargin + 4, currentY + 4.2);

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(TEXT_DARK[0], TEXT_DARK[1], TEXT_DARK[2]);
    doc.text(`PF (Employer): Rs. ${formatCurrencyRupee(pfEmployer)}`, leftMargin + 48, currentY + 4.2);
    doc.setTextColor(BORDER_COLOR[0], BORDER_COLOR[1], BORDER_COLOR[2]);
    doc.text('|', leftMargin + 90, currentY + 4.2);
    doc.setTextColor(TEXT_DARK[0], TEXT_DARK[1], TEXT_DARK[2]);
    doc.text(`ESI (Employer): Rs. ${formatCurrencyRupee(esiEmployer)}`, leftMargin + 95, currentY + 4.2);
    doc.setTextColor(BORDER_COLOR[0], BORDER_COLOR[1], BORDER_COLOR[2]);
    doc.text('|', leftMargin + 137, currentY + 4.2);
    doc.setTextColor(TEXT_DARK[0], TEXT_DARK[1], TEXT_DARK[2]);
    doc.text(`Standard CTC: Rs. ${ctcStr}`, leftMargin + 142, currentY + 4.2);

    currentY += contribH + 3.0;

    // 6. Total Net Payable Banner (Redesigned per mockup)
    const footerH = 14.0;
    doc.setFillColor(CARD_BG_LIGHT[0], CARD_BG_LIGHT[1], CARD_BG_LIGHT[2]);
    doc.rect(leftMargin, currentY, contentWidth, footerH, 'F');

    // Left Section: Wallet Icon + "Total Net Payable" + Subtext
    drawWalletIcon(doc, leftMargin + 8.5, currentY + 7.0, VIBRANT_BLUE);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(TEXT_DARK[0], TEXT_DARK[1], TEXT_DARK[2]);
    doc.text('Total Net Payable', leftMargin + 15, currentY + 5.8);

    // Subtext under "Total Net Payable"
    let calcNote = `Based on ${presentDays} present days out of ${totalWorkingDays || 30} days`;
    if (isHourly && totalWorkHours > 0) {
        calcNote = `${totalWorkHours} regular work hours @ Rs. ${hourlyRate > 0 ? hourlyRate.toFixed(2) : '60.00'}/hr`;
    }
    if (isOtAssigned && (data as any).includeOT !== false && safeNum(data.pr_ot_hours) > 0) {
        calcNote = `Based on ${presentDays} present days (incl. ${formatHoursToHM(safeNum(data.pr_ot_hours))} OT)`;
    }

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(TEXT_MUTED[0], TEXT_MUTED[1], TEXT_MUTED[2]);
    doc.text(calcNote, leftMargin + 15, currentY + 10.0);

    // Center Section: Royal Blue Capsule Pill with Net Amount
    const pillW = 44;
    const pillH = 8.5;
    const pillX = leftMargin + 72;
    const pillY = currentY + 2.75;

    doc.setFillColor(255, 237, 213);
    doc.rect(pillX, pillY, pillW, pillH, 'F');

    const netFormatted = 'Rs. ' + formatCurrencyRupee(netSalaryVal);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(154, 52, 18);
    doc.text(netFormatted, pillX + (pillW / 2), pillY + 5.8, { align: 'center' });

    // Right Section: Amount in Words
    const netWords = numberToWords(netSalaryVal).replace(/ Only$/i, '').trim();
    const formattedWords = `(Indian Rupees ${netWords || 'Zero'} Only)`;

    doc.setFont('helvetica', 'italic');
    let wordsFontSize = 7.2;
    doc.setFontSize(wordsFontSize);
    doc.setTextColor(TEXT_DARK[0], TEXT_DARK[1], TEXT_DARK[2]);

    const wordsStartX = pillX + pillW + 6;
    const maxWordsW = rightMargin - wordsStartX - 3;
    const wordsLines = doc.splitTextToSize(formattedWords, maxWordsW);
    const wordsY = wordsLines.length > 1 ? currentY + 5.5 : currentY + 7.5;
    doc.text(wordsLines.slice(0, 2), wordsStartX, wordsY);
}

/**
 * Generate PDF report for dynamic N months half-page payslips (2 payslips per page)
 */
export function generateThreeMonthsPayslipPDF(payrolls: PayrollData[]): jsPDF {
    const doc = new jsPDF('p', 'mm', 'a4');
    const pageWidth = doc.internal.pageSize.getWidth();

    payrolls.forEach((data, index) => {
        if (data.pr_payslip_format === 2) {
            if (index > 0) doc.addPage();
            renderFormat2Payslip(doc, data);
        } else {
            // Add new page every 2 payslips (index 2, 4, 6...)
            if (index > 0 && index % 2 === 0) {
                doc.addPage();
            }

            // Half page positioning:
            // Even index (0, 2, 4...): Top half of page (startY = 4)
            // Odd index (1, 3, 5...): Bottom half of page (startY = 151)
            const isBottomHalf = (index % 2 === 1);
            const startY = isBottomHalf ? 151 : 4;

            renderSingleHalfPagePayslip(doc, data, startY);

            // Draw horizontal divider line between top and bottom half when page has 2 items
            if (!isBottomHalf && index < payrolls.length - 1) {
                doc.setDrawColor(BORDER_COLOR[0], BORDER_COLOR[1], BORDER_COLOR[2]);
                doc.setLineWidth(0.3);
                doc.setLineDashPattern([2, 2], 0);
                doc.line(10, 148.5, pageWidth - 10, 148.5);
                doc.setLineDashPattern([], 0);
            }
        }
    });

    return doc;
}

export function renderFormat2Payslip(doc: jsPDF, data: PayrollData): void {
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();

    // Draw outer boundary box for the entire payslip
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.3);

    // Top border box for Header
    // x: 15, y: 15, w: 180, h: 22
    doc.rect(15, 15, 180, 22);

    // Left: Company Logo (Centered vertically)
    if (data.pr_logo_url) {
        try {
            doc.addImage(data.pr_logo_url, 'JPEG', 25, 17, 18, 18);
        } catch (e) {
            console.error('Error adding logo to Format 2:', e);
        }
    }

    // Center/Right: Company Name "SRI RAM TOOLS"
    doc.setFontSize(18);
    doc.setFont('helvetica', 'bold');
    doc.text(data.pr_company_name ? data.pr_company_name.toUpperCase() : 'SRI RAM TOOLS', 115, 29, { align: 'center' });

    // Employee details grid starting at y: 37, width 180
    // Rows: 7 rows of height 7 = 49 total height (ends at 86)
    const gridY = 37;
    const rowHeight = 7;

    // Draw cells
    for (let i = 0; i < 7; i++) {
        doc.rect(15, gridY + i * rowHeight, 180, rowHeight);
    }
    // Vertical line dividers
    doc.line(45, gridY, 45, gridY + 7 * rowHeight);
    doc.line(100, gridY, 100, gridY + 7 * rowHeight);
    doc.line(135, gridY, 135, gridY + 7 * rowHeight);

    // Helper to write text inside a cell
    const writeCell = (row: number, col: 1 | 2 | 3 | 4, text: string, isBold = false) => {
        doc.setFont('helvetica', isBold ? 'bold' : 'normal');
        doc.setFontSize(8.5);
        const y = gridY + row * rowHeight + 5;
        let x = 17;
        if (col === 2) x = 47;
        if (col === 3) x = 102;
        if (col === 4) x = 137;
        doc.text(text, x, y);
    };

    const dojFormatted = data.pr_date_of_joining ? new Date(data.pr_date_of_joining).toLocaleDateString('en-IN') : '-';

    writeCell(0, 1, 'Emp ID', true);
    writeCell(0, 2, String(data.raw_employee_id || data.pr_employee_id));
    writeCell(0, 3, 'Employee Name', true);
    writeCell(0, 4, (cleanEmpName(data.pr_first_name, data.pr_middle_name, data.pr_last_name) || '-').toUpperCase());

    writeCell(1, 1, 'PAYDAYS', true);
    writeCell(1, 2, String(data.pr_present_days));
    writeCell(1, 3, 'Department', true);
    writeCell(1, 4, (data.pr_department_name || '-').toUpperCase());

    writeCell(2, 1, 'Designation', true);
    writeCell(2, 2, (data.pr_designation_name || '-').toUpperCase());
    writeCell(2, 3, 'Location', true);
    writeCell(2, 4, (data.pr_company_city || '-').toUpperCase());

    writeCell(3, 1, 'A/c No', true);
    writeCell(3, 2, String((data as any).employee_account_number || '-'));
    writeCell(3, 3, 'DOB', true);
    writeCell(3, 4, (data as any).pr_dob ? new Date((data as any).pr_dob).toLocaleDateString('en-IN') : '-');

    writeCell(4, 1, 'IFSC', true);
    writeCell(4, 2, String((data as any).employee_ifsc_code || '-').toUpperCase());
    writeCell(4, 3, 'Mode of Pay', true);
    writeCell(4, 4, 'NEFT');

    writeCell(5, 1, 'BANK', true);
    writeCell(5, 2, String((data as any).employee_bank_name || '-').toUpperCase());
    writeCell(5, 3, 'MONTH OF SALARY', true);
    writeCell(5, 4, formatMonth(data.pr_payroll_month).toUpperCase());

    writeCell(6, 1, 'UAN', true);
    writeCell(6, 2, String((data as any).pr_pf_uan_number || '-'));
    writeCell(6, 3, 'ESI', true);
    writeCell(6, 4, String((data as any).pr_esi_number || '-'));

    // Earnings & Deductions Table
    // Starts at y: 86
    const tableY = 86;
    doc.rect(15, tableY, 180, 7); // Headers row

    // Headers text
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('EARNINGS', 37.5, tableY + 5, { align: 'center' });
    doc.text('RATE', 75, tableY + 5, { align: 'center' });
    doc.text('AMOUNT', 107.5, tableY + 5, { align: 'center' });
    doc.text('DEDUCTIONS', 147.5, tableY + 5, { align: 'center' });
    doc.text('AMOUNT', 182.5, tableY + 5, { align: 'center' });

    // Rows (keep current Earnings structure; keep Deduction grid neat like Format 2 mockup)
    const hasComponentsT2 = (data as any).pr_has_components_division !== 0 &&
        (data as any).pr_has_components_division !== '0' &&
        (data as any).hasComponentsDivision !== false;

    const usesFixedEarningsT2 = (data as any).fixed_basic_salary !== undefined;
    const dispBasicT2 = safeNum((data as any).fixed_basic_salary ?? data.pr_basic_salary);
    const dispHraT2 = safeNum((data as any).fixed_hra ?? data.pr_hra);
    const dispConvT2 = safeNum((data as any).fixed_conveyance ?? ((data as any).pr_conveyance !== undefined ? (data as any).pr_conveyance : data.pr_da));
    const dispMedT2 = safeNum((data as any).fixed_medical ?? ((data as any).pr_medical !== undefined ? (data as any).pr_medical : data.pr_lta));
    const dispSpecT2 = safeNum((data as any).fixed_special_allowance ?? data.pr_special_allowance);
    const dispBonusT2 = safeNum((data as any).fixed_bonus ?? data.pr_bonus);
    const dispLopDedT2 = usesFixedEarningsT2 ? safeNum((data as any).effective_lop_deduction ?? (data as any).pr_lop_deduction) : 0;

    const earnItems: [string, number][] = [];
    if (dispBasicT2 > 0) earnItems.push(['BASIC', dispBasicT2]);
    if (hasComponentsT2) {
        if (dispConvT2 > 0) earnItems.push(['CONVEYANCE', dispConvT2]);
        if (dispHraT2 > 0) earnItems.push(['HRA', dispHraT2]);
        if (dispMedT2 > 0) earnItems.push(['MEDICAL', dispMedT2]);
        if (dispSpecT2 > 0) earnItems.push(['SPL ALLOW', dispSpecT2]);
        if (dispBonusT2 > 0) earnItems.push(['BONUS', dispBonusT2]);
    }
    const isOtAssignedT2 = (data as any).is_ot_assigned !== undefined
        ? Boolean((data as any).is_ot_assigned)
        : ((data as any).pr_ot_applicable === 'YES');
    const otIncludedT2 = (data as any).includeOT !== false;
    const otAmountT2 = (isOtAssignedT2 && otIncludedT2) ? safeNum(data.pr_ot_amount) : 0;
    if (data.pr_incentive_amount && data.pr_incentive_amount > 0) earnItems.push(['INCENTIVE', data.pr_incentive_amount]);
    if ((data as any).includeAdvanceGiven !== false && data.pr_advance_payment && data.pr_advance_payment > 0) earnItems.push(['ADVANCE GIVEN', data.pr_advance_payment]);

    const dedItems: [string, number][] = [];
    if (hasComponentsT2) {
        dedItems.push(['PF', safeNum(data.pr_pf_employee)]);
        dedItems.push(['ESI', safeNum(data.pr_esi_employee)]);
        if (data.pr_professional_tax && data.pr_professional_tax > 0) dedItems.push(['PROF TAX', safeNum(data.pr_professional_tax)]);
        if (data.pr_income_tax && data.pr_income_tax > 0) dedItems.push(['INCOME TAX', safeNum(data.pr_income_tax)]);
    }
    dedItems.push(['ADVANCE', (data as any).includeAdvanceDeduction !== false ? safeNum(data.pr_advance_deduction) : 0]);
    dedItems.push(['LOP / ABSENT', dispLopDedT2]);
    if ((data as any).includeAdvanceDeduction !== false && data.pr_mess_fees && data.pr_mess_fees > 0) dedItems.push(['MESS FEES', safeNum(data.pr_mess_fees)]);
    if (data.pr_custom_deduction_amount && data.pr_custom_deduction_amount > 0) dedItems.push(['CUSTOM DED', safeNum(data.pr_custom_deduction_amount)]);

    const grossSalaryVal = earnItems.reduce((acc, item) => acc + item[1], 0);
    const totalDeductionsVal = dedItems.reduce((acc, item) => acc + item[1], 0);
    const netSalaryVal = applyNetPayableRounding(Math.max(0, grossSalaryVal - totalDeductionsVal + otAmountT2), (data as any).pr_net_payable_rounding);

    const maxRows = Math.max(5, earnItems.length, dedItems.length);
    const tableBodyEndY = tableY + 7 + maxRows * 7;

    // Draw column dividers cleanly for header + body rows
    doc.line(60, tableY, 60, tableBodyEndY);   // EARNINGS / RATE
    doc.line(90, tableY, 90, tableBodyEndY);   // RATE / AMOUNT
    doc.line(125, tableY, 125, tableBodyEndY); // AMOUNT / DEDUCTIONS
    doc.line(170, tableY, 170, tableBodyEndY); // DEDUCTIONS / AMOUNT

    // Draw row boxes
    for (let i = 0; i < maxRows; i++) {
        doc.rect(15, tableY + 7 + i * 7, 180, 7);
    }

    const formatNumber = (val: number) => val > 0 ? val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '0.00';

    for (let i = 0; i < maxRows; i++) {
        const y = tableY + 7 + i * 7 + 5;
        const earn = earnItems[i];
        const ded = dedItems[i];

        if (earn) {
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8.2);
            doc.text(earn[0], 37.5, y, { align: 'center' });
            doc.text(formatNumber(earn[1]), 75, y, { align: 'center' });     // Rate
            doc.text(formatNumber(earn[1]), 107.5, y, { align: 'center' });  // Amount
        }
        if (ded) {
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8.2);
            doc.text(ded[0], 147.5, y, { align: 'center' });
            doc.text(formatNumber(ded[1]), 182.5, y, { align: 'center' });   // Amount
        }
    }

    // Total row
    const totalY = tableBodyEndY;
    doc.rect(15, totalY, 180, 7);
    doc.line(60, totalY, 60, totalY + 7);
    doc.line(90, totalY, 90, totalY + 7);
    doc.line(125, totalY, 125, totalY + 7);
    doc.line(170, totalY, 170, totalY + 7);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('Total', 37.5, totalY + 5, { align: 'center' });
    doc.text(formatNumber(grossSalaryVal), 75, totalY + 5, { align: 'center' });
    doc.text(formatNumber(grossSalaryVal), 107.5, totalY + 5, { align: 'center' });

    doc.text('TOTAL', 147.5, totalY + 5, { align: 'center' });
    doc.text(formatNumber(totalDeductionsVal), 182.5, totalY + 5, { align: 'center' });

    // Net Pay row (with column dividers + Overtime shown cleanly on right side)
    const netPayY = totalY + 7;
    doc.rect(15, netPayY, 180, 7);
    doc.line(60, netPayY, 60, netPayY + 7);
    doc.line(125, netPayY, 125, netPayY + 7);
    doc.line(170, netPayY, 170, netPayY + 7);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('Net Pay', 37.5, netPayY + 5, { align: 'center' });
    doc.text(formatNumber(netSalaryVal), 92.5, netPayY + 5, { align: 'center' });

    if (!isOtAssignedT2) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.0);
        doc.text('OVERTIME', 147.5, netPayY + 5, { align: 'center' });
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.text('Not Assigned', 182.5, netPayY + 5, { align: 'center' });
    } else if (!otIncludedT2) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.0);
        doc.text('OVERTIME', 147.5, netPayY + 5, { align: 'center' });
        doc.setFont('helvetica', 'normal');
        doc.text('0.00', 182.5, netPayY + 5, { align: 'center' });
    } else {
        const otHrsT2 = safeNum(data.pr_ot_hours);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.0);
        doc.text(`OT (${formatHoursToHM(otHrsT2)})`, 147.5, netPayY + 5, { align: 'center' });
        doc.text(`+ ${formatNumber(otAmountT2)}`, 182.5, netPayY + 5, { align: 'center' });
    }

    // In Words and Signature row (Signature box split into blank sign area + bottom label)
    const wordsY = netPayY + 7;
    const wordsH = 14;
    doc.rect(15, wordsY, 180, wordsH);
    doc.line(150, wordsY, 150, wordsY + wordsH); // Divide Words & Signature
    doc.line(150, wordsY + 8, 195, wordsY + 8);  // Signature top sign space / bottom label

    const netWords = numberToWords(netSalaryVal).trim().toUpperCase();
    const cleanWords = netWords.endsWith(' RUPEES ONLY')
        ? netWords.replace(' RUPEES ONLY', ' RUPEES ONLY/-')
        : `${netWords} ONLY/-`;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    const wrappedWords = doc.splitTextToSize(`In Words:   (${cleanWords})`, 129);
    const wordsStartY = wrappedWords.length > 1 ? wordsY + 6 : wordsY + 8.5;
    doc.text(wrappedWords.slice(0, 2), 82.5, wordsStartY, { align: 'center' });

    doc.setFontSize(8.5);
    doc.text('Signature', 172.5, wordsY + 12.2, { align: 'center' });

    // Clean spacer strip matching reference mockup
    const spacerY = wordsY + wordsH;
    doc.rect(15, spacerY, 180, 6);

    // Bottom box for Advance details & Leave days
    const advY = spacerY + 6;
    doc.rect(15, advY, 180, 18);
    // Draw columns
    doc.line(48, advY, 48, advY + 18);
    doc.line(78, advY, 78, advY + 18);
    doc.line(102, advY, 102, advY + 18);
    doc.line(120, advY, 120, advY + 18);
    doc.line(165, advY, 165, advY + 18);

    // Headers (height 8 for Advance cols, 10 for Leave Days header like reference)
    doc.line(15, advY + 8, 165, advY + 8);
    doc.line(165, advY + 10, 195, advY + 10);

    // Advance Headers text
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('OLD Advance', 31.5, advY + 5.2, { align: 'center' });
    doc.text('Taken', 63, advY + 5.2, { align: 'center' });
    doc.text('Total', 90, advY + 5.2, { align: 'center' });
    doc.text('Debit', 111, advY + 5.2, { align: 'center' });
    doc.text('closing', 142.5, advY + 3, { align: 'center' });
    doc.text('balance', 142.5, advY + 5.3, { align: 'center' });
    doc.text('amount', 142.5, advY + 7.5, { align: 'center' });

    doc.text('Leave Days', 180, advY + 6.5, { align: 'center' });

    // Advance Values
    const oldAdvVal = (data as any).pr_old_advance || 0;
    const takenVal = (data as any).pr_raw_advance_payment !== undefined ? (data as any).pr_raw_advance_payment : (data.pr_advance_payment || 0);
    const totalVal = oldAdvVal + takenVal;
    const debitVal = (data as any).pr_raw_advance_deduction !== undefined ? (data as any).pr_raw_advance_deduction : (data.pr_advance_deduction || 0);
    const closingVal = Math.max(0, totalVal - debitVal);

    doc.setFont('helvetica', 'normal');
    doc.text(formatNumber(oldAdvVal), 31.5, advY + 14.5, { align: 'center' });
    doc.text(formatNumber(takenVal), 63, advY + 14.5, { align: 'center' });
    doc.text(formatNumber(totalVal), 90, advY + 14.5, { align: 'center' });
    doc.text(formatNumber(debitVal), 111, advY + 14.5, { align: 'center' });
    doc.text(formatNumber(closingVal), 142.5, advY + 14.5, { align: 'center' });

    doc.setFont('helvetica', 'bold');
    doc.text(String(data.pr_lop_days || 0), 180, advY + 15.2, { align: 'center' });

    // Footer Box
    const footerY = advY + 18;
    doc.rect(15, footerY, 180, 8);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('THIS IS COMPUTER GENERATED PAYSLIP SIGNATURE IS NOT REQUIRE', 105, footerY + 5.2, { align: 'center' });
}

