import { NextResponse } from 'next/server';
import { verifyAuth } from '../../utils/auth';
import { runWithDatabase } from '@/lib/db';
import { recordLogoutHistory } from '@/lib/login-history';

/**
 * POST /api/auth/logout
 * Logout endpoint (client-side token removal + login history logout timestamp update)
 */
export async function POST(request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (authenticated && user) {
            const clientTypeHeader = (request.headers.get('x-client-type') || '').toLowerCase();
            const userAgent = (request.headers.get('user-agent') || '').toLowerCase();
            const isMobileClient = clientTypeHeader === 'mobile'
                || userAgent.includes('okhttp')
                || userAgent.includes('expo')
                || userAgent.includes('react-native');
            const deviceType = isMobileClient ? 'MOBILE' : 'DESKTOP';

            const updateLogout = () => recordLogoutHistory({
                loginHistoryId: user.loginHistoryId,
                userId: user.userId || user.id || user.pr_user_id,
                deviceType,
            });

            if (user.dbName) {
                await runWithDatabase(user.dbName, updateLogout);
            } else {
                await updateLogout();
            }
        }

        return NextResponse.json({
            success: true,
            message: 'Logout successful'
        });

    } catch (error) {
        console.error('Logout error:', error);
        return NextResponse.json(
            { success: false, error: 'Logout failed' },
            { status: 500 }
        );
    }
}
