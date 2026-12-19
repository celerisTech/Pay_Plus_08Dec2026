"use client";

import React, { useState, useEffect, useMemo, useCallback, Fragment, useRef } from 'react';
import { ShieldCheck, Plus, Edit, Trash2, Save, Check, RefreshCw } from 'lucide-react';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from "@/app/utils/authHelper";
import { useModal } from "@/components/ModalProvider";

const MODULE_GROUP_MAPPING: Record<string, string[]> = {
  'Master': ['EMPLOYEE', 'COMPANY', 'LEAVE_TYPE', 'DESIGNATION', 'SHIFT_MANAGEMENT', 'DEPARTMENT', 'SUB_DEPARTMENT', 'PERMISSION_MASTER', 'IMPORT'],
  'Settings': ['LEAVE_ALLOCATION', 'ROLE_PERMISSION', 'USERS', 'RULES', 'OT_RULES', 'BACKUP_RESTORE', 'LICENSE'],
  'Process - Entry': ['BIOMETRIC', 'MANUAL_ATTENDANCE', 'SHIFT_ASSIGNMENT', 'SHIFT_TRANSFER', 'OVERTIME_HOURS', 'ADVANCE_DEDUCTION', 'LEAVE_APPLY', 'EMPLOYEE_LEAVE_ALLOCATION', 'LEAVE_REQUEST', 'MY_LEAVE', 'ITD', 'MESS_WHATSAPP', 'TRANSFER_EMPLOYEE', 'PERMISSIONS', 'DRIVER_TRIPS'],
  'Salary Process': ['SALARY_STRUCTURE', 'PAYROLL', 'SALARY_CALCULATION', 'CALCULATE_PAYROLL', 'CALCULATE_WEEKLY', 'CALCULATE_DAILY', 'CALCULATE_HOURLY', 'CONSOLIDATED_SALARY_SLIP'],
  'Enquiry / Reports': ['OT_AMOUNT', 'ADVANCE_REPORT', 'PF_REPORT', 'TDS_REPORT', 'SPLIT_AMOUNT', 'TRANSFER_HISTORY', 'DEPARTMENT_HISTORY', 'ATTENDANCE_RECORDS'],
  'Mobile Application Access': ['MOBILE_ACCESS'],
  'Reports & Dashboard': ['DASHBOARD', 'REPORTS'],
  'Other': []
};

const MODULE_DISPLAY_LABELS: Record<string, string> = {
  EMPLOYEE: 'Employee',
  COMPANY: 'Company',
  USERS: 'Users',
  LEAVE_TYPE: 'Leave Types',
  DESIGNATION: 'Designation',
  SHIFT_MANAGEMENT: 'Shift Master',
  DEPARTMENT: 'Department',
  SUB_DEPARTMENT: 'Sub-Department',
  PERMISSION_MASTER: 'Permission',
  IMPORT: 'Master Setup',
  LEAVE_ALLOCATION: 'Holidays',
  ROLE_PERMISSION: 'Role Management',
  USER_MANAGEMENT: 'User Management',
  RULES: 'Late Penalty Rule',
  OT_RULES: 'OT Rule',
  BACKUP_RESTORE: 'Backup and Restore',
  ATTENDANCE: 'Attendance',
  BIOMETRIC: 'Bio-metric Sync',
  MANUAL_ATTENDANCE: 'Attendance Manual Entry',
  SHIFT_ASSIGNMENT: 'Shift Change / Assignment',
  SHIFT_TRANSFER: 'Shift Transfer',
  OVERTIME_HOURS: 'OT Entry',
  ADVANCE_DEDUCTION: 'Advance & Deduction',
  LEAVE_APPLY: 'Leave Apply',
  EMPLOYEE_LEAVE_ALLOCATION: 'Leave Allocation',
  LEAVE_REQUEST: 'Leave Approval (Team)',
  MY_LEAVE: 'Personal Leave (My Leave)',
  ITD: 'Income Tax Declarations',
  MESS_WHATSAPP: 'Mess Whatsapp Alert',
  TRANSFER_EMPLOYEE: 'Employee Transfers',
  PERMISSIONS: 'Permission Management',
  DRIVER_TRIPS: 'Driver Trips',
  SALARY_STRUCTURE: 'Salary Structure',
  PAYROLL: 'Payroll Dashboard',
  SALARY_CALCULATION: 'Salary Calculation',
  CALCULATE_PAYROLL: 'Calculate Monthly',
  CALCULATE_WEEKLY: 'Calculate Weekly',
  CALCULATE_DAILY: 'Calculate Daily',
  CALCULATE_HOURLY: 'Calculate Hourly',
  CONSOLIDATED_SALARY_SLIP: 'Consolidated Slips',
  OT_AMOUNT: 'OT Report',
  ADVANCE_REPORT: 'Advance Report',
  PF_REPORT: 'PF Report',
  TDS_REPORT: 'TDS Report',
  SPLIT_AMOUNT: 'Split Amount',
  TRANSFER_HISTORY: 'Transfer History',
  DEPARTMENT_HISTORY: 'Department History',
  ATTENDANCE_RECORDS: 'Attendance Records & Reports',
  LICENSE: 'Company License',
};

