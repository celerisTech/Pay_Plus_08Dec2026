import { NextResponse } from 'next/server';
import { executeQuery } from '../../utils/db';
import { hashPassword } from '../../utils/bcrypt';
import { generateToken } from '../../utils/auth';
import { syncUserPasswordToCeleris } from '@/lib/celeris-licensing';
import { runWithDatabase } from '@/lib/db';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/set-password
 * Finalize security setup for an account (Owner via mobile or Employee via username)
 */
export async function POST(request) {
    try {
        const body = await request.json();
        const { mobile, username, password, selectedDbName, dbName } = body;
        const targetDb = request.headers.get('x-database-name')?.trim()
            || (typeof selectedDbName === 'string' ? selectedDbName.trim() : '')
            || (typeof dbName === 'string' ? dbName.trim() : '')
            || '';

        // Validation
        if (!password || (!mobile && !username)) {
            return NextResponse.json({ success: false, error: 'Identification and password are required' }, { status: 400 });
        }

        if (password.trim().length < 6) {
            return NextResponse.json({ success: false, error: 'Password must contain at least 6 digits' }, { status: 400 });
        }

        const handleSetPassword = async () => {
            // Find user strictly by exact username OR exact 10-digit normalized mobile (no cross-user/owner fallback)
            let user;
            if (username && String(username).trim()) {
                const users = await executeQuery(
                    'SELECT * FROM pr_users WHERE LOWER(pr_username) = LOWER(?) LIMIT 1',
                    [String(username).trim()]
                );
                user = users[0];
            } else if (mobile) {
                const rawMobile = String(mobile).trim();
                const cleanMobile = rawMobile.replace(/\D/g, '');
                if (cleanMobile.length < 10) {
                    return NextResponse.json(
                        { success: false, error: 'Please enter a valid 10-digit mobile number.' },
                        { status: 400 }
                    );
                }
                const phone10 = cleanMobile.slice(-10);
                const users = await executeQuery(
                    `SELECT * FROM pr_users 
                     WHERE pr_phone = ?
                        OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                        OR LOWER(pr_username) = LOWER(?)
                     LIMIT 2`,
                    [rawMobile, phone10, rawMobile]
                );
                if (users.length > 1) {
                    return NextResponse.json(
                        { success: false, error: 'Multiple accounts share this mobile number. Please contact your administrator.' },
                        { status: 409 }
                    );
                }
                user = users[0];
            }

            if (!user) {
                const res = NextResponse.json({ success: false, error: 'Account identity not found. Please verify your mobile number or complete initial license setup.' }, { status: 404 });
                res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                res.headers.set('Pragma', 'no-cache');
                res.headers.set('Expires', '0');
                return res;
            }

            // Refuse to silently overwrite an already-activated account's password
            const needsSetup = Number(user.pr_is_setup_needed) === 1
                || !user.pr_password_hash
                || String(user.pr_password_hash).trim() === '';
            if (!needsSetup) {
                const res = NextResponse.json(
                    { success: false, error: 'Password is already configured for this account. Please sign in or use password reset.' },
                    { status: 409 }
                );
                res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                return res;
            }

            // 2. Hash password
            const hashedPassword = hashPassword(password);

            // 3. Update account: Set password and mark setup as COMPLETE
            await executeQuery(`
                UPDATE pr_users 
                SET pr_password_hash = ?, pr_is_setup_needed = 0, pr_is_active = 1
                WHERE pr_user_id = ?
            `, [hashedPassword, user.pr_user_id]);

            try {
                await executeQuery(
                    `UPDATE pr_users SET pr_plain_password = ? WHERE pr_user_id = ?`,
                    [password.trim(), user.pr_user_id]
                );
            } catch { /* ignore if pr_plain_password column is absent */ }

            const effectiveDb = targetDb || process.env.DB_NAME || undefined;

            // 4. Sync password to sreevathsan_celeris_payroll database (payroll_users table, password column)
            await syncUserPasswordToCeleris(
                user.pr_username || username || '',
                hashedPassword,
                user.pr_phone || mobile || '',
                user.pr_company_id || undefined,
                effectiveDb
            );

            // 5. Generate immediate access token
            const token = generateToken({
                role: user.pr_role,
                userId: user.pr_user_id,
                username: user.pr_username,
                email: user.pr_email,
                companyId: user.pr_company_id,
                dbName: effectiveDb
            });

            return NextResponse.json({
                success: true,
                message: 'Account activation complete!',
                data: {
                    token,
                    user: {
                        id: user.pr_user_id,
                        username: user.pr_username,
                        email: user.pr_email,
                        role: user.pr_role,
                        companyId: user.pr_company_id,
                        dbName: effectiveDb,
                        selectedDbName: effectiveDb
                    }
                }
            });
        };

        return targetDb
            ? await runWithDatabase(targetDb, handleSetPassword)
            : await handleSetPassword();

    } catch (error) {
        console.error('Set password API error:', error);
        return NextResponse.json({ success: false, error: 'Failed to finalize security setup.' }, { status: 500 });
    }
}
