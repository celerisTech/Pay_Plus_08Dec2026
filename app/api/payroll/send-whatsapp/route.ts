import { NextRequest, NextResponse } from 'next/server';
import { getPayrollHistory, getPayrollDetails, getCompanyPhone } from '@/lib/db-payroll';
import { generatePayrollPDF } from '@/lib/pdf-payroll';
import { sendWhatsAppGeneralAlert } from '@/lib/msg91-whatsapp';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import { applyNetPayableRounding } from '@/lib/payroll-calculator';
import { verifyAuth, checkPermission } from '../../utils/auth';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
      return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }
    const canSend =
      (await checkPermission(user, 'PAYROLL', 'create')) ||
      (await checkPermission(user, 'CONSOLIDATED_SALARY_SLIP', 'view')) ||
      (await checkPermission(user, 'REPORTS', 'view'));
    if (!canSend) {
      return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
    }
    const body = await request.json();
    const { employeeIds, month, companyId, departmentId, includeOT = true, includeAdvanceGiven = true, includeAdvanceDeduction = true } = body;

    if (!month) {
      return NextResponse.json(
        { success: false, message: 'Month parameter (YYYY-MM) is required' },
        { status: 400 }
      );
    }

    // 1. Fetch payroll records for the specified month
    const records = await getPayrollHistory(
      undefined,
      month,
      companyId ? parseInt(companyId) : undefined,
      departmentId ? parseInt(departmentId) : undefined
    );

    if (!records || records.length === 0) {
      return NextResponse.json(
        { success: false, message: 'No payroll records found for the specified month' },
        { status: 404 }
      );
    }

    // 2. Filter records if specific employeeIds are requested
    let targetRecords = records;
    if (employeeIds && Array.isArray(employeeIds) && employeeIds.length > 0) {
      const empSet = new Set(employeeIds.map((id: any) => String(id)));
      targetRecords = records.filter((r) => empSet.has(String(r.pr_employee_id)));
    }

    if (!targetRecords || targetRecords.length === 0) {
      return NextResponse.json({
        success: true,
        message: 'No matching employee payroll records found to send WhatsApp messages',
        sentCount: 0,
        skippedCount: 0,
        failedCount: 0,
        results: [],
      });
    }

    const adjustPayrollData = (p: any) => {
      p.includeOT = includeOT;
      p.includeAdvanceGiven = includeAdvanceGiven;
      p.includeAdvanceDeduction = includeAdvanceDeduction;

      if (!includeOT) {
        p.pr_ot_amount = 0;
        p.pr_ot_hours = 0;
      }
      if (!includeAdvanceGiven) {
        p.pr_advance_payment = 0;
        p.pr_advance_payment_amount = 0;
      }
      if (!includeAdvanceDeduction) {
        p.pr_advance_deduction = 0;
        p.pr_mess_fees = 0;
      }

      const conv = (p.pr_conveyance !== undefined && p.pr_conveyance !== null && !isNaN(Number(p.pr_conveyance)))
          ? Number(p.pr_conveyance)
          : (Number(p.pr_da) || 0);

      const med = (p.pr_medical !== undefined && p.pr_medical !== null && !isNaN(Number(p.pr_medical)))
          ? Number(p.pr_medical)
          : (Number(p.pr_lta) || 0);

      p.pr_conveyance = conv;
      p.pr_medical = med;
      
      p.pr_gross_salary = 
          (Number(p.pr_basic_salary) || 0) + 
          (Number(p.pr_hra) || 0) + 
          conv + 
          med + 
          (Number(p.pr_special_allowance) || 0) + 
          (Number(p.pr_bonus) || 0) + 
          (Number(p.pr_ot_amount) || 0) + 
          (Number(p.pr_incentive_amount) || 0) + 
          (Number(p.pr_advance_payment) || 0);

      p.pr_total_deductions = 
          (Number(p.pr_pf_employee) || 0) + 
          (Number(p.pr_esi_employee) || 0) + 
          (Number(p.pr_professional_tax) || 0) + 
          (Number(p.pr_income_tax) || 0) + 
          (Number(p.pr_custom_deduction_amount) || 0) + 
          (Number(p.pr_advance_deduction) || 0) + 
          (Number(p.pr_mess_fees) || 0);

      p.pr_net_salary = applyNetPayableRounding(
          Math.max(0, p.pr_gross_salary - p.pr_total_deductions),
          p.pr_net_payable_rounding
      );
    };

    targetRecords.forEach(adjustPayrollData);

    let sentCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const results: Array<{ employeeId: number; name: string; phone?: string; status: 'SENT' | 'SKIPPED' | 'FAILED'; error?: string }> = [];

    // 3. Dispatch WhatsApp Salary Slips employee by employee
    for (const record of targetRecords) {
      const empName = formatEmployeeName(record.pr_first_name, record.pr_middle_name, record.pr_last_name) || 'Employee';
      const rawPhone = record.pr_phone || record.phone || '';

      if (!rawPhone || String(rawPhone).trim() === '') {
        results.push({
          employeeId: record.pr_employee_id,
          name: empName,
          status: 'SKIPPED',
          error: 'No phone number configured in employee profile',
        });
        skippedCount++;
        continue;
      }

      const empId = record.pr_employee_id;
      const grossSal = Math.round(record.pr_gross_salary || 0);
      const deductions = Math.round(record.pr_total_deductions || 0);
      const netSal = Math.round(record.pr_net_salary || 0);
      const ctcMonthly = Math.round(record.pr_ctc_monthly || grossSal);
      const presentDays = record.pr_present_days || 0;
      const workingDays = record.pr_total_working_days || 0;
      const lopDays = record.pr_lop_days || 0;
      const halfDays = record.pr_half_days || 0;
      const paidLeaves = record.pr_paid_leave_days || 0;
      const weekOffs = record.pr_week_off_days || 0;
      const otHours = record.pr_ot_hours || 0;
      const incentiveAmt = record.pr_incentive_amount || 0;
      const customDeductAmt = record.pr_custom_deduction_amount || 0;
      const splitAmt = record.pr_split_amount || 0;

      const payrollType = record.pr_payroll_type || (month.includes(' to ') ? 'WEEKLY' : 'MONTHLY');
      const noticeTitle = `Salary Slip (${payrollType}) for ${month} generated.`;

      const attendanceDetailStr = `Days: ${presentDays}/${workingDays} (Half: ${halfDays}, Leave: ${paidLeaves}${weekOffs > 0 ? `, WO: ${weekOffs}` : ''}, LOP: ${lopDays}, OT: ${otHours}h)`;
      const extraDetailStr = [
        incentiveAmt > 0 ? `Incentive: Rs.${incentiveAmt}` : '',
        customDeductAmt > 0 ? `Custom Deduct: Rs.${customDeductAmt}` : '',
        splitAmt > 0 ? `Bank: Rs.${Math.round(netSal - splitAmt)}, Cash: Rs.${splitAmt}` : ''
      ].filter(Boolean).join(' | ');

      const detailsBlock = `Emp ID: ${empId} | Type: ${payrollType} | ${attendanceDetailStr} | Gross: Rs. ${grossSal.toLocaleString('en-IN')} | Deductions: Rs. ${deductions.toLocaleString('en-IN')} | Net Pay: Rs. ${netSal.toLocaleString('en-IN')}${extraDetailStr ? ' | ' + extraDetailStr : ''} | CTC: Rs. ${ctcMonthly.toLocaleString('en-IN')}`;

      const safeEmpName = empName.replace(/[^a-zA-Z0-9]/g, '_');
      const filename = `Salary_Slip_${empId}_${safeEmpName}_${month}.pdf`;

      // Determine PDF URL: Default fallback or direct upload
      const host = request.headers.get('host') || 'localhost:3000';
      const protocol = request.headers.get('x-forwarded-proto') || 'http';
      let baseUrl = process.env.PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || `${protocol}://${host}`;
      let docMediaUrl = `${baseUrl}/api/payroll/report/${empId}?month=${month}&type=single&includeOT=${includeOT}&includeAdvanceGiven=${includeAdvanceGiven}&includeAdvanceDeduction=${includeAdvanceDeduction}`;

      // If running locally or on dev environment, generate and upload real PDF to direct raw HTTPS file storage so Meta WhatsApp gets the actual PDF
      if (baseUrl.includes('localhost') || baseUrl.includes('127.0.0.1') || baseUrl.includes('loca.lt') || !process.env.PUBLIC_BASE_URL) {
        try {
          const fullData = await getPayrollDetails(empId, month);
          if (fullData) {
            adjustPayrollData(fullData);
            const pdfDoc = generatePayrollPDF(fullData);
            const pdfBuffer = Buffer.from(pdfDoc.output('arraybuffer'));
            
            const customUploadUrl = process.env.PAYPLUS_PDF_UPLOAD_URL?.trim();
            if (customUploadUrl) {
              const form = new FormData();
              form.append('file', new Blob([pdfBuffer], { type: 'application/pdf' }), filename);
              form.append('companyId', String(record.pr_company_id || companyId || 'default'));
              const uploadRes = await fetch(customUploadUrl, {
                method: 'POST',
                body: form,
              });
              const uploadText = await uploadRes.text();
              let uploadJson: any = null;
              try {
                uploadJson = JSON.parse(uploadText);
              } catch {
                uploadJson = null;
              }
              if (uploadRes.ok && uploadJson?.url && String(uploadJson.url).startsWith('http')) {
                docMediaUrl = String(uploadJson.url);
              } else {
                console.error('PAYPLUS_PDF_UPLOAD_URL failed:', {
                  url: customUploadUrl,
                  status: uploadRes.status,
                  response: uploadText.slice(0, 500),
                });
              }
            } else {
              const form = new FormData();
              form.append('reqtype', 'fileupload');
              form.append('fileToUpload', new Blob([pdfBuffer], { type: 'application/pdf' }), filename);

              const uploadRes = await fetch('https://catbox.moe/user/api.php', {
                method: 'POST',
                body: form,
              });
              const directUrl = (await uploadRes.text()).trim();
              if (directUrl.startsWith('http')) {
                docMediaUrl = directUrl;
              }
            }
          }
        } catch (pdfErr: any) {
          console.error('Error generating/uploading real PDF for WhatsApp:', pdfErr?.message || pdfErr);
        }
      }

      let fullCompanyPhone = record.company_phone || record.pr_phone;
      if (!fullCompanyPhone) {
        fullCompanyPhone = await getCompanyPhone();
      }

      try {
        console.log('Sending WhatsApp Salary Slip:', { empId, rawPhone, docMediaUrl });
        const res = await sendWhatsAppGeneralAlert({
          toMobileNumber: rawPhone,
          name: empName,
          notice: noticeTitle,
          details: detailsBlock,
          contactNumber: fullCompanyPhone,
          documentUrl: docMediaUrl,
          documentFilename: filename,
          sendAsNativeDocument: true,
        });
        console.log('MSG91 WhatsApp Response:', res);

        if (res.success) {
          results.push({
            employeeId: record.pr_employee_id,
            name: empName,
            phone: rawPhone,
            status: 'SENT',
          });
          sentCount++;
        } else {
          results.push({
            employeeId: record.pr_employee_id,
            name: empName,
            phone: rawPhone,
            status: 'FAILED',
            error: res.error || 'Failed to dispatch WhatsApp message',
          });
          failedCount++;
        }
      } catch (err: any) {
        results.push({
          employeeId: record.pr_employee_id,
          name: empName,
          phone: rawPhone,
          status: 'FAILED',
          error: err.message || 'Error sending WhatsApp alert',
        });
        failedCount++;
      }
    }

    return NextResponse.json({
      success: true,
      message: `WhatsApp salary slips processed: ${sentCount} sent, ${skippedCount} skipped, ${failedCount} failed.`,
      summary: {
        total: targetRecords.length,
        sent: sentCount,
        skipped: skippedCount,
        failed: failedCount,
      },
      results,
    });
  } catch (error: any) {
    console.error('Error sending WhatsApp salary slips:', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Internal server error' },
      { status: 500 }
    );
  }
}
