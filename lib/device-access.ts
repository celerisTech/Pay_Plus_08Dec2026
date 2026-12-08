export type DeviceAccessToken = 'MOBILE' | 'DESKTOP';
export type CompanyDeviceAccessValue = 'DESKTOP' | 'MOBILE' | 'MOBILE,DESKTOP';

export const COMPANY_DEVICE_ACCESS_OPTIONS: ReadonlyArray<{
    value: CompanyDeviceAccessValue;
    label: string;
}> = [
    { value: 'MOBILE,DESKTOP', label: 'Both (Desktop & Mobile)' },
    { value: 'DESKTOP', label: 'Desktop Only' },
    { value: 'MOBILE', label: 'Mobile Only' },
];

export function getAllowedDevicesForCompany(raw: unknown): DeviceAccessToken[] {
    if (Array.isArray(raw)) {
        const tokens = raw.map((item) => String(item).trim().toUpperCase());
        const hasMobile = tokens.includes('MOBILE');
        const hasDesktop = tokens.includes('DESKTOP');
        if (hasMobile && hasDesktop) return ['MOBILE', 'DESKTOP'];
        if (hasDesktop) return ['DESKTOP'];
        if (hasMobile) return ['MOBILE'];
        return ['MOBILE', 'DESKTOP'];
    }

    if (typeof raw === 'string') {
        const upper = raw.trim().toUpperCase();
        if (!upper) return ['MOBILE', 'DESKTOP'];
        if (upper === 'BOTH' || upper === 'ALL') return ['MOBILE', 'DESKTOP'];
        const parts = upper.split(',').map((s) => s.trim()).filter(Boolean);
        const hasMobile = parts.includes('MOBILE');
        const hasDesktop = parts.includes('DESKTOP');
        if (hasMobile && hasDesktop) return ['MOBILE', 'DESKTOP'];
        if (hasDesktop) return ['DESKTOP'];
        if (hasMobile) return ['MOBILE'];
    }

    return ['MOBILE', 'DESKTOP'];
}

export function normalizeCompanyDeviceAccess(raw: unknown): CompanyDeviceAccessValue {
    const allowed = getAllowedDevicesForCompany(raw);
    if (allowed.length === 1) {
        return allowed[0];
    }
    return 'MOBILE,DESKTOP';
}

export function formatCompanyDeviceAccessLabel(raw: unknown): string {
    const normalized = normalizeCompanyDeviceAccess(raw);
    if (normalized === 'DESKTOP') return 'Desktop Only';
    if (normalized === 'MOBILE') return 'Mobile Only';
    return 'Both (Desktop & Mobile)';
}

export function getDeviceAccessOptionsForCompany(raw: unknown): Array<{ value: DeviceAccessToken; label: string }> {
    const allowed = getAllowedDevicesForCompany(raw);
    const options: Array<{ value: DeviceAccessToken; label: string }> = [];
    if (allowed.includes('MOBILE')) {
        options.push({ value: 'MOBILE', label: 'Mobile' });
    }
    if (allowed.includes('DESKTOP')) {
        options.push({ value: 'DESKTOP', label: 'Desktop' });
    }
    return options;
}

export function filterUserDeviceAccess(rawUserDevices: unknown, companyDeviceAccess: unknown): DeviceAccessToken[] {
    const allowed = getAllowedDevicesForCompany(companyDeviceAccess);
    const userTokens = Array.isArray(rawUserDevices)
        ? rawUserDevices.map((d) => String(d).trim().toUpperCase())
        : typeof rawUserDevices === 'string'
        ? rawUserDevices.split(',').map((d) => d.trim().toUpperCase()).filter(Boolean)
        : [];

    return userTokens.filter((token): token is DeviceAccessToken =>
        (token === 'MOBILE' || token === 'DESKTOP') && allowed.includes(token)
    );
}

export function enforceCompanyDeviceAccess(
    rawUserDevices: unknown,
    companyDeviceAccess: unknown,
    requireSelection: boolean
): { ok: true; value: string } | { ok: false; message: string } {
    const allowed = getAllowedDevicesForCompany(companyDeviceAccess);
    if (
        rawUserDevices === undefined ||
        rawUserDevices === null ||
        (typeof rawUserDevices === 'string' && rawUserDevices.trim() === '') ||
        (Array.isArray(rawUserDevices) && rawUserDevices.length === 0)
    ) {
        return { ok: true, value: requireSelection ? allowed.join(',') : '' };
    }
    const filtered = filterUserDeviceAccess(rawUserDevices, companyDeviceAccess);
    if (requireSelection && filtered.length === 0) {
        const allowedLabels = allowed.map((d) => (d === 'MOBILE' ? 'Mobile' : 'Desktop')).join(' or ');
        return {
            ok: false,
            message: `Selected device access is not enabled for this company. Allowed: ${allowedLabels}.`,
        };
    }
    return { ok: true, value: filtered.join(',') };
}
