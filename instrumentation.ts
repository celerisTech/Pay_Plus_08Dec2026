export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs') {
        const { startSalaryPrepAutoScheduler } = await import('@/lib/salary-prep-cron');
        startSalaryPrepAutoScheduler();
    }
}