export interface RoleManagementSectionProps {
  activeRoleName?: string;
  onRolesChange?: (roles: any[]) => void;
  onSelectRole?: (role: any) => void;
  className?: string;
}

export default function RoleManagementSection({
  activeRoleName,
  onRolesChange,
  onSelectRole,
  className = ""
}: RoleManagementSectionProps) {
  const { hasPermission, loading: permissionsLoading } = usePermissions();
  const { showConfirm, showAlert, showPrompt } = useModal();
  const [roles, setRoles] = useState<any[]>([]);
  const [permissions, setPermissions] = useState<any[]>([]);
  const [selectedRole, setSelectedRole] = useState<any>(null);
  const [permissionsState, setPermissionsState] = useState<any>({});
  const [newRoleName, setNewRoleName] = useState('');
  const [creatingRole, setCreatingRole] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadingRoles, setLoadingRoles] = useState(true);
  const [loadingData, setLoadingData] = useState(true);
  const [allRolePermissions, setAllRolePermissions] = useState<any[]>([]);

  const buildPermissionState = useCallback((roleName: string, permsList: any[], allRolePerms: any[]) => {
    if (!roleName) return {};
    const rolePerms = allRolePerms.filter((rp: any) => rp.pr_role_name?.toUpperCase() === roleName.toUpperCase());
    const state: any = {};

    permsList.forEach((p: any) => {
      state[p.id] = {
        can_create: false,
        can_view: false,
        can_edit: false,
        can_delete: false,
      };
    });

    rolePerms.forEach((rp: any) => {
      const pId = rp.pr_permission_id || rp.pr_module_id;
      if (pId) {
        state[pId] = {
          can_create: !!rp.pr_can_create,
          can_view: !!rp.pr_can_view,
          can_edit: !!rp.pr_can_edit,
          can_delete: !!rp.pr_can_delete,
        };
      }
    });

    return state;
  }, []);

  const modulesGrouped = useMemo(() => {
    const DEPRECATED_MODULES = new Set(['ADD_EMPLOYEE', 'INCENTIVE', 'ATTENDANCE', 'OT_MANAGEMENT', 'PERMISSION_REPORT', 'SHIFT_DETAILS', 'DEVICE_SETUP', 'LEAVE', 'TRIP']);
    const groups: { [key: string]: any[] } = {};
    
    Object.keys(MODULE_GROUP_MAPPING).forEach(key => {
      groups[key] = [];
    });

    permissions.filter(p => !DEPRECATED_MODULES.has(p.module)).forEach(p => {
      let groupName = 'Other';
      if (p.module) {
        const foundGroup = Object.entries(MODULE_GROUP_MAPPING).find(([_, modules]) => modules.includes(p.module));
        if (foundGroup) {
          groupName = foundGroup[0];
        }
      }
      if (groups[groupName]) {
        groups[groupName].push(p);
      } else {
        groups['Other'].push(p);
      }
    });

    Object.entries(groups).forEach(([groupName, items]) => {
      const order = MODULE_GROUP_MAPPING[groupName];
      if (order && order.length > 0) {
        items.sort((a, b) => order.indexOf(a.module) - order.indexOf(b.module));
      }
    });

    return Object.entries(groups).filter(([_, items]) => items.length > 0);
  }, [permissions]);

  const loadAll = useCallback(async () => {
    try {
      setLoadingRoles(true);
      setLoadingData(true);
      const [rolesRes, permsRes, rolePermsRes] = await Promise.all([
        authenticatedFetch(`/api/roles?t=${Date.now()}`).then(r => r.json()),
        authenticatedFetch(`/api/permissions?t=${Date.now()}`).then(r => r.json()),
        authenticatedFetch(`/api/role-permissions?t=${Date.now()}`).then(r => r.json()),
      ]);

      const rolesList = rolesRes.success && Array.isArray(rolesRes.data) ? rolesRes.data : [];
      const permsList = permsRes.success && Array.isArray(permsRes.data) ? permsRes.data : [];
      const allRP = rolePermsRes.success && Array.isArray(rolePermsRes.data) ? rolePermsRes.data : [];

      setRoles(rolesList);
      setPermissions(permsList);
      setAllRolePermissions(allRP);
      if (onRolesChange) onRolesChange(rolesList);

      if (rolesList.length > 0) {
        let initialRole = rolesList[0];
        if (activeRoleName) {
          const matched = rolesList.find((r: any) => r.name?.toUpperCase() === activeRoleName.toUpperCase());
          if (matched) initialRole = matched;
        }
        setSelectedRole(initialRole);
        setPermissionsState(buildPermissionState(initialRole.name, permsList, allRP));
      }
    } catch (err) {
      console.error('Error loading role permissions data:', err);
    } finally {
      setLoadingRoles(false);
      setLoadingData(false);
    }
  }, [activeRoleName, buildPermissionState, onRolesChange]);

  useEffect(() => {
    loadAll();
  }, []);

  // When activeRoleName prop changes from parent (e.g. user selects role in form above)
  useEffect(() => {
    if (activeRoleName && roles.length > 0) {
      const matched = roles.find((r: any) => r.name?.toUpperCase() === activeRoleName.toUpperCase());
      if (matched && (!selectedRole || selectedRole.id !== matched.id)) {
        setSelectedRole(matched);
        setPermissionsState(buildPermissionState(matched.name, permissions, allRolePermissions));
      }
    }
  }, [activeRoleName, roles, selectedRole, permissions, allRolePermissions, buildPermissionState]);

  const handleSelectRole = (role: any) => {
    setSelectedRole(role);
    setPermissionsState(buildPermissionState(role.name, permissions, allRolePermissions));
    if (onSelectRole) onSelectRole(role);
  };

  const handleCreateRole = async () => {
    if (!newRoleName.trim()) return;
    setCreatingRole(true);
    try {
      const res = await authenticatedFetch('/api/roles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newRoleName.trim().toUpperCase() })
      });
      const data = await res.json();
      if (data.success) {
        const rolesRes = await authenticatedFetch('/api/roles').then(r => r.json());
        if (rolesRes.success && Array.isArray(rolesRes.data)) {
          setRoles(rolesRes.data);
          if (onRolesChange) onRolesChange(rolesRes.data);
          const created = rolesRes.data.find((r: any) => r.name?.toUpperCase() === newRoleName.trim().toUpperCase());
          if (created) {
            handleSelectRole(created);
          }
        }
        setNewRoleName('');
        await showAlert(`Role "${newRoleName.trim().toUpperCase()}" created successfully!`, 'success');
      } else {
        await showAlert(data.message || 'Failed to create role.', 'error');
      }
    } catch (err) {
      console.error('Create role error:', err);
      await showAlert('Failed to create role', 'error');
    } finally {
      setCreatingRole(false);
    }
  };

  const handleAssignPermissions = async () => {
    if (!selectedRole) return;
    setSaving(true);
    try {
      const permissionsArr = Object.entries(permissionsState).map(([permission_id, actions]: any) => ({
        permission_id: Number(permission_id),
        ...actions,
      }));
      const res = await authenticatedFetch('/api/role-permissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role_id: selectedRole.id, permissions: permissionsArr })
      }).then(r => r.json());

      if (res.success) {
        setAllRolePermissions(prev => {
          const otherRoles = prev.filter(rp => rp.pr_role_name?.toUpperCase() !== selectedRole.name?.toUpperCase());
          const newRoleItems = permissionsArr.map((item: any) => ({
            role_id: selectedRole.id,
            pr_role_name: selectedRole.name,
            pr_permission_id: item.permission_id,
            pr_can_view: item.can_view ? 1 : 0,
            pr_can_create: item.can_create ? 1 : 0,
            pr_can_edit: item.can_edit ? 1 : 0,
            pr_can_delete: item.can_delete ? 1 : 0,
          }));
          return [...otherRoles, ...newRoleItems];
        });

        // Broadcast permission updates across the application to reflect immediately in User Management
        try {
          if (typeof window !== 'undefined') {
            localStorage.removeItem('cached_permissions_user');
            window.dispatchEvent(new CustomEvent('permissions-updated', { 
              detail: { roleId: selectedRole.id, roleName: selectedRole.name } 
            }));
            window.dispatchEvent(new CustomEvent('auth-change'));
          }
        } catch {}

        await showAlert(`Permissions for role "${selectedRole.name}" updated successfully!`, 'success');
      } else {
        await showAlert(res.message || 'Failed to update permissions.', 'error');
      }
    } catch (err) {
      console.error('Save permissions error:', err);
      await showAlert('Failed to update permissions.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteRole = async (e: React.MouseEvent, roleId: number, roleName: string) => {
    e.stopPropagation();
    const confirmed = await showConfirm(
      `Are you sure you want to delete the role "${roleName}"? This will remove all permissions and unassign it from all users.`,
      'Delete Role'
    );
    if (!confirmed) return;

    try {
      const res = await authenticatedFetch(`/api/roles?id=${roleId}`, { method: 'DELETE' }).then(r => r.json());
      if (res.success) {
        const remaining = roles.filter(r => r.id !== roleId);
        setRoles(remaining);
        if (onRolesChange) onRolesChange(remaining);
        if (selectedRole?.id === roleId) {
          const nextRole = remaining[0] || null;
          setSelectedRole(nextRole);
          if (nextRole) {
            setPermissionsState(buildPermissionState(nextRole.name, permissions, allRolePermissions));
          }
        }
        await showAlert('Role deleted successfully.', 'success');
      } else {
        await showAlert(res.message || 'Failed to delete role.', 'error');
      }
    } catch (error: any) {
      await showAlert('Failed to delete role', 'error');
    }
  };

  const handleEditRole = async (e: React.MouseEvent, role: any) => {
    e.stopPropagation();
    const newName = await showPrompt('Enter new role name:', role.name, 'Edit Role');
    if (!newName || newName.trim() === '' || newName.trim().toUpperCase() === role.name) return;

    try {
      const res = await authenticatedFetch('/api/roles', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: role.id, name: newName.trim().toUpperCase() })
      }).then(r => r.json());

      if (res.success) {
        const updated = roles.map(r => r.id === role.id ? { ...r, name: newName.trim().toUpperCase() } : r);
        setRoles(updated);
        if (onRolesChange) onRolesChange(updated);
        if (selectedRole?.id === role.id) {
          setSelectedRole({ ...selectedRole, name: newName.trim().toUpperCase() });
        }
        await showAlert('Role updated successfully.', 'success');
      } else {
        await showAlert(res.message || 'Failed to edit role.', 'error');
      }
    } catch (error: any) {
      await showAlert('Failed to edit role', 'error');
    }
  };

  const handleSelectAllColumn = (action: string, checked: boolean) => {
    setPermissionsState((prev: any) => {
      const newState = { ...(prev || {}) };
      (permissions || []).forEach(perm => {
        if (!perm?.id) return;
        if (!newState[perm.id]) {
          newState[perm.id] = { can_view: false, can_create: false, can_edit: false, can_delete: false };
        }
        newState[perm.id] = {
          ...newState[perm.id],
          [action]: checked
        };
      });
      return newState;
    });
  };

  const isColumnAllSelected = (action: string) => {
    if (!permissions || permissions.length === 0) return false;
    return permissions.every(perm => perm?.id && permissionsState[perm.id]?.[action] === true);
  };

  const handleSelectAllRow = (permId: number, checked: boolean) => {
    if (!permId) return;
    setPermissionsState((prev: any) => {
      const newState = { ...(prev || {}) };
      if (!newState[permId]) {
        newState[permId] = { can_view: false, can_create: false, can_edit: false, can_delete: false };
      }
      newState[permId] = {
        ...newState[permId],
        can_view: checked,
        can_create: checked,
        can_edit: checked,
        can_delete: checked,
      };
      return newState;
    });
  };

  const isRowAllSelected = (permId: number) => {
    if (!permId) return false;
    return ['can_view', 'can_create', 'can_edit', 'can_delete'].every(action => permissionsState[permId]?.[action] === true);
  };

  return (
    <div className={`w-full ${className}`} style={{ fontFamily: "'Times New Roman', Times, serif" }}>
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6 items-start">
        {/* Left Column: Role List & Add Role */}
        <div className="lg:col-span-1 bg-white border border-gray-200/90 rounded-2xl p-5 shadow-xs flex flex-col">
          <h2 className="text-lg font-extrabold text-gray-900 mb-4">Roles</h2>

          <div className="space-y-1.5 mb-6 max-h-[520px] overflow-y-auto">
            {loadingRoles ? (
              <div className="py-6 text-center text-sm text-gray-500">
                <div className="w-5 h-5 border-2 border-gray-300 border-t-gray-800 rounded-full animate-spin mx-auto mb-2"></div>
                Loading roles...
              </div>
            ) : roles.length === 0 ? (
              <div className="py-6 text-center text-sm text-gray-400">No roles configured</div>
            ) : (
              roles.map(role => {
                const isSelected = selectedRole?.id === role.id;
                const isSystemRole = role.name?.toUpperCase() === 'OWNER';
                return (
                  <div
                    key={role.id}
                    onClick={() => handleSelectRole(role)}
                    className={`group flex items-center justify-between w-full text-left py-3 px-4 rounded-xl text-base font-bold tracking-wide cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-[#f0f6ff] text-blue-600 shadow-2xs'
                        : 'text-gray-700 hover:bg-gray-50 font-semibold'
                    }`}
                  >
                    <span className="truncate">{role.name}</span>
                    {!isSystemRole && (
                      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity ml-2">
                        {hasPermission('ROLE_PERMISSION', 'edit') && (
                          <button
                            type="button"
                            onClick={(e) => handleEditRole(e, role)}
                            className="p-1 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded transition-colors"
                            title={`Rename ${role.name}`}
                          >
                            <Edit className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {hasPermission('ROLE_PERMISSION', 'delete') && (
                          <button
                            type="button"
                            onClick={(e) => handleDeleteRole(e, role.id, role.name)}
                            className="p-1 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors"
                            title={`Delete ${role.name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Add Role Box */}
          {hasPermission('ROLE_PERMISSION', 'create') && (
            <div className="pt-4 border-t border-gray-100">
              <input
                type="text"
                className="w-full px-4 py-2.5 text-base border border-gray-200 rounded-lg bg-white placeholder-gray-400 focus:outline-none focus:ring-1 focus:ring-blue-500 mb-3 font-normal"
                placeholder="New role name..."
                value={newRoleName}
                onChange={e => setNewRoleName(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleCreateRole();
                  }
                }}
              />
              <button
                type="button"
                onClick={handleCreateRole}
                disabled={creatingRole || !newRoleName.trim()}
                className="w-full py-3 bg-[#64748b] hover:bg-[#475569] text-white text-base font-bold rounded-lg shadow-xs transition-colors text-center disabled:opacity-50 cursor-pointer"
              >
                {creatingRole ? 'Adding...' : 'Add New Role'}
              </button>
            </div>
          )}
        </div>

        {/* Right Column: Role Permissions Matrix */}
        <div className="lg:col-span-3 bg-white border border-gray-200/90 rounded-2xl p-5 sm:p-6 shadow-xs flex flex-col">
          {/* Header for Permissions */}
          <div className="flex items-center justify-between mb-5">
            <h2 className="text-xl sm:text-2xl font-extrabold text-gray-900">
              {selectedRole ? `Permissions for ${selectedRole.name}` : 'Select a Role'}
            </h2>
            {selectedRole && hasPermission('ROLE_PERMISSION', 'edit') && (
              <button
                type="button"
                onClick={handleAssignPermissions}
                disabled={saving}
                className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-base rounded-lg shadow-xs transition-colors flex items-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            )}
          </div>

          {selectedRole ? (
            <div>
              {/* Permissions Matrix Table with Sticky Column Header */}
              <div className="border border-gray-200/90 rounded-xl shadow-2xs bg-white">
                <table className="w-full text-left border-separate border-spacing-0">
                  <thead className="sticky top-0 z-30 bg-white" style={{ position: 'sticky', top: 0, zIndex: 30 }}>
                    <tr className="bg-white">
                      <th
                        className="sticky top-0 z-30 bg-white py-3.5 px-5 text-base sm:text-lg font-extrabold text-gray-900 uppercase tracking-wider border-b-2 border-r border-gray-200 rounded-tl-xl shadow-2xs"
                        style={{ position: 'sticky', top: 0, zIndex: 30 }}
                      >
                        MODULE NAME
                      </th>
                      {['can_view', 'can_create', 'can_edit', 'can_delete'].map((action, idx) => {
                        const label = action.replace('can_', '').toUpperCase();
                        const isColAll = isColumnAllSelected(action);
                        const isLast = idx === 3;
                        return (
                          <th
                            key={action}
                            className={`sticky top-0 z-30 bg-white py-3 px-3 text-center border-b-2 border-r border-gray-200 last:border-r-0 w-28 sm:w-32 shadow-2xs ${
                              isLast ? 'rounded-tr-xl' : ''
                            }`}
                            style={{ position: 'sticky', top: 0, zIndex: 30 }}
                          >
                            <div className="flex flex-col items-center gap-1.5">
                              <span className="text-base sm:text-lg font-extrabold uppercase tracking-wider text-gray-900">
                                {label}
                              </span>
                              <button
                                type="button"
                                disabled={!hasPermission('ROLE_PERMISSION', 'edit')}
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  handleSelectAllColumn(action, !isColAll);
                                }}
                                className={`w-5 h-5 rounded-md border-2 flex items-center justify-center transition-all cursor-pointer ${
                                  isColAll ? 'bg-blue-600 border-blue-600 text-white shadow-2xs' : 'border-gray-400 bg-white hover:border-gray-600'
                                }`}
                                title={`Select all ${label}`}
                              >
                                {isColAll && <Check size={13} strokeWidth={3.5} />}
                              </button>
                            </div>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="bg-white">
                    {loadingData ? (
                      <tr>
                        <td colSpan={5} className="py-12 text-center text-sm text-gray-500">
                          <div className="w-7 h-7 border-2 border-gray-300 border-t-gray-800 rounded-full animate-spin mx-auto mb-2"></div>
                          Loading permissions matrix...
                        </td>
                      </tr>
                    ) : (
                      modulesGrouped.map(([groupName, groupPermissions]) => (
                        <Fragment key={groupName}>
                          <tr className="bg-slate-200/95 border-t border-b border-gray-300">
                            <td colSpan={5} className="px-5 py-2.5 text-lg sm:text-xl font-extrabold text-gray-900 uppercase tracking-wider bg-slate-200/95 border-b border-gray-300">
                              {groupName.toUpperCase()}
                            </td>
                          </tr>
                          {groupPermissions.map(perm => {
                            if (!perm || !perm.id) return null;
                            return (
                              <tr key={perm.id} className="hover:bg-blue-50/20 transition-colors">
                                <td className="py-2.5 px-5 border-b border-r border-gray-100">
                                  <div className="flex items-center gap-3">
                                    <button
                                      type="button"
                                      disabled={!hasPermission('ROLE_PERMISSION', 'edit')}
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        handleSelectAllRow(perm.id, !isRowAllSelected(perm.id));
                                      }}
                                      className={`w-5 h-5 rounded-md border-2 flex items-center justify-center transition-all cursor-pointer ${
                                        isRowAllSelected(perm.id) ? 'bg-blue-600 border-blue-600 text-white shadow-2xs' : 'border-gray-400 bg-white hover:border-gray-600'
                                      }`}
                                      title="Select all actions for this module"
                                    >
                                      {isRowAllSelected(perm.id) && <Check size={13} strokeWidth={3.5} />}
                                    </button>
                                    <span className="text-xs sm:text-sm font-normal text-gray-700">
                                      {MODULE_DISPLAY_LABELS[perm.module] || perm.pr_permission_name}
                                    </span>
                                  </div>
                                </td>
                                {['can_view', 'can_create', 'can_edit', 'can_delete'].map(action => {
                                  const isChecked = !!permissionsState[perm.id]?.[action];
                                  return (
                                    <td key={action} className="py-3 px-3 text-center border-b border-r border-gray-100 last:border-r-0">
                                      <div className="inline-flex items-center justify-center">
                                        <button
                                          type="button"
                                          disabled={!hasPermission('ROLE_PERMISSION', 'edit')}
                                          onClick={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setPermissionsState((prev: any) => {
                                              const current = prev?.[perm.id] || { can_view: false, can_create: false, can_edit: false, can_delete: false };
                                              return {
                                                ...(prev || {}),
                                                [perm.id]: {
                                                  ...current,
                                                  [action]: !isChecked
                                                }
                                              };
                                            });
                                          }}
                                          className={`w-5 h-5 rounded-md border-2 flex items-center justify-center transition-all cursor-pointer ${
                                            isChecked ? 'bg-blue-600 border-blue-600 text-white shadow-2xs' : 'border-gray-400 bg-white hover:border-gray-600'
                                          }`}
                                          title={`${action.replace('can_', '').toUpperCase()}: ${MODULE_DISPLAY_LABELS[perm.module] || perm.pr_permission_name}`}
                                        >
                                          {isChecked && <Check size={13} strokeWidth={3.5} />}
                                        </button>
                                      </div>
                                    </td>
                                  );
                                })}
                              </tr>
                            );
                          })}
                        </Fragment>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="py-16 text-center text-sm text-gray-400">
              Please select a role from the left to view and configure its permissions.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
