import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { authenticatedFetch } from '@/app/utils/authHelper';
import {
  normalizeHolidayDateStr,
  findApplicableHolidayForEmployee,
  holidayStatusAndDetail,
  hasAttendancePunchTime,
  isAutoSundayWeekOffForDate,
} from '@/lib/holiday-utils';
import { getEmployeeDisplayName } from '@/lib/utils/employeeFilter';

const timeToMinutes = (timeStr: string | null | undefined): number => {
  if (!timeStr) return 0;
  const parts = timeStr.split(':');
  const hours = parseInt(parts[0], 10) || 0;
  const minutes = parseInt(parts[1], 10) || 0;
  return hours * 60 + minutes;
};

const formatTime = (timeString: string | null | undefined): string => {
  if (!timeString) return '-';
  return timeString.split(':').slice(0, 2).join(':');
};

const formatDecimalHours = (decimalHours: string | number | null | undefined): string => {
  if (decimalHours === null || decimalHours === undefined) return '-';
  const val = parseFloat(String(decimalHours));
  if (isNaN(val)) return '-';
  const totalMinutes = Math.round(val * 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${minutes}m`;
};

const loadLogoForPdf = (
  rawUrl: string
): Promise<{ dataUrl: string; width: number; height: number } | null> => {
  if (!rawUrl || typeof window === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const w = img.naturalWidth || 128;
        const h = img.naturalHeight || 128;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve({ dataUrl: canvas.toDataURL('image/png'), width: w, height: h });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = rawUrl;
  });
};

const getOverlapDays = (
  allocStartStr: string,
  allocEndStr: string,
  filterStartStr: string,
  filterEndStr: string
): number => {
  const allocStart = new Date(allocStartStr);
  const allocEnd = new Date(allocEndStr);
  const filterStart = new Date(filterStartStr);
  const filterEnd = new Date(filterEndStr);

  // Normalize dates to midnight to prevent time zone mismatch issues
  allocStart.setHours(0, 0, 0, 0);
  allocEnd.setHours(0, 0, 0, 0);
  filterStart.setHours(0, 0, 0, 0);
  filterEnd.setHours(0, 0, 0, 0);

  const overlapStart = new Date(Math.max(allocStart.getTime(), filterStart.getTime()));
  const overlapEnd = new Date(Math.min(allocEnd.getTime(), filterEnd.getTime()));

  if (overlapEnd < overlapStart) return 0;

  const diffTime = Math.abs(overlapEnd.getTime() - overlapStart.getTime());
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
  return diffDays;
};

export async function downloadCustomAttendancePDF(params: {
  companyId: string;
  startDate: string;
  endDate: string;
  employeeId?: string;
  departmentId?: string;
  subdepartmentId?: string;
  showAlert: (msg: string, type: 'success' | 'error' | 'info') => Promise<void>;
}) {
  const { companyId, startDate, endDate, employeeId, departmentId, subdepartmentId, showAlert } = params;

  try {
    // 1. Fetch Consolidated PDF Details from our API
    const qps = new URLSearchParams();
    qps.append('companyId', companyId);
    qps.append('startDate', startDate);
    qps.append('endDate', endDate);
    if (employeeId) qps.append('employeeId', employeeId);
    if (departmentId) qps.append('departmentId', departmentId);
    if (subdepartmentId) qps.append('subdepartmentId', subdepartmentId);

    const res = await authenticatedFetch(`/api/attendance/pdf-details?${qps.toString()}`);
    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.message || 'Failed to fetch report data');
    }

    const result = await res.json();
    const { company, employees, attendance, entitlements, allocations, permissions, leaveTypes, biometricPunches, holidays } = result;

    if (!employees || employees.length === 0) {
      await showAlert('No attendance records found to download', 'info');
      return;
    }

    // 2. Prepare Date Range Arrays (local date math to avoid UTC boundary shifts)
    const dates: string[] = [];
    const sNorm = normalizeHolidayDateStr(startDate);
    const eNorm = normalizeHolidayDateStr(endDate);
    const current = new Date(`${sNorm}T00:00:00`);
    const end = new Date(`${eNorm}T00:00:00`);
    while (!Number.isNaN(current.getTime()) && !Number.isNaN(end.getTime()) && current <= end && dates.length < 400) {
      const y = current.getFullYear();
      const m = String(current.getMonth() + 1).padStart(2, '0');
      const d = String(current.getDate()).padStart(2, '0');
      dates.push(`${y}-${m}-${d}`);
      current.setDate(current.getDate() + 1);
    }

    // 3. Map Database Records to Employees
    console.log("PDF DETAILS EMPLOYEES:", employees.map((e: any) => ({ id: e.id, pr_employee_id: e.pr_employee_id, pr_employee_code: e.pr_employee_code })));
    const employeeMap = new Map<number, any>();
    const businessToIdMap = new Map<string, number>();

    employees.forEach((emp: any) => {
      employeeMap.set(Number(emp.id), {
        id: Number(emp.id),
        pr_employee_id: emp.pr_employee_id,
        departmentName: emp.pr_department_name || null,
        dateOfJoining: normalizeHolidayDateStr(emp.pr_date_of_joining),
        code: emp.pr_employee_code || emp.pr_employee_id,
        name: getEmployeeDisplayName(emp, `Emp #${emp.pr_employee_code || emp.pr_employee_id}`),
        records: {},
        entitlements: [],
        allocations: [],
        punches: {}
      });
      if (emp.pr_employee_id !== null && emp.pr_employee_id !== undefined) {
        businessToIdMap.set(String(emp.pr_employee_id), Number(emp.id));
      }
    });

    attendance.forEach((record: any) => {
      let emp = employeeMap.get(Number(record.pr_employee_id));
      if (!emp && record.pr_employee_id !== null && record.pr_employee_id !== undefined) {
        const mappedId = businessToIdMap.get(String(record.pr_employee_id));
        if (mappedId !== undefined) emp = employeeMap.get(mappedId);
      }
      if (emp) {
        const existing = emp.records[record.date];
        const newHasPunch = hasAttendancePunchTime(record.checkIn) || hasAttendancePunchTime(record.checkOut);
        const existingHasPunch = existing && (hasAttendancePunchTime(existing.checkIn) || hasAttendancePunchTime(existing.checkOut));
        if (!existing || (!existingHasPunch && newHasPunch)) {
          emp.records[record.date] = record;
        }
      }
    });

    entitlements.forEach((ent: any) => {
      if (ent.pr_employee_id !== null && ent.pr_employee_id !== undefined) {
        const empId = businessToIdMap.get(String(ent.pr_employee_id));
        if (empId !== undefined) {
          const emp = employeeMap.get(Number(empId));
          if (emp) {
            emp.entitlements.push(ent);
          }
        }
      }
    });

    allocations.forEach((alloc: any) => {
      if (alloc.pr_employee_id !== null && alloc.pr_employee_id !== undefined) {
        const empId = businessToIdMap.get(String(alloc.pr_employee_id));
        if (empId !== undefined) {
          const emp = employeeMap.get(Number(empId));
          if (emp) {
            emp.allocations.push(alloc);
          }
        }
      }
    });

    (biometricPunches || []).forEach((punch: any) => {
      const emp = employeeMap.get(Number(punch.employee_db_id));
      if (emp) {
        emp.punches[punch.date] = Number(punch.punch_count);
      }
    });

    // Group permissions by employee and date
    const permissionMap = new Map<string, any>();
    permissions.forEach((perm: any) => {
      permissionMap.set(`${perm.pr_employee_id}_${perm.date}`, perm);
    });

    const groupedByDepartment = new Map<string, any[]>();
    Array.from(employeeMap.values())
      .sort((a, b) => a.id - b.id)
      .forEach((emp) => {
        const deptName = (emp.departmentName && String(emp.departmentName).trim()) || 'Unassigned';
        if (!groupedByDepartment.has(deptName)) {
          groupedByDepartment.set(deptName, []);
        }
        groupedByDepartment.get(deptName)!.push(emp);
      });

    const sortedDepartmentEntries = Array.from(groupedByDepartment.entries()).sort(([deptA], [deptB]) => {
      if (deptA === 'Unassigned' || deptA === 'Other / Unassigned') return 1;
      if (deptB === 'Unassigned' || deptB === 'Other / Unassigned') return -1;
      return deptA.localeCompare(deptB);
    });

    // 4. Initialize jsPDF Document (Landscape A4)
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();

    // 5. Header details
    const companyName = company.pr_company_name;
    const addressString = company
      ? [company.pr_address_line1, company.pr_address_line2, company.pr_city, company.pr_state, company.pr_pincode]
          .filter(Boolean)
          .join(', ')
      : '25., Sadhasivam Street, Gobi, Tamil Nadu, 638452';

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.setTextColor(0);
    doc.text(companyName, 14, 15);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(60, 60, 60);
    doc.text(addressString, 14, 20);

    const rawLogoUrl =
      company?.pr_logo_url ||
      (typeof window !== 'undefined' ? localStorage.getItem('company_logo') || '' : '');
    const logoInfo = rawLogoUrl ? await loadLogoForPdf(String(rawLogoUrl)) : null;
    if (logoInfo) {
      try {
        const maxW = 28;
        const maxH = 12;
        const ratio = Math.min(maxW / logoInfo.width, maxH / logoInfo.height);
        const drawW = Math.max(6, logoInfo.width * ratio);
        const drawH = Math.max(6, logoInfo.height * ratio);
        doc.addImage(logoInfo.dataUrl, 'PNG', pageWidth - 14 - drawW, 8, drawW, drawH);
      } catch {}
    }

    // 6. Centered Title
    const startObj = new Date(startDate);
    const monthLabel = startObj.toLocaleString('default', { month: 'short' }) + " '" + String(startObj.getFullYear()).slice(-2);
    const formatDateMDY = (dateStr: string) => {
      const d = new Date(dateStr);
      return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
    };
    const dateRangeText = `(${formatDateMDY(startDate)} - ${formatDateMDY(endDate)})`;
    const fullTitle = `${monthLabel} - Attendance log ${dateRangeText}`;

    doc.setFontSize(12);
    doc.text(fullTitle, pageWidth / 2, 32, { align: 'center' });

    // 7. Table Headers Setup
    const headers = [
      [
        'S.No',
        'Emp.ID',
        'Name',
        'Row Type',
        ...dates.map(d => new Date(`${d}T00:00:00`).getDate().toString()),
        'P',
        'A',
        'H',
        'Late',
        'Perm',
        'MP',
        'Entitle',
        'Alloc'
      ]
    ];

    // 8. Generate Tables (One Table per Employee)
    let currentY = 38;
    const numDates = dates.length;
    // We have 269mm total printable width. Fixed columns total 124mm, leaving 145mm.
    const dateColWidth = Math.max(4, 145 / numDates);
    
    const colStyles: any = {
      0: { cellWidth: 8 },  // S.No
      1: { cellWidth: 11 }, // Emp.ID
      2: { cellWidth: 22, halign: 'left' }, // Name
      3: { cellWidth: 14, fontStyle: 'bold', halign: 'left' } // Row Type
    };

    for (let i = 0; i < numDates; i++) {
      colStyles[4 + i] = { cellWidth: dateColWidth };
    }

    const startSummaryIdx = 4 + numDates;
    colStyles[startSummaryIdx] = { cellWidth: 6 };     // P
    colStyles[startSummaryIdx + 1] = { cellWidth: 6 }; // A
    colStyles[startSummaryIdx + 2] = { cellWidth: 6 }; // H
    colStyles[startSummaryIdx + 3] = { cellWidth: 8 }; // Late
    colStyles[startSummaryIdx + 4] = { cellWidth: 8 }; // Perm
    colStyles[startSummaryIdx + 5] = { cellWidth: 8 }; // MP
    colStyles[startSummaryIdx + 6] = { cellWidth: 15, halign: 'left' }; // Entitle
    colStyles[startSummaryIdx + 7] = { cellWidth: 15, halign: 'left' }; // Alloc

    let globalEmpIndex = 0;
    sortedDepartmentEntries.forEach(([deptName, deptEmployees]) => {
      // Ensure department banner + at least the first employee card fit on the current page
      if (currentY > 147) {
        doc.addPage();
        currentY = 15;
      }

      doc.setFillColor(239, 246, 255);
      doc.setDrawColor(191, 219, 254);
      doc.roundedRect(14, currentY, pageWidth - 28, 6, 1, 1, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(30, 58, 138);
      const countText = `${deptEmployees.length} ${deptEmployees.length === 1 ? 'Employee' : 'Employees'}`;
      doc.text(`${deptName} (${countText})`, 17, currentY + 4.2);
      currentY += 8;

      deptEmployees.forEach((emp) => {
        const index = globalEmpIndex++;
        let countP = 0;
      let countA = 0;
      let countH = 0;
      let countLate = 0;
      let countPerm = 0;
      let countMP = 0;

      // Construct individual rows
      const inPunchRow: any[] = [(index + 1).toString(), emp.pr_employee_id?.toString() ?? emp.id.toString(), emp.name, 'In Punch'];
      const outPunchRow: any[] = ['', '', '', 'Out Punch'];
      const punchesCountRow: any[] = ['', '', '', 'All Punches'];
      const workHrsRow: any[] = ['', '', '', 'Work Hrs.'];
      const otRow: any[] = ['', '', '', 'Over Time'];
      const lateRow: any[] = ['', '', '', 'Late'];
      const permRow: any[] = ['', '', '', 'Permission'];
      const statusRow: any[] = ['', '', '', 'Status'];

      dates.forEach(date => {
        const record = emp.records[date];
        const perm = permissionMap.get(`${emp.id}_${date}`);
        const isAfterDoj = !emp.dateOfJoining || date >= emp.dateOfJoining;
        const matchedHoliday = isAfterDoj
          ? findApplicableHolidayForEmployee(holidays || [], date, emp.departmentName)
          : null;
        const isAutoSundayWO =
          !matchedHoliday &&
          isAfterDoj &&
          isAutoSundayWeekOffForDate(company, date) &&
          new Date(`${date}T00:00:00`).getDay() === 0;

        if (!record) {
          // Push placeholder values for days with no record (surface company holidays / week-offs)
          inPunchRow.push('-');
          outPunchRow.push('-');
          const punchCountVal = emp.punches[date] || 0;
          punchesCountRow.push(punchCountVal > 0 ? punchCountVal.toString() : '-');
          countMP += punchCountVal;
          workHrsRow.push('-');
          otRow.push('-');
          lateRow.push('-');
          permRow.push('-');
          if (matchedHoliday) {
            const { status: holStatus } = holidayStatusAndDetail(matchedHoliday.pr_holiday_name);
            statusRow.push(holStatus === 'WEEK_OFF' ? 'WO' : 'HOL');
          } else if (isAutoSundayWO) {
            statusRow.push('WO');
          } else {
            statusRow.push('-');
          }
          return;
        }

        // 1. In / Out punches
        const inStr = formatTime(record.checkIn);
        const outStr = formatTime(record.checkOut);
        inPunchRow.push(inStr);
        outPunchRow.push(outStr);

        // 2. All Punches
        const punchCountVal = emp.punches[date] || 0;
        punchesCountRow.push(punchCountVal > 0 ? punchCountVal.toString() : '-');
        countMP += punchCountVal;

        // 3. Work Hours and OT
        const hasPunches = record.checkIn || record.checkOut;
        workHrsRow.push(hasPunches ? formatDecimalHours(record.workHours) : '-');
        const otHoursVal = parseFloat(String(record.otHours)) || 0;
        otRow.push(otHoursVal > 0 ? formatDecimalHours(record.otHours) : (hasPunches ? '0.00 hrs' : '-'));

        // 4. Late occurrences
        if (record.pr_late_occurrence_count !== null && record.pr_late_occurrence_count !== undefined && record.pr_late_occurrence_count !== '') {
          lateRow.push(String(record.pr_late_occurrence_count));
          countLate += 1;
        } else {
          lateRow.push('-');
        }

        // 5. Permissions
        if (perm) {
          const permMins = timeToMinutes(perm.toTime) - timeToMinutes(perm.fromTime);
          permRow.push(`${permMins}m`);
          countPerm += 1;
        } else {
          permRow.push('-');
        }

        // 6. Status Mapping
        const rawRecStatusUpper = String(record.status || '').trim().toUpperCase();
        const recHasPunch = hasAttendancePunchTime(record.checkIn) || hasAttendancePunchTime(record.checkOut);
        let effStatus = rawRecStatusUpper;
        if (!recHasPunch && ['ABSENT', 'MISSING', 'NOT_RECORDED', ''].includes(rawRecStatusUpper)) {
          if (matchedHoliday) {
            effStatus = holidayStatusAndDetail(matchedHoliday.pr_holiday_name).status;
          } else if (isAutoSundayWO) {
            effStatus = 'WEEK_OFF';
          }
        }

        if (effStatus === 'PRESENT') {
          countP += 1;
          statusRow.push('P');
        } else if (effStatus === 'ABSENT') {
          countA += 1;
          statusRow.push('A');
        } else if (effStatus === 'HALF_DAY') {
          countH += 1;
          statusRow.push('H');
        } else if (effStatus === 'HOLIDAY') {
          statusRow.push('HOL');
        } else if (effStatus === 'WEEK_OFF' || effStatus === 'WO' || effStatus === 'WEEKOFF') {
          statusRow.push('WO');
        } else if (record.status) {
          statusRow.push(record.status);
        } else {
          statusRow.push('-');
        }
      });

      // 7. Count actual leaves used in the filtered range from daily statuses
      const leaveCounts = new Map<string, number>();

      dates.forEach(date => {
        const record = emp.records[date];
        if (record && record.status) {
          const statusVal = record.status.trim();
          const statusValUpper = statusVal.toUpperCase();

          // Exclude standard check-in/out statuses, weekends, week-offs, OD and holidays
          if (
            statusValUpper !== 'PRESENT' &&
            statusValUpper !== 'ABSENT' &&
            statusValUpper !== 'HALF_DAY' &&
            statusValUpper !== 'WEEKEND' &&
            statusValUpper !== 'WEEK_OFF' &&
            statusValUpper !== 'WEEKOFF' &&
            statusValUpper !== 'WO' &&
            statusValUpper !== 'HOLIDAY' &&
            statusValUpper !== 'OD' &&
            statusValUpper !== 'ON_DUTY' &&
            statusVal !== '-'
          ) {
            // Find if this status is a configured leave type (compare code or name)
            const matchedLeave = (leaveTypes || []).find(
              (lt: any) =>
                lt.pr_leave_code.toUpperCase() === statusValUpper ||
                lt.pr_leave_name.toUpperCase() === statusValUpper
            );

            if (matchedLeave) {
              const code = matchedLeave.pr_leave_code;
              leaveCounts.set(code, (leaveCounts.get(code) || 0) + 1);
            }
          }
        }
      });

      // Format Entitle summary string
      const leaveStrings = Array.from(leaveCounts.entries()).map(([code, count]) => `${code}-${count}`);
      const totalLeaves = Array.from(leaveCounts.values()).reduce((sum, count) => sum + count, 0);
      const entitlementStr = leaveStrings.length > 0
        ? `${leaveStrings.join(', ')}, Total-${totalLeaves}`
        : 'Total-0';

      // 8. Compute Leave Allocations string (e.g. "Festival-1") - Monthly allocations from DB matching filter range
      const dbAllocCounts = new Map<string, number>();
      emp.allocations.forEach((alloc: any) => {
        const cat = alloc.category || 'Allocation';
        // Exclude WEEKEND from the allocations summary
        if (cat.toUpperCase() !== 'WEEKEND') {
          const overlapDays = getOverlapDays(alloc.fromDate, alloc.toDate, startDate, endDate);
          if (overlapDays > 0) {
            dbAllocCounts.set(cat, (dbAllocCounts.get(cat) || 0) + overlapDays);
          }
        }
      });
      const allocStrings = Array.from(dbAllocCounts.entries()).map(([cat, count]) => `${cat}-${count}`);
      const allocStr = allocStrings.length > 0 ? allocStrings.join(', ') : '0';

      // Add summary details to the first row (In Punch) of this employee card
      inPunchRow.push(
        countP.toString(),
        countA.toString(),
        countH.toString(),
        countLate.toString(),
        countPerm.toString(),
        countMP.toString(),
        entitlementStr,
        allocStr
      );

      // Remaining rows get blank strings for summary columns to maintain table structure
      outPunchRow.push('', '', '', '', '', '', '', '');
      punchesCountRow.push('', '', '', '', '', '', '', '');
      workHrsRow.push('', '', '', '', '', '', '', '');
      otRow.push('', '', '', '', '', '', '', '');
      lateRow.push('', '', '', '', '', '', '', '');
      permRow.push('', '', '', '', '', '', '', '');
      statusRow.push('', '', '', '', '', '', '', '');

      const empBody = [
        inPunchRow,
        outPunchRow,
        punchesCountRow,
        workHrsRow,
        otRow,
        lateRow,
        permRow,
        statusRow
      ];

      // Page-break check: if startY of the new table exceeds 155mm, add page to prevent split cards
      if (currentY > 155) {
        doc.addPage();
        currentY = 15; // Reset starting Y on a fresh page
      }

      autoTable(doc, {
        startY: currentY,
        head: headers,
        body: empBody,
        theme: 'grid',
        styles: {
          fontSize: 5,
          cellPadding: 0.35,
          halign: 'center',
          valign: 'middle',
          lineWidth: 0.05,
          lineColor: [200, 200, 200],
          textColor: 0
        },
        headStyles: {
          fillColor: [31, 41, 55], // Slate-800 premium dark color
          textColor: 255,
          fontStyle: 'bold',
          fontSize: 5.5
        },
        columnStyles: colStyles,
        didParseCell: (data) => {
          if (data.section === 'body') {
            const rowIndex = data.row.index;
            const colIndex = data.column.index;
            const summaryStartCol = 4 + numDates;

            // Merge employee info columns vertically (S.No, Emp.ID, Name) across all 8 rows
            if (colIndex === 0 || colIndex === 1 || colIndex === 2) {
              if (rowIndex === 0) {
                data.cell.rowSpan = 8;
              }
            }

            // Merge summary stats columns vertically
            if (colIndex >= summaryStartCol) {
              if (rowIndex === 0) {
                data.cell.rowSpan = 8;
              }
            }
          }
        }
      });

      // Update currentY to the final table Y coordinate plus spacing (6mm gap) for the next employee
      currentY = (doc as any).lastAutoTable.finalY + 6;
      });
    });

    // 10. Post-process pages to draw footers once per page
    const totalPages = (doc as any).internal.getNumberOfPages();
    for (let i = 1; i <= totalPages; i++) {
      doc.setPage(i);
      const pageHeight = doc.internal.pageSize.getHeight();
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(60, 60, 60);

      // Legend
      doc.text('Legend: P=Present, A=Absent, H=Half Day, HOL=Holiday, WO=Week Off', 14, pageHeight - 10);
      // Signature Line
      doc.text('Approved By: ___________________', pageWidth - 55, pageHeight - 10);
    }

    // 11. Trigger Download
    doc.save(`Attendance_Custom_Report_${startDate}_to_${endDate}.pdf`);
  } catch (error: any) {
    console.error('Failed to download PDF:', error);
    await showAlert('Failed to generate custom PDF: ' + error.message, 'error');
  }
}
