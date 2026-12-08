/**
 * Helper to manage Active Company across the client application.
 * Persists in localStorage and synchronizes across components using custom events.
 */

export interface ActiveCompany {
    id: number;
    name: string;
    code?: string;
    owner_name?: string;
    [key: string]: any;
}

/**
 * Get active company from localStorage.
 */
export function getActiveCompany(): ActiveCompany | null {
    if (typeof window === 'undefined') return null;
    try {
        const raw = localStorage.getItem('selectedBusiness');
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && (parsed.id || parsed.pr_company_id)) {
                return {
                    id: Number(parsed.id || parsed.pr_company_id),
                    name: parsed.name || parsed.pr_company_name || '',
                    code: parsed.code || parsed.pr_company_code || '',
                    db_name: parsed.db_name || parsed.selectedDbName || '',
                    owner_name: parsed.owner_name || parsed.ownerName || parsed.pr_owner_name || localStorage.getItem('companyOwnerName') || ''
                };
            }
        }
        const savedId = localStorage.getItem('selectedCompanyId');
        if (savedId) {
            return {
                id: Number(savedId),
                name: localStorage.getItem('businessName') || '',
                db_name: localStorage.getItem('selectedDbName') || '',
                owner_name: localStorage.getItem('companyOwnerName') || ''
            };
        }
    } catch (e) {
        console.error('Error reading active company:', e);
    }
    return null;
}

/**
 * Get active company ID as string (or empty string if none).
 */
export function getActiveCompanyId(): string {
    const comp = getActiveCompany();
    return comp ? String(comp.id) : '';
}

/**
 * Given a list of companies loaded from `/api/company`,
 * resolves which company should be selected:
 * 1. Matches previously saved active company if present in companyList by ID, Name, or DB name.
 * 2. Falls back to companyList[0].
 * Automatically syncs the selection to localStorage without notification.
 */
export function resolveActiveCompany(companyList: any[]): any | null {
    if (!companyList || !Array.isArray(companyList) || companyList.length === 0) return null;

    const currentActive = getActiveCompany();
    let target = null;
    if (currentActive) {
        target = companyList.find(c => 
            (currentActive.id && Number(c.pr_company_id || c.company_id || c.id) === Number(currentActive.id)) ||
            (currentActive.name && (c.pr_company_name === currentActive.name || c.name === currentActive.name || c.company_name === currentActive.name)) ||
            (currentActive.db_name && (c.db_name === currentActive.db_name || c.selectedDbName === currentActive.db_name))
        );
    }

    if (!target) {
        target = companyList[0];
    }

    if (target) {
        // Sync storage quietly
        const compId = Number(target.pr_company_id || target.company_id || target.id);
        const compName = target.pr_company_name || target.company_name || target.name || '';
        const compCode = target.pr_company_code || target.company_code || target.code || '';
        const compLogo = target.pr_logo_url || target.logo || '';
        const dbName = target.db_name || target.selectedDbName || currentActive?.db_name || '';
        const ownerName = target.owner_name || target.ownerName || target.pr_owner_name || currentActive?.owner_name || '';
        const payload: ActiveCompany = {
            id: compId,
            name: compName,
            code: compCode,
            db_name: dbName,
            owner_name: ownerName,
            pr_logo_url: compLogo
        };
        try {
            localStorage.setItem('selectedBusiness', JSON.stringify(payload));
            localStorage.setItem('selectedCompanyId', String(compId));
            localStorage.setItem('businessName', compName);
            if (dbName) localStorage.setItem('selectedDbName', dbName);
            if (ownerName) localStorage.setItem('companyOwnerName', ownerName);
            if (compLogo) localStorage.setItem('company_logo', compLogo);
            localStorage.setItem('sidebar-company-info', JSON.stringify(target));
        } catch {}
    }

    return target;
}

/**
 * Set a new active company, saves to storage, and dispatches sync events.
 */
export function setActiveCompany(company: any, notify: boolean = true) {
    if (typeof window === 'undefined' || !company) return;

    const compId = Number(company.pr_company_id || company.company_id || company.id);
    const compName = company.pr_company_name || company.company_name || company.name || '';
    const compCode = company.pr_company_code || company.company_code || company.code || '';
    const compLogo = company.pr_logo_url || company.logo || '';
    const dbName = company.db_name || company.selectedDbName || '';
    const ownerName = company.owner_name || company.ownerName || company.pr_owner_name || '';

    const payload: ActiveCompany = {
        id: compId,
        name: compName,
        code: compCode,
        db_name: dbName,
        owner_name: ownerName,
        pr_logo_url: compLogo
    };

    try {
        localStorage.setItem('selectedBusiness', JSON.stringify(payload));
        localStorage.setItem('selectedCompanyId', String(compId));
        localStorage.setItem('businessName', compName);
        if (dbName) localStorage.setItem('selectedDbName', dbName);
        if (ownerName) localStorage.setItem('companyOwnerName', ownerName);
        if (compLogo) localStorage.setItem('company_logo', compLogo);
        localStorage.setItem('sidebar-company-info', JSON.stringify(company));
    } catch (e) {
        console.error('Failed to set active company:', e);
    }

    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new Event('auth-change'));
    window.dispatchEvent(new CustomEvent('company-switched', { detail: { ...company, ...payload } }));

    if (notify && typeof window !== 'undefined' && dbName) {
        window.location.reload();
    }
}

export const switchActiveCompany = setActiveCompany;

