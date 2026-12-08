'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import { RefreshCw, Save, Search, GitBranch, Plus, Trash2, Layers, Workflow, X, Pencil } from 'lucide-react';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { useModal } from '@/components/ModalProvider';

interface HierarchyEmployee {
    pr_employee_id: number;
    pr_employee_code: string;
    pr_employee_name: string;
    pr_company_id: number | null;
    pr_department_id: number | null;
    pr_designation_id: number | null;
    pr_reporting_to: number | null;
    pr_department_name: string | null;
    pr_designation_name: string | null;
    pr_user_id: number | null;
    pr_role: string | null;
}

interface HierarchyTier {
    pr_tier_id: number;
    pr_tier_level: number;
    pr_tier_name: string;
    pr_description: string | null;
    pr_can_approve_all: number;
    pr_can_approve_subordinates: number;
}

interface WorkflowRule {
    pr_workflow_id: number;
    pr_request_type: string;
    pr_requester_tier_level: number;
    pr_approver_scope: string;
    pr_is_active: number;
}

export default function ApprovalHierarchyPage() {
    const { showAlert } = useModal();
    const [employees, setEmployees] = useState<HierarchyEmployee[]>([]);
    const [tiers, setTiers] = useState<HierarchyTier[]>([]);
    const [workflows, setWorkflows] = useState<WorkflowRule[]>([]);
    const [draftReporting, setDraftReporting] = useState<Record<number, number | null>>({});
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [search, setSearch] = useState('');
    const [departmentFilter, setDepartmentFilter] = useState<string>('ALL');

    // Add Tier state
    const [showAddTier, setShowAddTier] = useState(false);
    const [editingTierId, setEditingTierId] = useState<number | null>(null);
    const [newTierLevel, setNewTierLevel] = useState('4');
    const [newTierName, setNewTierName] = useState('');
    const [newTierDesc, setNewTierDesc] = useState('');
    const [newTierAssignee, setNewTierAssignee] = useState('');
    const [showAssigneeDropdown, setShowAssigneeDropdown] = useState(false);
    const [newCanApproveAll, setNewCanApproveAll] = useState(false);
    const [newCanApproveSub, setNewCanApproveSub] = useState(false);

    // Bulk department assignment state
    const [bulkDept, setBulkDept] = useState('');
    const [bulkManagerId, setBulkManagerId] = useState('');
    const [bulkSaving, setBulkSaving] = useState(false);
    const [bulkSearch, setBulkSearch] = useState('');
    const [selectedBulkIds, setSelectedBulkIds] = useState<number[]>([]);

    const fetchHierarchy = useCallback(async () => {
        setLoading(true);
        try {
            const res = await authenticatedFetch('/api/settings/hierarchy');
            const json = await res.json();
            if (json?.success && Array.isArray(json.data)) {
                setEmployees(json.data);
                setTiers(Array.isArray(json.tiers) ? json.tiers : []);
                setWorkflows(Array.isArray(json.workflows) ? json.workflows : []);
                const initial: Record<number, number | null> = {};
                for (const emp of json.data) {
                    initial[emp.pr_employee_id] = emp.pr_reporting_to ?? null;
                }
                setDraftReporting(initial);
            } else {
                showAlert(json?.error ? `${json.message}: ${json.error}` : (json?.message || 'Failed to load hierarchy'), 'error');
            }
        } catch (err: any) {
            showAlert(err?.message || 'Error loading hierarchy', 'error');
        } finally {
            setLoading(false);
        }
    }, [showAlert]);

    useEffect(() => {
        fetchHierarchy();
    }, [fetchHierarchy]);

    const departments = useMemo(() => {
        const set = new Set<string>();
        for (const emp of employees) {
            if (emp.pr_department_name) set.add(emp.pr_department_name);
        }
        return Array.from(set).sort();
    }, [employees]);

    const changedIds = useMemo(() => {
        const changed: number[] = [];
        for (const emp of employees) {
            const orig = emp.pr_reporting_to ?? null;
            const curr = draftReporting[emp.pr_employee_id] ?? null;
            if (orig !== curr) changed.push(emp.pr_employee_id);
        }
        return changed;
    }, [employees, draftReporting]);

    const getEmployeeTierLevel = useCallback((emp: HierarchyEmployee): number => {
        const role = String(emp.pr_role || 'EMPLOYEE').trim().toUpperCase();
        // 1. Exact or partial match against configured dynamic tiers
        const matched = tiers.find((t) => {
            const tName = t.pr_tier_name.trim().toUpperCase();
            return tName === role || tName.includes(role) || role.includes(tName);
        });
        if (matched) return matched.pr_tier_level;

        // 2. Fallback mapping for common roles
        if (role === 'OWNER' || role === 'SUPERADMIN' || role === 'MASTER') return 1;
        if (role.includes('MANAGER') || role.includes('HEAD') || role === 'ADMIN') return 2;
        return tiers.length > 0 ? Math.max(...tiers.map((t) => t.pr_tier_level)) : 3;
    }, [tiers]);

    const filteredEmployees = useMemo(() => {
        const q = search.trim().toLowerCase();
        return employees
            .filter((emp) => {
                if (departmentFilter !== 'ALL' && emp.pr_department_name !== departmentFilter) {
                    return false;
                }
                if (!q) return true;
                return (
                    (emp.pr_employee_name || '').toLowerCase().includes(q) ||
                    (emp.pr_employee_code || '').toLowerCase().includes(q) ||
                    (emp.pr_department_name || '').toLowerCase().includes(q) ||
                    (emp.pr_designation_name || '').toLowerCase().includes(q)
                );
            })
            .sort((a, b) => {
                const tierDiff = getEmployeeTierLevel(a) - getEmployeeTierLevel(b);
                if (tierDiff !== 0) return tierDiff;
                return (a.pr_employee_name || '').localeCompare(b.pr_employee_name || '');
            });
    }, [employees, search, departmentFilter, getEmployeeTierLevel]);

    const handleChangeReporting = (empId: number, value: string) => {
        const parsed = value === '' ? null : Number(value);
        setDraftReporting((prev) => ({ ...prev, [empId]: parsed }));
    };

    const handleSave = async () => {
        if (changedIds.length === 0) return;
        setSaving(true);
        try {
            const updates = changedIds.map((id) => ({
                employeeId: id,
                reportingTo: draftReporting[id] ?? null,
            }));
            const res = await authenticatedFetch('/api/settings/hierarchy', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ updates }),
            });
            const json = await res.json();
            if (json?.success) {
                showAlert(json.message || 'Approval hierarchy saved', 'success');
                await fetchHierarchy();
            } else {
                showAlert(json?.message || 'Failed to save hierarchy', 'error');
            }
        } catch (err: any) {
            showAlert(err?.message || 'Error saving hierarchy', 'error');
        } finally {
            setSaving(false);
        }
    };

    const handleAddTier = async () => {
        if (!newTierName.trim()) {
            showAlert('Please enter a tier name', 'error');
            return;
        }
        try {
            const cleanDesc = newTierDesc
                .split('·')
                .map((part) => part.trim())
                .filter((part) => part && !/^Assigned:/i.test(part))
                .join(' · ');

            const finalDesc = [
                newTierAssignee ? `Assigned: ${newTierAssignee}` : '',
                cleanDesc,
            ]
                .filter(Boolean)
                .join(' · ');

            const isEdit = editingTierId !== null;
            const res = await authenticatedFetch('/api/settings/hierarchy', {
                method: isEdit ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(
                    isEdit
                        ? {
                              action: 'UPDATE_TIER',
                              tierId: editingTierId,
                              tierLevel: Number(newTierLevel),
                              tierName: newTierName.trim(),
                              description: finalDesc,
                          }
                        : {
                              action: 'ADD_TIER',
                              tierLevel: Number(newTierLevel),
                              tierName: newTierName.trim(),
                              description: finalDesc,
                              canApproveAll: newCanApproveAll,
                              canApproveSubordinates: newCanApproveSub,
                          }
                ),
            });
            const json = await res.json();
            if (json?.success) {
                setShowAddTier(false);
                setEditingTierId(null);
                setNewTierName('');
                setNewTierDesc('');
                setNewTierAssignee('');
                await fetchHierarchy();
            } else {
                showAlert(json?.message || 'Failed to add tier', 'error');
            }
        } catch (err: any) {
            showAlert(err?.message || 'Error adding tier', 'error');
        }
    };

    const handleDeleteTier = async (tierId: number) => {
        try {
            const res = await authenticatedFetch(`/api/settings/hierarchy?tierId=${tierId}`, {
                method: 'DELETE',
            });
            const json = await res.json();
            if (json?.success) {
                await fetchHierarchy();
            } else {
                showAlert(json?.message || 'Failed to delete tier', 'error');
            }
        } catch (err: any) {
            showAlert(err?.message || 'Error deleting tier', 'error');
        }
    };

    const handleUpdateTierLevel = async (tierId: number, newLevel: number) => {
        try {
            const res = await authenticatedFetch('/api/settings/hierarchy', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'UPDATE_TIER',
                    tierId,
                    tierLevel: newLevel,
                }),
            });
            const json = await res.json();
            if (json?.success) {
                await fetchHierarchy();
            } else {
                showAlert(json?.message || 'Failed to update tier level', 'error');
            }
        } catch (err: any) {
            showAlert(err?.message || 'Error updating tier level', 'error');
        }
    };

    const bulkDeptEmployees = useMemo(() => {
        if (!bulkDept) return [];
        const q = bulkSearch.trim().toLowerCase();
        return employees.filter((emp) => {
            if (emp.pr_department_name !== bulkDept) return false;
            if (!q) return true;
            return (
                (emp.pr_employee_name || '').toLowerCase().includes(q) ||
                String(emp.pr_employee_id).includes(q)
            );
        });
    }, [employees, bulkDept, bulkSearch]);

    const handleBulkDepartmentChange = (dept: string) => {
        setBulkDept(dept);
        setBulkSearch('');
        if (!dept) {
            setSelectedBulkIds([]);
            return;
        }
        const ids = employees
            .filter((emp) => emp.pr_department_name === dept && emp.pr_employee_id > 0)
            .map((emp) => emp.pr_employee_id);
        setSelectedBulkIds(ids);
    };

    const handleBulkDepartmentAssign = async () => {
        if (!bulkDept || selectedBulkIds.length === 0) {
            showAlert('Please select a department and at least one employee', 'error');
            return;
        }
        setBulkSaving(true);
        try {
            const res = await authenticatedFetch('/api/settings/hierarchy', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'BULK_DEPARTMENT',
                    departmentName: bulkDept,
                    reportingTo: bulkManagerId ? Number(bulkManagerId) : null,
                    employeeIds: selectedBulkIds,
                }),
            });
            const json = await res.json();
            if (json?.success) {
                showAlert(json.message || 'Department reporting updated', 'success');
                await fetchHierarchy();
            } else {
                showAlert(json?.message || 'Failed to update department reporting', 'error');
            }
        } catch (err: any) {
            showAlert(err?.message || 'Error updating department reporting', 'error');
        } finally {
            setBulkSaving(false);
        }
    };

    const handleUpdateWorkflow = async (wf: WorkflowRule, newScope: string, newActive: boolean) => {
        try {
            const res = await authenticatedFetch('/api/settings/hierarchy', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'UPDATE_WORKFLOW',
                    workflowId: wf.pr_workflow_id,
                    approverScope: newScope,
                    isActive: newActive,
                }),
            });
            const json = await res.json();
            if (json?.success) {
                await fetchHierarchy();
            } else {
                showAlert(json?.message || 'Failed to update workflow', 'error');
            }
        } catch (err: any) {
            showAlert(err?.message || 'Error updating workflow', 'error');
        }
    };

    return (
        <div className="w-full py-4 sm:py-5 px-2 sm:px-3 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
                        <GitBranch className="w-6 h-6 text-blue-600" />
                        Dynamic Approval Hierarchy &amp; Workflow
                    </h1>
                </div>
                <div className="flex items-center gap-2">
                    <button
                        onClick={fetchHierarchy}
                        disabled={loading}
                        className="px-3 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 flex items-center gap-1.5 disabled:opacity-50"
                    >
                        <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                        Refresh
                    </button>
                </div>
            </div>

            {/* Hierarchy Overview Org-Chart */}
            <div className="bg-amber-50/30 border border-amber-200/80 rounded-xl p-5 shadow-sm space-y-5">
                <div className="flex items-center justify-between">
                    <h2 className="text-base font-semibold text-gray-900 flex items-center gap-2">
                        <GitBranch className="w-5 h-5 text-amber-600" />
                        Hierarchy Overview
                    </h2>
                    <button
                        onClick={() => {
                            if (showAddTier) {
                                setShowAddTier(false);
                            } else {
                                setEditingTierId(null);
                                setNewTierLevel('');
                                setNewTierName('');
                                setNewTierAssignee('');
                                setNewTierDesc('');
                                setShowAddTier(true);
                            }
                        }}
                        className="px-3 py-1.5 text-xs font-medium text-white bg-amber-600 rounded-lg hover:bg-amber-700 flex items-center gap-1"
                    >
                        <Plus className="w-3.5 h-3.5" />
                        Add Level
                    </button>
                </div>

                {showAddTier && (
                    <div className="relative p-3 pt-4 bg-white border border-amber-200 rounded-lg grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                        <button
                            onClick={() => setShowAddTier(false)}
                            className="absolute top-2 right-2 text-gray-400 hover:text-gray-700 p-1 rounded"
                            title="Close"
                        >
                            <X className="w-4 h-4" />
                        </button>
                        <div className="sm:col-span-1">
                            <label className="block text-xs text-gray-600 mb-1">Level</label>
                            <input
                                type="number"
                                min={1}
                                value={newTierLevel}
                                onChange={(e) => setNewTierLevel(e.target.value)}
                                className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded-lg bg-white"
                            />
                        </div>
                        <div className="sm:col-span-3">
                            <label className="block text-xs text-gray-600 mb-1">Tier Name</label>
                            <input
                                type="text"
                                placeholder="e.g., Dev Manager"
                                value={newTierName}
                                onChange={(e) => setNewTierName(e.target.value)}
                                className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded-lg bg-white"
                            />
                        </div>
                        <div className="sm:col-span-3 relative">
                            <label className="block text-xs text-gray-600 mb-1">Assign To (Optional)</label>
                            <input
                                type="text"
                                placeholder="Search employee name..."
                                value={newTierAssignee}
                                onFocus={() => setShowAssigneeDropdown(true)}
                                onBlur={() => setTimeout(() => setShowAssigneeDropdown(false), 150)}
                                onChange={(e) => {
                                    setNewTierAssignee(e.target.value);
                                    setShowAssigneeDropdown(true);
                                }}
                                className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                            />
                            {showAssigneeDropdown && (
                                <div className="absolute z-30 mt-1 w-full bg-white border border-gray-200 rounded-lg shadow-lg max-h-52 overflow-y-auto divide-y divide-gray-100">
                                    {employees
                                        .filter((emp) => {
                                            const q = newTierAssignee.trim().toLowerCase();
                                            if (!q) return true;
                                            return (
                                                (emp.pr_employee_name || '').toLowerCase().includes(q) ||
                                                String(emp.pr_employee_id).includes(q)
                                            );
                                        })
                                        .map((emp) => (
                                            <button
                                                key={emp.pr_employee_id}
                                                type="button"
                                                onMouseDown={(e) => {
                                                    e.preventDefault();
                                                    setNewTierAssignee(emp.pr_employee_name);
                                                    setShowAssigneeDropdown(false);
                                                }}
                                                className="w-full px-3 py-2 text-left text-sm hover:bg-amber-50 flex items-center justify-between transition-colors"
                                            >
                                                <span className="font-medium text-gray-900 truncate">
                                                    {emp.pr_employee_id > 0 && (
                                                        <span className="text-xs font-semibold text-gray-500 mr-1.5">
                                                            {emp.pr_employee_id} -
                                                        </span>
                                                    )}
                                                    {emp.pr_employee_name}
                                                </span>
                                                <span className="text-xs text-gray-500 ml-2 shrink-0">
                                                    {emp.pr_role || 'EMPLOYEE'}
                                                </span>
                                            </button>
                                        ))}
                                </div>
                            )}
                        </div>
                        <div className="sm:col-span-3">
                            <label className="block text-xs text-gray-600 mb-1">Description</label>
                            <input
                                type="text"
                                placeholder="Approval scope..."
                                value={newTierDesc}
                                onChange={(e) => setNewTierDesc(e.target.value)}
                                className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded-lg bg-white"
                            />
                        </div>
                        <div className="sm:col-span-2">
                            <button
                                onClick={handleAddTier}
                                className="w-full px-3 py-1.5 text-sm font-medium text-white bg-amber-600 rounded-lg hover:bg-amber-700"
                            >
                                Save Level
                            </button>
                        </div>
                    </div>
                )}

                {tiers.length === 0 ? (
                    <div className="text-xs text-gray-500 italic text-center py-4">
                        No hierarchy tiers configured. Click &quot;+ Add Tier&quot; to create one.
                    </div>
                ) : (
                    <div className="flex flex-col items-center space-y-2 py-2">
                        {Object.entries(
                            tiers.reduce((acc, t) => {
                                const lvl = t.pr_tier_level;
                                if (!acc[lvl]) acc[lvl] = [];
                                acc[lvl].push(t);
                                return acc;
                            }, {} as Record<number, HierarchyTier[]>)
                        )
                            .sort(([a], [b]) => Number(a) - Number(b))
                            .map(([level, levelTiers], idx, arr) => (
                                <div key={level} className="flex flex-col items-center w-full">
                                    <div className="flex flex-wrap justify-center gap-4 w-full">
                                        {levelTiers.map((tier) => (
                                            <div
                                                key={tier.pr_tier_id}
                                                className={`relative rounded-xl px-6 py-3 shadow-sm text-center min-w-[220px] max-w-xs border ${
                                                    tier.pr_tier_level === 1
                                                        ? 'bg-amber-50 border-amber-300'
                                                        : 'bg-white border-amber-200'
                                                }`}
                                            >
                                                <div className="absolute top-2 right-2 flex items-center gap-1">
                                                    <button
                                                        onClick={() => {
                                                            setEditingTierId(tier.pr_tier_id);
                                                            setNewTierLevel(String(tier.pr_tier_level));
                                                            setNewTierName(tier.pr_tier_name);
                                                            const rawDesc = tier.pr_description || '';
                                                            const assignedMatch = rawDesc.match(/Assigned:\s*([^·]+)/i);
                                                            const remainingDesc = rawDesc
                                                                .split('·')
                                                                .map((part: string) => part.trim())
                                                                .filter((part: string) => part && !/^Assigned:/i.test(part))
                                                                .join(' · ');
                                                            setNewTierAssignee(assignedMatch?.[1]?.trim() || '');
                                                            setNewTierDesc(remainingDesc);
                                                            setShowAddTier(true);
                                                        }}
                                                        className="text-gray-400 hover:text-blue-600 p-1"
                                                        title="Edit tier"
                                                    >
                                                        <Pencil className="w-3.5 h-3.5" />
                                                    </button>
                                                    <button
                                                        onClick={() => handleDeleteTier(tier.pr_tier_id)}
                                                        className="text-gray-400 hover:text-red-600 p-1"
                                                        title="Delete tier"
                                                    >
                                                        <Trash2 className="w-3.5 h-3.5" />
                                                    </button>
                                                </div>
                                                <div className="text-sm font-bold text-gray-900 pr-12">
                                                    Level {tier.pr_tier_level}: {tier.pr_tier_name}
                                                </div>
                                                {tier.pr_description && (
                                                    <div className="text-xs text-amber-800 mt-0.5">{tier.pr_description}</div>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                    {idx < arr.length - 1 && (
                                        <div className="w-px h-5 bg-amber-400 my-1" />
                                    )}
                                </div>
                            ))}
                    </div>
                )}
            </div>

            {/* Department-wise Bulk Reporting To Assignment */}
            <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm space-y-3">
                <div>
                    <h2 className="text-base font-semibold text-gray-900">Department-wise Bulk Reporting To</h2>
                    <p className="text-xs text-gray-500 mt-0.5">
                        Assign a Reporting Manager to all employees in a department at once.
                    </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                    <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">Department</label>
                        <select
                            value={bulkDept}
                            onChange={(e) => handleBulkDepartmentChange(e.target.value)}
                            className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white"
                        >
                            <option value="">-- Select Department --</option>
                            {departments.map((d) => (
                                <option key={d} value={d}>
                                    {d}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">Reporting To (Manager / Owner)</label>
                        <select
                            value={bulkManagerId}
                            onChange={(e) => setBulkManagerId(e.target.value)}
                            className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg bg-white"
                        >
                            <option value="">-- Clear (None / Top Level) --</option>
                            {(() => {
                                const assignedNames = new Set<string>();
                                for (const t of tiers) {
                                    const desc = t.pr_description || '';
                                    const match = desc.match(/Assigned:\s*([^·]+)/i);
                                    if (match && match[1]) {
                                        assignedNames.add(match[1].trim().toLowerCase());
                                    }
                                }
                                const list = assignedNames.size > 0
                                    ? employees.filter((emp) =>
                                          assignedNames.has((emp.pr_employee_name || '').trim().toLowerCase())
                                      )
                                    : employees;
                                return list.map((emp) => (
                                    <option key={emp.pr_employee_id} value={emp.pr_employee_id}>
                                        {emp.pr_employee_id > 0 ? `${emp.pr_employee_id} - ` : ''}{emp.pr_employee_name} ({emp.pr_role || 'EMPLOYEE'})
                                    </option>
                                ));
                            })()}
                        </select>
                    </div>
                    <button
                        onClick={handleBulkDepartmentAssign}
                        disabled={bulkSaving || !bulkDept || selectedBulkIds.length === 0}
                        className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50"
                    >
                        {bulkSaving ? 'Applying...' : `Apply to Selected (${selectedBulkIds.length})`}
                    </button>
                </div>

                {bulkDept && (
                    <div className="mt-3 border border-gray-200 rounded-lg overflow-hidden">
                        <div className="p-2.5 bg-gray-50 border-b border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <label className="inline-flex items-center gap-2 text-xs font-medium text-gray-700 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={
                                        bulkDeptEmployees.length > 0 &&
                                        bulkDeptEmployees.every((e) => selectedBulkIds.includes(e.pr_employee_id))
                                    }
                                    onChange={(e) => {
                                        if (e.target.checked) {
                                            setSelectedBulkIds(bulkDeptEmployees.map((emp) => emp.pr_employee_id));
                                        } else {
                                            setSelectedBulkIds([]);
                                        }
                                    }}
                                    className="rounded border-gray-300 text-blue-600"
                                />
                                Select All ({bulkDeptEmployees.length})
                            </label>
                            <div className="relative w-full sm:w-64">
                                <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                                <input
                                    type="text"
                                    value={bulkSearch}
                                    onChange={(e) => setBulkSearch(e.target.value)}
                                    placeholder="Search employee..."
                                    className="w-full pl-8 pr-2.5 py-1 text-xs border border-gray-300 rounded bg-white"
                                />
                            </div>
                        </div>
                        <div className="max-h-56 overflow-y-auto divide-y divide-gray-100">
                            {bulkDeptEmployees.length === 0 ? (
                                <div className="p-4 text-center text-xs text-gray-500">No employees found in {bulkDept}.</div>
                            ) : (
                                bulkDeptEmployees.map((emp) => {
                                    const checked = selectedBulkIds.includes(emp.pr_employee_id);
                                    const currentMgr = employees.find((m) => m.pr_employee_id === emp.pr_reporting_to);
                                    return (
                                        <label
                                            key={emp.pr_employee_id}
                                            className="flex items-center justify-between px-3 py-2 text-sm hover:bg-blue-50/40 cursor-pointer"
                                        >
                                            <span className="flex items-center gap-2.5">
                                                <input
                                                    type="checkbox"
                                                    checked={checked}
                                                    onChange={(e) => {
                                                        if (e.target.checked) {
                                                            setSelectedBulkIds((prev) => [...prev, emp.pr_employee_id]);
                                                        } else {
                                                            setSelectedBulkIds((prev) => prev.filter((id) => id !== emp.pr_employee_id));
                                                        }
                                                    }}
                                                    className="rounded border-gray-300 text-blue-600"
                                                />
                                                <span className="text-xs font-semibold text-gray-500">{emp.pr_employee_id} -</span>
                                                <span className="font-medium text-gray-900">{emp.pr_employee_name}</span>
                                            </span>
                                            <span className="text-xs text-gray-500">
                                                {currentMgr ? `Reports to: ${currentMgr.pr_employee_name}` : 'Unassigned'}
                                            </span>
                                        </label>
                                    );
                                })
                            )}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
