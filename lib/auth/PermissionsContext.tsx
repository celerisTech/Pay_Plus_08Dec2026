
'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';

export type PermissionAction = 'view' | 'create' | 'edit' | 'delete';

export interface ModulePermission {
  module: string;
  can_view: boolean;
  can_create: boolean;
  can_edit: boolean;
  can_delete: boolean;
}

export interface UserData {
  userId: number;
  username: string;
  fullName: string;
  role: string;
  employeeId?: number;
  departmentId?: number;
  permissions: ModulePermission[];
}

interface PermissionsContextType {
  user: UserData | null;
  loading: boolean;
  hasPermission: (module: string, action: PermissionAction) => boolean;
  refreshPermissions: () => Promise<void>;
}

const getInitialUser = (): UserData | null => {
  if (typeof window === 'undefined') return null;
  try {
    const cached = localStorage.getItem('cached_permissions_user');
    if (cached) return JSON.parse(cached);
    const authUserStr = localStorage.getItem('auth_user');
    if (authUserStr) {
      const parsed = JSON.parse(authUserStr);
      if (parsed) {
        return {
          userId: Number(parsed.id || parsed.userId || 0),
          username: parsed.username || '',
          fullName: parsed.fullName || parsed.full_name || parsed.name || parsed.username || '',
          role: (parsed.role || '').toUpperCase(),
          employeeId: parsed.employeeId || parsed.employee_id,
          departmentId: parsed.departmentId || parsed.department_id,
          permissions: []
        };
      }
    }
  } catch (e) {}
  return null;
};

const PermissionsContext = createContext<PermissionsContextType | undefined>(undefined);

