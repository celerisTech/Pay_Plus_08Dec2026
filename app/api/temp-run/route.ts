import { NextResponse } from 'next/server';
import { calculatePayroll, savePayroll } from '@/lib/db-payroll';

export const dynamic = 'force-dynamic';

export async function GET() {
    const employeeIds = Array.from({ length: 18 }, (_, i) => 4 + i);
    let successCount = 0;
    
    for (const empId of employeeIds) {
        try {
            console.log(`Calculating payroll for employee ID: ${empId}`);
            const data = await calculatePayroll(empId, 2026, 7, true, true, true);
            if (data) {
                console.log(`Saving payroll for employee ID: ${empId}`);
                await savePayroll(data, 'SYSTEM');
                successCount++;
            }
        } catch (error: any) {
            console.error(`Error processing employee ID: ${empId}:`, error);
        }
    }
    
    return NextResponse.json({ success: true, saved: successCount });
}
