export interface EmployeeMasterListState {
    companyId: string;
    page: number;
    pageSize: number;
    departmentId: string;
    subdepartmentId: string;
    designationId: string;
    status: string;
    search: string;
    lastEditedEmployeeId?: number | null;
}

const STORAGE_KEY = 'employee_master_list_state_v1';
const VALID_PAGE_SIZES = new Set([10, 25, 50, 100]);

function parsePositiveInt(raw: string | number | null | undefined): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const n = typeof raw === 'number' ? raw : Number.parseInt(String(raw), 10);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null;
}

function readRawStoredState(): Partial<EmployeeMasterListState> | null {
    if (typeof window === 'undefined') return null;
    try {
        const raw = window.sessionStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

export function getUrlEmployeePage(): number | null {
    if (typeof window === 'undefined') return null;
    try {
        const params = new URLSearchParams(window.location.search);
        return parsePositiveInt(params.get('page'));
    } catch {
        return null;
    }
}

/**
 * Loads saved Employee Master pagination and filter state for a company,
 * allowing an explicit `?page=` URL parameter to override the stored page.
 */
export function loadEmployeeMasterState(companyId: string): EmployeeMasterListState {
    const defaults: EmployeeMasterListState = {
        companyId,
        page: getUrlEmployeePage() ?? 1,
        pageSize: 25,
        departmentId: '',
        subdepartmentId: '',
        designationId: '',
        status: 'ACTIVE',
        search: '',
        lastEditedEmployeeId: null,
    };

    const stored = readRawStoredState();
    const urlPage = getUrlEmployeePage();

    if (!stored || (companyId && stored.companyId && String(stored.companyId) !== String(companyId))) {
        return defaults;
    }

    const storedPageSize = parsePositiveInt(stored.pageSize);
    const storedPage = parsePositiveInt(stored.page);
    const storedEmpId = parsePositiveInt(stored.lastEditedEmployeeId);

    return {
        companyId: companyId || String(stored.companyId || ''),
        page: urlPage ?? storedPage ?? 1,
        pageSize: storedPageSize && VALID_PAGE_SIZES.has(storedPageSize) ? storedPageSize : 25,
        departmentId: typeof stored.departmentId === 'string' ? stored.departmentId : '',
        subdepartmentId: typeof stored.subdepartmentId === 'string' ? stored.subdepartmentId : '',
        designationId: typeof stored.designationId === 'string' ? stored.designationId : '',
        status: typeof stored.status === 'string' && stored.status ? stored.status : 'ACTIVE',
        search: typeof stored.search === 'string' ? stored.search : '',
        lastEditedEmployeeId: storedEmpId,
    };
}

export function saveEmployeeMasterState(state: EmployeeMasterListState): void {
    if (typeof window === 'undefined' || !state.companyId) return;
    try {
        window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
            companyId: String(state.companyId),
            page: Math.max(1, Math.floor(state.page || 1)),
            pageSize: VALID_PAGE_SIZES.has(state.pageSize) ? state.pageSize : 25,
            departmentId: state.departmentId || '',
            subdepartmentId: state.subdepartmentId || '',
            designationId: state.designationId || '',
            status: state.status || 'ACTIVE',
            search: state.search || '',
            lastEditedEmployeeId: state.lastEditedEmployeeId ?? null,
        }));
    } catch {
        // Ignore storage quota/availability errors
    }
}

export function clearLastEditedEmployeeId(): void {
    if (typeof window === 'undefined') return;
    const stored = readRawStoredState();
    if (!stored || !stored.companyId || stored.lastEditedEmployeeId == null) return;
    saveEmployeeMasterState({
        companyId: String(stored.companyId),
        page: parsePositiveInt(stored.page) ?? 1,
        pageSize: parsePositiveInt(stored.pageSize) ?? 25,
        departmentId: typeof stored.departmentId === 'string' ? stored.departmentId : '',
        subdepartmentId: typeof stored.subdepartmentId === 'string' ? stored.subdepartmentId : '',
        designationId: typeof stored.designationId === 'string' ? stored.designationId : '',
        status: typeof stored.status === 'string' && stored.status ? stored.status : 'ACTIVE',
        search: typeof stored.search === 'string' ? stored.search : '',
        lastEditedEmployeeId: null,
    });
}

/**
 * Syncs `?page=` in the current URL without triggering a Next.js navigation.
 */
export function syncEmployeePageInUrl(page: number): void {
    if (typeof window === 'undefined') return;
    try {
        const url = new URL(window.location.href);
        const isEmployeeMasterUrl =
            url.pathname === '/employee' ||
            (url.pathname === '/import' && (!url.searchParams.get('module') || url.searchParams.get('module') === 'employee'));
        if (!isEmployeeMasterUrl) return;

        const targetPage = Math.max(1, Math.floor(page || 1));
        const currentUrlPage = parsePositiveInt(url.searchParams.get('page'));
        if (targetPage <= 1) {
            if (!url.searchParams.has('page')) return;
            url.searchParams.delete('page');
        } else {
            if (currentUrlPage === targetPage) return;
            url.searchParams.set('page', String(targetPage));
        }
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {
        // Ignore history API errors
    }
}

/**
 * Builds an employee view/edit route preserving the current list page query param.
 */
export function buildEmployeeNavigationUrl(path: string, page?: number | null): string {
    const validPage = parsePositiveInt(page) ?? getUrlEmployeePage();
    if (!validPage || validPage <= 1) return path;
    const separator = path.includes('?') ? '&' : '?';
    return `${path}${separator}page=${validPage}`;
}

/**
 * Builds the Employee Master return URL preserving the page the user came from.
 */
export function getEmployeeMasterReturnUrl(): string {
    const urlPage = getUrlEmployeePage();
    if (urlPage && urlPage > 1) {
        return `/import?module=employee&page=${urlPage}`;
    }
    const stored = readRawStoredState();
    const storedPage = parsePositiveInt(stored?.page);
    if (storedPage && storedPage > 1) {
        return `/import?module=employee&page=${storedPage}`;
    }
    return '/import?module=employee';
}