export const PermissionsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserData | null>(() => getInitialUser());
  const [loading, setLoading] = useState(() => !getInitialUser());

  const fetchPermissions = useCallback(async () => {
    try {
      const { authenticatedFetch } = await import('@/app/utils/authHelper');
      const response = await authenticatedFetch('/api/auth/verify');
      const res = await response.json();
      
      if (res.success && res.data?.user) {
        const serialized = JSON.stringify(res.data.user);
         let prevCached: string | null = null;
        try {
          prevCached = localStorage.getItem('cached_permissions_user');
        } catch (e) {}
        // Keep the same object when nothing changed, so consumers (whole app) don't re-render after every verify
        setUser(prev => (prev && JSON.stringify(prev) === serialized ? prev : res.data.user));
        try {
          localStorage.setItem('cached_permissions_user', serialized);
          const authUserStr = localStorage.getItem('auth_user');
          if (authUserStr) {
            const parsedAuth = JSON.parse(authUserStr);
            if (!parsedAuth.role && res.data.user.role) {
              parsedAuth.role = res.data.user.role;
              localStorage.setItem('auth_user', JSON.stringify(parsedAuth));
            }
          }
        } catch (e) {}
        if (prevCached !== serialized) {
        window.dispatchEvent(new CustomEvent('auth-change'));
        }
      } else if (response.status === 401) {
        setUser(null);
        try {
          localStorage.removeItem('cached_permissions_user');
        } catch (e) {}
      } else {
        console.warn('[PermissionsProvider] Verify API non-200 response; retaining local authenticated user state.');
      }
    } catch (err) {
      console.error('[PermissionsProvider] Failed to fetch permissions:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    try {
      const initial = getInitialUser();
      if (initial) {
        setUser(initial);
        setLoading(false);
      }
    } catch (e) {}
    fetchPermissions();
  }, [fetchPermissions]);

  const hasPermission = useCallback((moduleName: string, action: PermissionAction): boolean => {
    const currentUser = user || getInitialUser();
    if (!currentUser) return false;

    // Master Administrator Bypass (role 'OWNER')
    const roleUpper = currentUser.role?.toUpperCase();
    const isMasterAdmin = roleUpper === 'OWNER';
    if (isMasterAdmin) return true;

    if (!currentUser.permissions || currentUser.permissions.length === 0) return false;

    // Find the specific module (case-insensitive, handling singular/plural e.g. USER vs USERS)
    const targetUpper = moduleName.toUpperCase();
    let modulePerm = currentUser.permissions.find(p => {
        const modUpper = p.module?.toUpperCase() || '';
        if (modUpper === targetUpper) return true;
        if (modUpper + 'S' === targetUpper || modUpper === targetUpper + 'S') return true;
        if (targetUpper === 'USER' && (modUpper === 'USERS' || modUpper === 'USER_MANAGEMENT')) return true;
        if (targetUpper === 'USERS' && (modUpper === 'USER' || modUpper === 'USER_MANAGEMENT')) return true;
        return false;
    });

    const isAllowed = (perm: ModulePermission | undefined) => {
        if (!perm) return false;
        const actionKey = `can_${action}` as keyof ModulePermission;
        const camelActionKey = `can${action.charAt(0).toUpperCase() + action.slice(1)}` as keyof ModulePermission;
        const rawVal: unknown = perm[actionKey] ?? (perm as any)[camelActionKey] ?? (perm as any)[action] ?? (perm as any)[`pr_${actionKey}`];
        if (rawVal === '0' || rawVal === 0 || rawVal === false || rawVal === null || rawVal === undefined) return false;
        return Boolean(rawVal);
    };

    if (!modulePerm) {
        if (targetUpper === 'IMPORT' || targetUpper === 'ADD_EMPLOYEE' || targetUpper === 'OT_RULES') {
            modulePerm = currentUser.permissions.find(p => p.module?.toUpperCase() === 'EMPLOYEE');
        } else if (targetUpper === 'INCENTIVE') {
            modulePerm = currentUser.permissions.find(p => p.module?.toUpperCase() === 'CALCULATE_PAYROLL')
                      || currentUser.permissions.find(p => p.module?.toUpperCase() === 'PAYROLL');
        } else if (targetUpper === 'ATTENDANCE') {
            const attMatches = currentUser.permissions.filter(p =>
                ['MANUAL_ATTENDANCE', 'ATTENDANCE_RECORDS', 'IMPORT'].includes(p.module?.toUpperCase() || '')
            );
            modulePerm = attMatches.find(p => isAllowed(p)) || attMatches[0];
        } else if (targetUpper === 'ITD') {
            modulePerm = currentUser.permissions.find(p => p.module?.toUpperCase() === 'PAYROLL')
                      || currentUser.permissions.find(p => p.module?.toUpperCase() === 'SALARY_STRUCTURE');
        } else if (targetUpper === 'OT_MANAGEMENT') {
            modulePerm = currentUser.permissions.find(p => p.module?.toUpperCase() === 'OVERTIME_HOURS')
                      || currentUser.permissions.find(p => p.module?.toUpperCase() === 'OT_AMOUNT');
        } else if (targetUpper === 'HOLIDAY') {
            modulePerm = currentUser.permissions.find(p => p.module?.toUpperCase() === 'LEAVE_ALLOCATION');
        } else if (targetUpper === 'SETTINGS') {
            modulePerm = currentUser.permissions.find(p => p.module?.toUpperCase() === 'RULES');
        }
    }
    
    if (!modulePerm) {
        if (process.env.NODE_ENV === 'development') {
            console.warn(`[RBAC] No permission defined for module: ${moduleName}`);
        }
        return false;
    }

    return isAllowed(modulePerm);
  }, [user]);

  const value = useMemo(
    () => ({ user, loading, hasPermission, refreshPermissions: fetchPermissions }),
    [user, loading, hasPermission, fetchPermissions]
  );

  return (
    <PermissionsContext.Provider value={value}>
      {children}
    </PermissionsContext.Provider>
  );
};

export const usePermissions = () => {
  const context = useContext(PermissionsContext);
  if (context === undefined) {
    throw new Error('usePermissions must be used within a PermissionsProvider');
  }
  return context;
};
