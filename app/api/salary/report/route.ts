import { NextRequest, NextResponse } from 'next/server';
import { getSalaryStructureReport } from '@/lib/db-salary';
import * as XLSX from 'xlsx-js-style';
import { format } from 'date-fns';
import { verifyAuth, checkPermission } from '../../utils/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canView =
            (await checkPermission(user, 'SALARY_STRUCTURE', 'view')) ||
            (await checkPermission(user, 'REPORTS', 'view')) ||
            (await checkPermission(user, 'PAYROLL', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const { searchParams } = new URL(request.url);
        const companyId = searchParams.get('companyId') || undefined;
        const departmentId = searchParams.get('departmentId') || undefined;
        const subcategoryId = searchParams.get('subcategoryId') || undefined;

        const records = await getSalaryStructureReport({ companyId, departmentId, subcategoryId });

        if (!records || records.length === 0) {
            return NextResponse.json({ success: false, message: 'No salary structure records found' }, { status: 404 });
        }

        const wsData = [];
        
        // Headers matching the current Salary Structure Calculator
        wsData.push([
            'Emp Code',
            'Employee Name',
            'Department',
            'Designation',
            'CTC (Monthly)',
            'CTC (Annual)',
            'Tax Regime',
            'Basic',
            'HRA',
            'Conveyance',
            'Medical Allowance',
            'Special Allowance',
            'Bonus',
            'Gross Salary',
            'PF (Employee)',
            'PF (Employer)',
            'ESI (Employee)',
            'ESI (Employer)',
            'PT',
            'Total Deductions',
            'Net Salary',
            'Total CTC',
            'Effective From'
        ]);

        records.forEach(emp => {
            const empName = [emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name].filter(Boolean).join(' ');
            
            // Parse decimal fields from DB to numbers
            const ctcMonthly = Number(emp.pr_ctc_monthly) || 0;
            const ctcAnnual = Number(emp.pr_ctc_annual) || (ctcMonthly * 12);
            const hasComponentsDivision = emp.pr_has_components_division !== undefined && emp.pr_has_components_division !== null 
                ? Number(emp.pr_has_components_division) 
                : 1;

            if (ctcMonthly <= 0) {
                wsData.push([
                    emp.pr_employee_code || '',
                    empName,
                    emp.pr_department_name || '',
                    emp.pr_designation_name || '',
                    0,
                    0,
                    emp.pr_tax_regime || 'NEW',
                    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                    emp.pr_effective_from ? format(new Date(emp.pr_effective_from), 'dd/MM/yyyy') : ''
                ]);
                return;
            }

            const basicPercent = Number(emp.pr_basic_percent) || 0;
            const hraPercent = Number(emp.pr_hra_percent) || 0;
            const conveyancePercent = emp.pr_conveyance_percent !== undefined && emp.pr_conveyance_percent !== null 
                ? Number(emp.pr_conveyance_percent) 
                : (emp.pr_da_percent !== undefined && emp.pr_da_percent !== null ? Number(emp.pr_da_percent) : 20);
            const medicalPercent = emp.pr_medical_percent !== undefined && emp.pr_medical_percent !== null 
                ? Number(emp.pr_medical_percent) 
                : (emp.pr_lta_percent !== undefined && emp.pr_lta_percent !== null ? Number(emp.pr_lta_percent) : 10);
            const bonusPercent = Number(emp.pr_bonus_percent) || 0;

            const pfAmount = Number(emp.pr_pf_amount) || 0;
            const pfPercent = Number(emp.pr_pf_percent) || 0;
            const esiPercent = Number(emp.pr_esi_percent) || 0;
            const ptAmount = Number(emp.pr_professional_tax) || 0;
            const esiLimit = emp.pr_esi_limit !== undefined && emp.pr_esi_limit !== null ? Number(emp.pr_esi_limit) : 21000;
            const esiEmployerPercent = emp.pr_esi_employer_percent !== undefined && emp.pr_esi_employer_percent !== null ? Number(emp.pr_esi_employer_percent) : 3.25;

            // Monthly Earnings:
            let basicMonthly = 0;
            let hraMonthly = 0;
            let conveyanceMonthly = 0;
            let medicalMonthly = 0;
            let specialAllowanceMonthly = 0;
            let bonusMonthly = 0;
            const grossSalaryMonthly = ctcMonthly;

            if (hasComponentsDivision) {
                // Basic: percentage of Gross CTC
                basicMonthly = (ctcMonthly * basicPercent) / 100;

                // HRA: percentage of Basic Salary (New structure)
                hraMonthly = (basicMonthly * hraPercent) / 100;

                // Conveyance: percentage of Basic Salary, capped at ₹1,600/month (₹19,200/year)
                const rawConveyance = (basicMonthly * conveyancePercent) / 100;
                conveyanceMonthly = Math.min(1600, rawConveyance);

                // Medical / Other Allowance: percentage of Basic Salary
                medicalMonthly = (basicMonthly * medicalPercent) / 100;

                // Bonus: percentage of Gross CTC
                bonusMonthly = (ctcMonthly * bonusPercent) / 100;

                // Special Allowance: Gross CTC - (Basic + HRA + Conveyance + Medical + Bonus) automatically
                const otherComponentsSum = basicMonthly + hraMonthly + conveyanceMonthly + medicalMonthly + bonusMonthly;
                specialAllowanceMonthly = Math.max(0, Math.round((ctcMonthly - otherComponentsSum) * 100) / 100);
            } else {
                basicMonthly = ctcMonthly;
            }

            // PF calculation
            const pfWageBaseMonthly = Math.min(basicMonthly, 15000);
            let epfEmployeeMonthly = 0;
            let epfEmployerMonthly = 0;

            const epfApplicable = pfAmount > 0 || pfPercent > 0;
            if (hasComponentsDivision && epfApplicable) {
                if (pfPercent > 0) {
                    epfEmployeeMonthly = (pfWageBaseMonthly * pfPercent) / 100;
                    epfEmployerMonthly = (pfWageBaseMonthly * pfPercent) / 100;
                } else if (pfAmount > 0) {
                    epfEmployeeMonthly = pfAmount;
                    epfEmployerMonthly = pfAmount;
                } else {
                    epfEmployeeMonthly = Math.round(pfWageBaseMonthly * 0.12);
                    epfEmployerMonthly = Math.round(pfWageBaseMonthly * 0.12);
                }
            }

            // ESI calculation
            let esiEmployeeMonthly = 0;
            let esiEmployerMonthly = 0;
            const esiApplicable = esiPercent > 0;
            if (hasComponentsDivision && esiApplicable && grossSalaryMonthly <= esiLimit) {
                esiEmployeeMonthly = (grossSalaryMonthly * (esiPercent || 0.75)) / 100;
                esiEmployerMonthly = (grossSalaryMonthly * esiEmployerPercent) / 100;
            }

            const professionalTaxMonthly = hasComponentsDivision ? ptAmount : 0;
            const totalDeductionsMonthly = epfEmployeeMonthly + esiEmployeeMonthly + professionalTaxMonthly;
            const netSalaryMonthly = Math.max(0, grossSalaryMonthly - totalDeductionsMonthly);
            const totalCtcMonthly = emp.pr_total_ctc ? Number(emp.pr_total_ctc) : (grossSalaryMonthly + epfEmployerMonthly + esiEmployerMonthly);

            const formatValue = (val: number) => val > 0 ? Math.round(val) : 0;

            wsData.push([
                emp.pr_employee_code || '',
                empName,
                emp.pr_department_name || '',
                emp.pr_designation_name || '',
                formatValue(ctcMonthly),
                formatValue(ctcAnnual),
                emp.pr_tax_regime || 'NEW',
                formatValue(basicMonthly),
                formatValue(hraMonthly),
                formatValue(conveyanceMonthly),
                formatValue(medicalMonthly),
                formatValue(specialAllowanceMonthly),
                formatValue(bonusMonthly),
                formatValue(grossSalaryMonthly),
                formatValue(epfEmployeeMonthly),
                formatValue(epfEmployerMonthly),
                formatValue(esiEmployeeMonthly),
                formatValue(esiEmployerMonthly),
                formatValue(professionalTaxMonthly),
                formatValue(totalDeductionsMonthly),
                formatValue(netSalaryMonthly),
                formatValue(totalCtcMonthly),
                emp.pr_effective_from ? format(new Date(emp.pr_effective_from), 'dd/MM/yyyy') : ''
            ]);
        });

        const ws = XLSX.utils.aoa_to_sheet(wsData);
        
        const wscols = [
            {wch: 14}, // Emp Code
            {wch: 25}, // Employee Name
            {wch: 20}, // Department
            {wch: 20}, // Designation
            {wch: 15}, // CTC Monthly
            {wch: 15}, // CTC Annual
            {wch: 12}, // Tax Regime
            {wch: 12}, // Basic
            {wch: 12}, // HRA
            {wch: 14}, // Conveyance
            {wch: 18}, // Medical Allowance
            {wch: 18}, // Special Allowance
            {wch: 12}, // Bonus
            {wch: 15}, // Gross Salary
            {wch: 15}, // PF (Employee)
            {wch: 15}, // PF (Employer)
            {wch: 15}, // ESI (Employee)
            {wch: 15}, // ESI (Employer)
            {wch: 12}, // PT
            {wch: 18}, // Total Deductions
            {wch: 15}, // Net Salary
            {wch: 15}, // Total CTC
            {wch: 15}  // Effective From
        ];
        ws['!cols'] = wscols;

        // Make headers bold
        const range = XLSX.utils.decode_range(ws['!ref'] || 'A1:W1');
        for (let C = range.s.c; C <= range.e.c; ++C) {
            const cell_address = XLSX.utils.encode_cell({c: C, r: 0});
            if (!ws[cell_address]) continue;
            if (!ws[cell_address].s) ws[cell_address].s = {};
            ws[cell_address].s.font = { bold: true };
            ws[cell_address].s.fill = { fgColor: { rgb: "EFEFEF" } };
        }

        // Apply right alignment to number cells
        for (let R = 1; R <= range.e.r; ++R) {
            for (let C = 4; C <= 21; ++C) { // Numeric columns
                if (C === 6) continue; // Tax regime is text
                const cell_address = XLSX.utils.encode_cell({c: C, r: R});
                if (!ws[cell_address]) continue;
                if (!ws[cell_address].s) ws[cell_address].s = {};
                ws[cell_address].s.alignment = { horizontal: 'right' };
            }
        }

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Salary Structures");

        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

        return new NextResponse(buf, {
            headers: {
                'Content-Disposition': 'attachment; filename="salary_structures.xlsx"',
                'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            },
        });

    } catch (error: any) {
        console.error('Export error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}
