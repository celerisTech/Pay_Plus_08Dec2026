import { NextResponse } from 'next/server';
import db, { runWithDatabase } from '@/lib/db';
import { hashPassword } from '@/app/api/utils/bcrypt';
import { syncUserPasswordToCeleris } from '@/lib/celeris-licensing';

export async function POST(request: Request) {
    try {
        const body = await request.json();
        const { username, recoveryPin, newPassword, selectedDbName, dbName } = body;
        const targetDb = request.headers.get('x-database-name')?.trim()
            || (typeof selectedDbName === 'string' ? selectedDbName.trim() : '')
            || (typeof dbName === 'string' ? dbName.trim() : '')
            || '';

        if (!username || !recoveryPin || !newPassword) {
            return NextResponse.json(
                { success: false, error: 'Username, recovery pin, and new password are required' },
                { status: 400 }
            );
        }

        if (newPassword.length < 6) {
            return NextResponse.json(
                { success: false, error: 'Password must contain at least 6 digits' },
                { status: 400 }
            );
        }

        const handleReset = async () => {
            // Check if the recovery pin matches the active license in the local registry
            const [licenseRows] = await db.execute(`
                SELECT pr_recovery_pin 
                FROM pr_license_registry 
                WHERE pr_is_active = 1 
                ORDER BY pr_created_at DESC 
                LIMIT 1
            `);

            if (!licenseRows || (licenseRows as any[]).length === 0) {
                return NextResponse.json(
                    { success: false, error: 'No active license found to verify recovery pin.' },
                    { status: 400 }
                );
            }

            const validPin = (licenseRows as any[])[0].pr_recovery_pin;

            if (!validPin || validPin.toString() !== recoveryPin.toString()) {
                return NextResponse.json(
                    { success: false, error: 'Invalid recovery pin.' },
                    { status: 401 }
                );
            }

            // Find user by username
            const [userRows] = await db.execute(`
                SELECT pr_user_id, pr_company_id FROM pr_users WHERE pr_username = ? LIMIT 1
            `, [username]);

            if (!userRows || (userRows as any[]).length === 0) {
                return NextResponse.json(
                    { success: false, error: 'User not found.' },
                    { status: 404 }
                );
            }

            const userRecord = (userRows as any[])[0];
            const userId = userRecord.pr_user_id;

            // Hash new password and update
            const hashedPassword = hashPassword(newPassword);

            await db.execute(`
                UPDATE pr_users 
                SET pr_password_hash = ?, pr_is_setup_needed = 0 
                WHERE pr_user_id = ?
            `, [hashedPassword, userId]);

            try {
                await db.execute(
                    `UPDATE pr_users SET pr_plain_password = ? WHERE pr_user_id = ?`,
                    [String(newPassword).trim(), userId]
                );
            } catch { /* ignore if pr_plain_password column is absent */ }

            // Sync password hash into celeris_payroll.payroll_users
            await syncUserPasswordToCeleris(
                username,
                hashedPassword,
                undefined,
                userRecord.pr_company_id || undefined,
                targetDb || undefined
            );

            return NextResponse.json({
                success: true,
                message: 'Password reset successfully'
            });
        };

        return targetDb ? await runWithDatabase(targetDb, handleReset) : await handleReset();

    } catch (error: any) {
        console.error('[API/ResetPassword] Error:', error);
        return NextResponse.json(
            { success: false, error: 'Internal server error' },
            { status: 500 }
        );
    }
}
