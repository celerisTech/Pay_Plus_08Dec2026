'use client';

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import InputFocusFix from "@/components/InputFocusFix";
import { focusOnPrimary } from "@/lib/utils/fixInputFocus";
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from "@/app/utils/authHelper";



interface Rule {
    pr_rule_id: number;
    pr_company_id: number;
    pr_company_name: string;
    pr_max_permissions_count: number;
    pr_permission_penalty_days: number | string;
    pr_late_occurrence_threshold: number;
    pr_early_exit_occurrence_threshold: number;
    pr_is_active: boolean | number;
}

interface RuleHistoryEntry {
    pr_history_id: number;
    pr_company_id: number;
    pr_rule_id: number | null;
    pr_effective_from: string;
    pr_max_permissions_count: number;
    pr_permission_penalty_days: number | string;
    pr_late_occurrence_threshold: number;
    pr_early_exit_occurrence_threshold: number;
    pr_is_active: boolean | number;
}

function getTodayYMD(): string {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function getMonthStartYMD(): string {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}-01`;
}

function formatRuleHistoryDate(ymd: string): string {
    if (!ymd || ymd <= '1970-01-01') return 'Initial Setup';
    const [y, m, d] = ymd.split('-').map(Number);
    if (!y || !m || !d) return ymd;
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function subtractOneDayYMD(ymd: string): string {
    const [y, m, d] = ymd.split('-').map(Number);
    if (!y || !m || !d) return ymd;
    const dt = new Date(y, m - 1, d - 1);
    const yy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
}

function formatTimelinePeriodLabel(
    entry: RuleHistoryEntry,
    index: number,
    sortedDescList: RuleHistoryEntry[]
): string {
    const isBaseline = !entry.pr_effective_from || entry.pr_effective_from <= '1970-01-01';
    if (index === 0) {
        return isBaseline
            ? 'All Dates – Present'
            : `${formatRuleHistoryDate(entry.pr_effective_from)} – Present`;
    }
    const nextNewer = sortedDescList[index - 1];
    const endFormatted = formatRuleHistoryDate(subtractOneDayYMD(nextNewer.pr_effective_from));
    return isBaseline
        ? `Until ${endFormatted}`
        : `${formatRuleHistoryDate(entry.pr_effective_from)} – ${endFormatted}`;
}

/**
 * Normalizes API or optimistic rule fields so numeric cycles and decimal days
 * render consistently across summary cards and table views.
 */
function normalizeRule(rule: Rule): Rule {
    return {
        ...rule,
        pr_rule_id: Number(rule.pr_rule_id),
        pr_company_id: Number(rule.pr_company_id),
        pr_max_permissions_count: Number(rule.pr_max_permissions_count) || 0,
        pr_permission_penalty_days: Number(rule.pr_permission_penalty_days || 0).toFixed(2),
        pr_late_occurrence_threshold: Number(rule.pr_late_occurrence_threshold) || 0,
        pr_early_exit_occurrence_threshold: Number(rule.pr_early_exit_occurrence_threshold) || 0,
        pr_is_active: Boolean(rule.pr_is_active),
    };
}

export default function RulesPage() {
    const { showAlert, showConfirm } = useModal();
    const { hasPermission, loading: permissionsLoading } = usePermissions();
    const [rules, setRules] = useState<Rule[]>([]);
    const [companies, setCompanies] = useState<any[]>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [showForm, setShowForm] = useState(false);
    const [formData, setFormData] = useState<{
        pr_company_id: string;
        pr_max_permissions_count: number | string;
        pr_permission_penalty_days: number | string;
        pr_late_occurrence_threshold: number | string;
        pr_early_exit_occurrence_threshold: number | string;
        pr_is_active: boolean;
    }>({
        pr_company_id: '',
        pr_max_permissions_count: 0,
        pr_permission_penalty_days: 0,
        pr_late_occurrence_threshold: 0,
        pr_early_exit_occurrence_threshold: 0,
        pr_is_active: true
    });
    const [editingRuleId, setEditingRuleId] = useState<number | null>(null);
    const [deleteModalOpen, setDeleteModalOpen] = useState(false);
    const [idToDelete, setIdToDelete] = useState<number | null>(null);
    const [refreshing, setRefreshing] = useState(false);
    const [justUpdated, setJustUpdated] = useState(false);
    const [ruleHistory, setRuleHistory] = useState<RuleHistoryEntry[]>([]);
    const [effectiveFromDate, setEffectiveFromDate] = useState<string>(() => getTodayYMD());
    const [applyAllHistory, setApplyAllHistory] = useState(false);
    const [lastSavedScope, setLastSavedScope] = useState<string | null>(null);

    const selectedCompanyIdRef = useRef(selectedCompanyId);
    selectedCompanyIdRef.current = selectedCompanyId;
    const savingRef = useRef(saving);
    savingRef.current = saving;
    const isRefreshingRef = useRef(false);
    const lastRefreshAtRef = useRef(0);
    const rulesVersionRef = useRef(0);
    const fetchSeqRef = useRef(0);

    const fetchCompanies = useCallback(async () => {
        try {
            const res = await authenticatedFetch('/api/company', { cache: 'no-store' });
            const data = await res.json();
            if (res.ok) {
                setCompanies(data.data || []);
                // Default to first company if available and none selected
                if (data.data && data.data.length > 0) {
                    const defaultId = String(data.data[0].pr_company_id);
                    if (!selectedCompanyIdRef.current) {
                        setSelectedCompanyId(defaultId);
                    }
                    setFormData((prev) => (prev.pr_company_id ? prev : { ...prev, pr_company_id: defaultId }));
                }
            }
        } catch (err) {
            console.error('Failed to fetch companies:', err);
        }
    }, []);

    const fetchRules = useCallback(async (silent = false, force = false) => {
        if (!force && isRefreshingRef.current) return;
        isRefreshingRef.current = true;
        const seq = ++fetchSeqRef.current;
        const versionAtStart = rulesVersionRef.current;
        const companyAtStart = selectedCompanyIdRef.current;

        if (!silent) {
            setLoading(true);
        } else {
            setRefreshing(true);
        }
        try {
            let url = '/api/late-penalty-rules';
            if (companyAtStart) {
                url += `?companyId=${companyAtStart}`;
            }
            const res = await authenticatedFetch(url, { cache: 'no-store' });
            const data = await res.json();
            if (
                res.ok &&
                seq === fetchSeqRef.current &&
                versionAtStart === rulesVersionRef.current &&
                companyAtStart === selectedCompanyIdRef.current
            ) {
                const nextRules: Rule[] = (data.data || []).map(normalizeRule);
                setRules((prev) => (JSON.stringify(prev) === JSON.stringify(nextRules) ? prev : nextRules));
                if (Array.isArray(data.history)) {
                    setRuleHistory(data.history);
                }
                lastRefreshAtRef.current = Date.now();
            }
        } catch (err) {
            console.error('Failed to fetch rules:', err);
        } finally {
            if (seq === fetchSeqRef.current) {
                isRefreshingRef.current = false;
                if (!silent) {
                    setLoading(false);
                } else {
                    setRefreshing(false);
                }
            }
        }
    }, []);

    useEffect(() => {
        fetchCompanies();
    }, [fetchCompanies]);

    useEffect(() => {
        fetchRules(false, true);
    }, [selectedCompanyId, fetchRules]);

    // Auto-refresh rules periodically (when tab is visible) and on window focus/visibility change
    useEffect(() => {
        const AUTO_REFRESH_INTERVAL_MS = 15000;
        const FOCUS_THROTTLE_MS = 2000;

        const runSilentRefresh = () => {
            if (typeof document !== 'undefined' && document.hidden) return;
            if (savingRef.current || isRefreshingRef.current) return;
            fetchRules(true);
        };

        const intervalId = setInterval(runSilentRefresh, AUTO_REFRESH_INTERVAL_MS);

        const handleFocusOrVisible = () => {
            if (typeof document !== 'undefined' && document.hidden) return;
            if (Date.now() - lastRefreshAtRef.current < FOCUS_THROTTLE_MS) return;
            runSilentRefresh();
        };

        window.addEventListener('focus', handleFocusOrVisible);
        document.addEventListener('visibilitychange', handleFocusOrVisible);

        return () => {
            clearInterval(intervalId);
            window.removeEventListener('focus', handleFocusOrVisible);
            document.removeEventListener('visibilitychange', handleFocusOrVisible);
        };
    }, [fetchRules]);

    const editingRule = useMemo(
        () => (editingRuleId ? rules.find((r) => Number(r.pr_rule_id) === Number(editingRuleId)) : undefined),
        [rules, editingRuleId]
    );

    const currentEffectiveScope = applyAllHistory ? 'ALL' : (effectiveFromDate || getTodayYMD());

    const hasChanges = useMemo(() => {
        if (!editingRuleId || !editingRule) return true;
        const fieldsChanged =
            (Number(formData.pr_max_permissions_count) || 0) !== (Number(editingRule.pr_max_permissions_count) || 0) ||
            (Number(formData.pr_permission_penalty_days) || 0) !== (Number(editingRule.pr_permission_penalty_days) || 0) ||
            (Number(formData.pr_late_occurrence_threshold) || 0) !== (Number(editingRule.pr_late_occurrence_threshold) || 0) ||
            (Number(formData.pr_early_exit_occurrence_threshold) || 0) !== (Number(editingRule.pr_early_exit_occurrence_threshold) || 0) ||
            Boolean(formData.pr_is_active) !== Boolean(editingRule.pr_is_active);
        const scopeChangedAfterSave = lastSavedScope !== null && currentEffectiveScope !== lastSavedScope;
        return fieldsChanged || applyAllHistory || scopeChangedAfterSave;
    }, [editingRuleId, editingRule, formData, applyAllHistory, lastSavedScope, currentEffectiveScope]);

    useEffect(() => {
        if (hasChanges) {
            setJustUpdated(false);
        }
    }, [hasChanges]);

    const handleSubmit = async () => {
        const effectiveCompanyId = formData.pr_company_id || selectedCompanyId || (companies[0]?.pr_company_id ? String(companies[0].pr_company_id) : '');
        if (!effectiveCompanyId) {
            await showAlert('Please select a company', 'error');
            return;
        }
        if (!editingRuleId && rules.some(r => Number(r.pr_company_id) === Number(effectiveCompanyId))) {
            await showAlert('A rule already exists for this company. Please edit the existing rule instead of creating a second one.', 'error');
            return;
        }

        const effectiveDatePayload = applyAllHistory ? null : (effectiveFromDate || getTodayYMD());
        const payload = {
            ...formData,
            pr_company_id: effectiveCompanyId,
            pr_max_permissions_count: Number(formData.pr_max_permissions_count) || 0,
            pr_permission_penalty_days: Number(formData.pr_permission_penalty_days) || 0,
            pr_late_occurrence_threshold: Number(formData.pr_late_occurrence_threshold) || 0,
            pr_early_exit_occurrence_threshold: Number(formData.pr_early_exit_occurrence_threshold) || 0,
            pr_is_active: Boolean(formData.pr_is_active),
            recalculateFromDate: effectiveDatePayload,
        };

        const previousRules = rules;
        const previousHistory = ruleHistory;
        const matchedRule = editingRuleId
            ? rules.find((r) => Number(r.pr_rule_id) === Number(editingRuleId))
            : rules.find((r) => Number(r.pr_company_id) === Number(formData.pr_company_id));
        const optimisticId = editingRuleId || matchedRule?.pr_rule_id || -Date.now();
        const optimisticRule = normalizeRule({
            pr_rule_id: optimisticId,
            pr_company_id: Number(formData.pr_company_id),
            pr_company_name: matchedRule?.pr_company_name || memoizedCompanyName,
            pr_max_permissions_count: payload.pr_max_permissions_count,
            pr_permission_penalty_days: payload.pr_permission_penalty_days,
            pr_late_occurrence_threshold: payload.pr_late_occurrence_threshold,
            pr_early_exit_occurrence_threshold: payload.pr_early_exit_occurrence_threshold,
            pr_is_active: payload.pr_is_active,
        });

        // Apply optimistic update immediately so Active Penalty Summary reflects saved values right away
        rulesVersionRef.current += 1;
        setRules((prev) => {
            const idx = prev.findIndex(
                (r) => Number(r.pr_rule_id) === Number(optimisticId) || Number(r.pr_company_id) === Number(optimisticRule.pr_company_id)
            );
            if (idx >= 0) {
                const next = [...prev];
                next[idx] = optimisticRule;
                return next;
            }
            return [...prev, optimisticRule];
        });
        setRuleHistory((prev) => {
            const targetDate = effectiveDatePayload || '1970-01-01';
            const companyIdNum = Number(effectiveCompanyId);
            const nextEntry: RuleHistoryEntry = {
                pr_history_id: -Date.now(),
                pr_company_id: companyIdNum,
                pr_rule_id: optimisticRule.pr_rule_id,
                pr_effective_from: targetDate,
                pr_max_permissions_count: optimisticRule.pr_max_permissions_count,
                pr_permission_penalty_days: optimisticRule.pr_permission_penalty_days,
                pr_late_occurrence_threshold: optimisticRule.pr_late_occurrence_threshold,
                pr_early_exit_occurrence_threshold: optimisticRule.pr_early_exit_occurrence_threshold,
                pr_is_active: optimisticRule.pr_is_active,
            };
            if (!effectiveDatePayload) {
                return [nextEntry];
            }
            const baseList = prev.filter((h) => Number(h.pr_company_id) === companyIdNum);
            const seeded =
                baseList.length === 0 && matchedRule && targetDate > '1970-01-01'
                    ? [{
                        pr_history_id: -Date.now() - 1,
                        pr_company_id: companyIdNum,
                        pr_rule_id: matchedRule.pr_rule_id,
                        pr_effective_from: '1970-01-01',
                        pr_max_permissions_count: matchedRule.pr_max_permissions_count,
                        pr_permission_penalty_days: matchedRule.pr_permission_penalty_days,
                        pr_late_occurrence_threshold: matchedRule.pr_late_occurrence_threshold,
                        pr_early_exit_occurrence_threshold: matchedRule.pr_early_exit_occurrence_threshold,
                        pr_is_active: matchedRule.pr_is_active,
                    }]
                    : baseList;
            const filtered = seeded.filter((h) => h.pr_effective_from !== targetDate);
            return [nextEntry, ...filtered].sort((a, b) =>
                b.pr_effective_from.localeCompare(a.pr_effective_from)
            );
        });

        setJustUpdated(false);
        setSaving(true);
        try {
            const method = editingRuleId ? 'PUT' : 'POST';
            const url = editingRuleId ? `/api/late-penalty-rules?id=${editingRuleId}` : '/api/late-penalty-rules';

            const res = await authenticatedFetch(url, {
                method: method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (res.ok && data.success) {
                rulesVersionRef.current += 1;
                if (data.rule) {
                    const savedRule = normalizeRule(data.rule);
                    setRules((prev) => {
                        const idx = prev.findIndex(
                            (r) =>
                                Number(r.pr_rule_id) === Number(savedRule.pr_rule_id) ||
                                Number(r.pr_rule_id) === Number(optimisticId) ||
                                Number(r.pr_company_id) === Number(savedRule.pr_company_id)
                        );
                        if (idx >= 0) {
                            const next = [...prev];
                            next[idx] = savedRule;
                            return next;
                        }
                        return [...prev, savedRule];
                    });
                    setEditingRuleId(savedRule.pr_rule_id);
                } else {
                    if (data.data?.pr_rule_id) {
                        setEditingRuleId(Number(data.data.pr_rule_id));
                    }
                    await fetchRules(true, true);
                }
                if (Array.isArray(data.history)) {
                    setRuleHistory(data.history);
                }
                setLastSavedScope(currentEffectiveScope);
                setJustUpdated(true);
            } else {
                rulesVersionRef.current += 1;
                setRules(previousRules);
                setRuleHistory(previousHistory);
                await showAlert(data.message || 'Failed to save', 'error');
            }
        } catch (err) {
            rulesVersionRef.current += 1;
            setRules(previousRules);
            setRuleHistory(previousHistory);
            await showAlert('Failed to save', 'error');
        } finally {
            setSaving(false);
        }
    };

    const resetForm = () => {
        setFormData({
            pr_company_id: selectedCompanyId || '',
            pr_max_permissions_count: 0,
            pr_permission_penalty_days: 0,
            pr_late_occurrence_threshold: 0,
            pr_early_exit_occurrence_threshold: 0,
            pr_is_active: true
        });
        setEditingRuleId(null);
        setJustUpdated(false);
        setLastSavedScope(null);
        setEffectiveFromDate(getTodayYMD());
        setApplyAllHistory(false);
    };

    const handleEdit = (rule: Rule) => {
        setFormData({
            pr_company_id: String(rule.pr_company_id),
            pr_max_permissions_count: rule.pr_max_permissions_count,
            pr_permission_penalty_days: rule.pr_permission_penalty_days,
            pr_late_occurrence_threshold: rule.pr_late_occurrence_threshold,
            pr_early_exit_occurrence_threshold: rule.pr_early_exit_occurrence_threshold,
            pr_is_active: Boolean(rule.pr_is_active)
        });
        setEditingRuleId(rule.pr_rule_id);
        setJustUpdated(false);
        setLastSavedScope(null);
        setEffectiveFromDate(getTodayYMD());
        setApplyAllHistory(false);
        setShowForm(true);
    };

    const confirmAndDeleteRule = async (ruleId: number) => {
        if (!(await showConfirm('Are you sure you want to delete this rule? Earlier attendance penalty history will remain untouched.'))) {
            return;
        }
        setIdToDelete(ruleId);
        setSaving(true);
        try {
            const res = await authenticatedFetch(
                `/api/late-penalty-rules?id=${ruleId}&recalculateFromDate=${getTodayYMD()}`,
                { method: 'DELETE' }
            );
            const data = await res.json();
            if (res.ok) {
                rulesVersionRef.current += 1;
                setRules((prev) => prev.filter((r) => Number(r.pr_rule_id) !== Number(ruleId)));
                if (Array.isArray(data.history)) {
                    setRuleHistory(data.history);
                }
                if (Number(editingRuleId) === Number(ruleId)) {
                    resetForm();
                }
                setTimeout(() => focusOnPrimary(), 100);
            }
        } catch (err) {
            console.error(err);
        } finally {
            setSaving(false);
            setIdToDelete(null);
        }
    };

    const handleDelete = async () => {
        if (!idToDelete) return;
        setSaving(true);
        try {
            const res = await authenticatedFetch(
                `/api/late-penalty-rules?id=${idToDelete}&recalculateFromDate=${getTodayYMD()}`,
                { method: 'DELETE' }
            );
            const data = await res.json();
            if (res.ok) {
                rulesVersionRef.current += 1;
                setRules((prev) => prev.filter((r) => Number(r.pr_rule_id) !== Number(idToDelete)));
                if (Array.isArray(data.history)) {
                    setRuleHistory(data.history);
                }
                if (Number(editingRuleId) === Number(idToDelete)) {
                    resetForm();
                }
                setDeleteModalOpen(false);
                setIdToDelete(null);
                setTimeout(() => focusOnPrimary(), 100);
            }
        } catch (err) {
            console.error(err);
        } finally {
            setSaving(false);
        }
    };

    const availableCompanies = useMemo(() => companies.filter(
        c => !rules.some(r => r.pr_company_id === c.pr_company_id) ||
            (editingRuleId && rules.find(r => r.pr_rule_id === editingRuleId)?.pr_company_id === c.pr_company_id)
    ), [companies, rules, editingRuleId]);

    const memoizedCompanyName = useMemo(() => {
        const fromCompanies = companies.find((c) => String(c.pr_company_id) === String(selectedCompanyId))?.pr_company_name || companies[0]?.pr_company_name;
        if (fromCompanies) return fromCompanies;
        const fromRules = rules.find((r) => String(r.pr_company_id) === String(formData.pr_company_id || selectedCompanyId))?.pr_company_name || rules[0]?.pr_company_name;
        return fromRules || 'Loading...';
    }, [companies, rules, selectedCompanyId, formData.pr_company_id]);

    if (permissionsLoading) {
        return <div className="p-8 text-sm text-gray-500">Loading permissions...</div>;
    }

    if (!hasPermission('RULES', 'view')) {
        return (
            <div className="min-h-screen bg-white p-4 md:p-8 flex items-center justify-center">
                <div className="max-w-md w-full text-center">
                    <div className="bg-red-50 p-8 rounded-3xl border border-red-100 shadow-sm">
                        <h2 className="text-2xl font-bold text-gray-900 mb-2">Access Denied</h2>
                        <p className="text-gray-600">You don&apos;t have permission to view Late Penalty Rule.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div id="main-content" className="min-h-screen bg-white p-4 md:p-6 lg:p-8">
            <div className="w-full">
                <div className="mb-8">

                    <div className="mt-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                        <div>
                            <h1 className="text-2xl md:text-3xl font-bold text-gray-900">Late Penalty Rule</h1>
                            <p className="text-gray-600 mt-1 text-sm">Configure permission limits and penalty cycles</p>
                        </div>
                        <div className="flex items-center gap-3">
                            <button
                                type="button"
                                onClick={() => fetchRules(true, true)}
                                disabled={loading || refreshing}
                                title="Refresh rules (auto-refreshes every 15s)"
                                className="p-2.5 bg-white border border-gray-200 rounded-xl text-gray-600 hover:text-blue-600 hover:bg-gray-50 transition-colors disabled:opacity-50"
                            >
                                <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
                            </button>
                            {hasPermission('RULES', 'create') ? (
                                rules.length === 0 ? (
                                    <button onClick={() => { resetForm(); setShowForm(true); }}
                                        className="primary-action px-6 py-3 bg-blue-600 text-white rounded-lg font-semibold text-sm flex items-center gap-2 shadow-sm hover:bg-blue-700 transition-colors">
                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                                        </svg>
                                        Add Rule
                                    </button>
                                ) : (
                                    <span className="px-3.5 py-2.5 bg-emerald-50 text-emerald-700 rounded-lg text-xs font-bold border border-emerald-200 self-center flex items-center gap-1.5" title="Only one rule is needed per company. Use Edit or Delete below.">
                                        <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                                        </svg>
                                        Rule Configured
                                    </span>
                                )
                            ) : (
                                <span className="px-3 py-1 bg-gray-100 text-gray-600 rounded-lg text-sm font-medium border border-gray-200 self-center">
                                    READ ONLY
                                </span>
                            )}
                        </div>
                    </div>
                </div>

                <div className={showForm ? 'grid grid-cols-1 lg:grid-cols-12 gap-6 items-start' : 'space-y-6'}>
                {/* Inline Add/Edit Form */}
                {showForm && (
                    <div className="lg:col-span-6 border border-gray-200 rounded-xl bg-gray-50/90 p-5 shadow-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-4 pb-3 border-b border-gray-200">
                            <div>
                                <h2 className="text-base font-bold text-gray-900">{editingRuleId ? 'Edit Rule' : 'Add New Rule'}</h2>
                                <p className="text-gray-500 text-xs mt-0.5">Configure late and early exit penalty cycle settings</p>
                            </div>
                            <div className="text-[11px] font-semibold text-blue-700 bg-blue-50 border border-blue-200 px-2.5 py-1 rounded-lg">
                                Cycle: Late Every {(Number(formData.pr_max_permissions_count) || 0) + (Number(formData.pr_late_occurrence_threshold) || 0)} &bull; {Number(formData.pr_early_exit_occurrence_threshold) >= 999 ? 'Exit Off' : `Exit Every ${(Number(formData.pr_max_permissions_count) || 0) + (Number(formData.pr_early_exit_occurrence_threshold) || 0)}`}
                            </div>
                        </div>

                        <input type="hidden" value={formData.pr_company_id} />

                        <div className="space-y-3.5">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                                <div>
                                    <label className="block text-xs font-semibold text-gray-700 mb-1.5">Max Free Lates / Exits</label>
                                    <input
                                        type="number"
                                        min="0"
                                        max="30"
                                        value={formData.pr_max_permissions_count}
                                        onChange={(e) => setFormData({ ...formData, pr_max_permissions_count: e.target.value })}
                                        className="w-full h-9 px-3 text-sm border border-gray-300 rounded-lg bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-semibold text-gray-700 mb-1.5">Penalty Days</label>
                                    <input
                                        type="number"
                                        step="0.5"
                                        min="0"
                                        max="5"
                                        value={formData.pr_permission_penalty_days}
                                        onChange={(e) => setFormData({ ...formData, pr_permission_penalty_days: e.target.value })}
                                        className="w-full h-9 px-3 text-sm border border-gray-300 rounded-lg bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-semibold text-gray-700 mb-1.5">Late Threshold</label>
                                    <input
                                        type="number"
                                        min="1"
                                        max="30"
                                        value={formData.pr_late_occurrence_threshold}
                                        onChange={(e) => setFormData({ ...formData, pr_late_occurrence_threshold: e.target.value })}
                                        className="w-full h-9 px-3 text-sm border border-gray-300 rounded-lg bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                                    />
                                </div>
                                <div>
                                    <div className="flex items-center justify-between mb-1.5">
                                        <label className="block text-xs font-semibold text-gray-700">Early Exit Threshold</label>
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setFormData({
                                                    ...formData,
                                                    pr_early_exit_occurrence_threshold:
                                                        Number(formData.pr_early_exit_occurrence_threshold) < 999 ? 999 : 1,
                                                })
                                            }
                                            className="inline-flex items-center gap-1.5 cursor-pointer select-none"
                                        >
                                            <span
                                                className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                                                    Number(formData.pr_early_exit_occurrence_threshold) < 999
                                                        ? 'bg-blue-600'
                                                        : 'bg-gray-300'
                                                }`}
                                            >
                                                <span
                                                    className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform ${
                                                        Number(formData.pr_early_exit_occurrence_threshold) < 999
                                                            ? 'translate-x-3.5'
                                                            : 'translate-x-0.5'
                                                    }`}
                                                />
                                            </span>
                                            <span
                                                className={`text-[11px] font-semibold ${
                                                    Number(formData.pr_early_exit_occurrence_threshold) < 999
                                                        ? 'text-blue-600'
                                                        : 'text-gray-500'
                                                }`}
                                            >
                                                {Number(formData.pr_early_exit_occurrence_threshold) < 999 ? 'Enabled' : 'Disabled'}
                                            </span>
                                        </button>
                                    </div>
                                    {Number(formData.pr_early_exit_occurrence_threshold) < 999 ? (
                                        <input
                                            type="number"
                                            min="1"
                                            max="30"
                                            value={formData.pr_early_exit_occurrence_threshold}
                                            onChange={(e) => setFormData({ ...formData, pr_early_exit_occurrence_threshold: e.target.value })}
                                            className="w-full h-9 px-3 text-sm border border-gray-300 rounded-lg bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                                        />
                                    ) : (
                                        <div className="w-full h-9 px-3 flex items-center text-xs font-medium text-gray-400 border border-gray-200 rounded-lg bg-gray-100">
                                            Early Exit Penalty Disabled
                                        </div>
                                    )}
                                </div>
                            </div>

                            <label
                                htmlFor="isActive"
                                className="w-full h-9 px-3 flex items-center gap-2.5 bg-white border border-gray-300 rounded-lg cursor-pointer select-none hover:bg-gray-50 transition-colors"
                            >
                                <input
                                    type="checkbox"
                                    id="isActive"
                                    checked={formData.pr_is_active}
                                    onChange={(e) => setFormData({ ...formData, pr_is_active: e.target.checked })}
                                    className="w-4 h-4 text-blue-600 rounded"
                                />
                                <span className="text-sm font-medium text-gray-700">Rule is active</span>
                            </label>

                            <div className="bg-white border border-gray-200 rounded-lg p-3 space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <label className="text-xs font-semibold text-gray-700">Effective From</label>
                                    <div className="flex items-center gap-1.5">
                                        <button
                                            type="button"
                                            onClick={() => { setApplyAllHistory(false); setEffectiveFromDate(getTodayYMD()); }}
                                            className={`px-2 py-0.5 text-[11px] font-medium rounded border transition-colors ${!applyAllHistory && effectiveFromDate === getTodayYMD() ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100'}`}
                                        >
                                            Today
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => { setApplyAllHistory(false); setEffectiveFromDate(getMonthStartYMD()); }}
                                            className={`px-2 py-0.5 text-[11px] font-medium rounded border transition-colors ${!applyAllHistory && effectiveFromDate === getMonthStartYMD() ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100'}`}
                                        >
                                            Month Start
                                        </button>
                                    </div>
                                </div>
                                <div className="flex flex-wrap items-center gap-3">
                                    <input
                                        type="date"
                                        max={getTodayYMD()}
                                        value={effectiveFromDate}
                                        disabled={applyAllHistory}
                                        onChange={(e) => setEffectiveFromDate(e.target.value || getTodayYMD())}
                                        className="h-8 px-2.5 text-xs border border-gray-300 rounded-md bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none disabled:opacity-50"
                                    />
                                    <label className="inline-flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer select-none">
                                        <input
                                            type="checkbox"
                                            checked={applyAllHistory}
                                            onChange={(e) => setApplyAllHistory(e.target.checked)}
                                            className="w-3.5 h-3.5 text-blue-600 rounded"
                                        />
                                        <span>Apply to all past records</span>
                                    </label>
                                </div>
                                <p className="text-[11px] text-gray-500">
                                    {applyAllHistory
                                        ? 'Recalculates all historical attendance records using this configuration.'
                                        : `Effective from ${formatRuleHistoryDate(effectiveFromDate)} onwards. Attendance records prior to this date will remain unchanged.`}
                                </p>
                            </div>

                            <p className="text-[11px] text-gray-500">
                                Example: Max 3 + Threshold 1 = Penalty applied on 4th occurrence, then counter resets to 0.
                            </p>

                            <div className="flex items-center gap-2.5 pt-1">
                                {editingRuleId && !hasChanges && justUpdated ? (
                                    <button
                                        type="button"
                                        disabled
                                        className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-sm font-semibold px-5 py-2 rounded-lg cursor-default inline-flex items-center gap-1.5"
                                    >
                                        <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                                        </svg>
                                        Updated
                                    </button>
                                ) : (
                                    <button
                                        onClick={handleSubmit}
                                        disabled={saving || (Boolean(editingRuleId) && !hasChanges && !applyAllHistory && effectiveFromDate === getTodayYMD())}
                                        className="bg-blue-600 text-white text-sm font-semibold px-5 py-2 rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                        {saving ? 'Saving...' : editingRuleId ? 'Update' : 'Add Rule'}
                                    </button>
                                )}
                                <button onClick={() => { setShowForm(false); resetForm(); setTimeout(() => focusOnPrimary(), 100); }} className="px-4 py-2 text-sm bg-white border border-gray-300 text-gray-700 font-semibold rounded-lg hover:bg-gray-100 transition-colors">
                                    {editingRuleId && !hasChanges ? 'Close' : 'Cancel'}
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                <div className={showForm ? 'lg:col-span-6 space-y-4' : 'w-full space-y-4'}>

                {/* Inline Delete Confirmation */}
                {deleteModalOpen && (
                    <div className="mb-6 border border-red-200 rounded-lg bg-red-50 p-5">
                        <div className="flex items-center gap-3 mb-3">
                            <div className="w-10 h-10 bg-red-100 rounded-full flex items-center justify-center flex-shrink-0 text-red-600">
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                                </svg>
                            </div>
                            <div>
                                <h3 className="text-lg font-bold text-gray-900">Delete Rule</h3>
                                <p className="text-gray-600 text-sm">Are you sure? This action cannot be undone.</p>
                            </div>
                        </div>
                        <div className="flex gap-3">
                            <button
                                onClick={handleDelete}
                                disabled={saving}
                                className="bg-red-600 text-white font-bold px-6 py-2 rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50"
                            >
                                {saving ? "Deleting..." : "Yes, Delete"}
                            </button>
                            <button
                                onClick={() => {
                                    setDeleteModalOpen(false);
                                    setIdToDelete(null);
                                    setTimeout(() => focusOnPrimary(), 100);
                                }}
                                className="px-6 py-2 bg-white border border-gray-300 text-gray-700 font-bold rounded-lg hover:bg-gray-100 transition-colors"
                            >
                                Cancel
                            </button>
                        </div>
                    </div>
                )}

                {loading ? (
                    <div className="p-12 text-center">
                        <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
                    </div>
                ) : rules.length > 0 ? (
                    showForm ? (
                        <div className="space-y-4">
                            {rules.map((rule) => (
                                <div key={rule.pr_rule_id} className="border border-gray-200 rounded-xl bg-white p-5 shadow-xs space-y-4">
                                    <div className="flex items-center justify-between gap-3 pb-3 border-b border-gray-100">
                                        <div className="flex items-center gap-2.5">
                                            <h3 className="text-base font-bold text-gray-900">Active Penalty Summary</h3>
                                            <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${rule.pr_is_active ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-700'}`}>
                                                {rule.pr_is_active ? 'Active' : 'Inactive'}
                                            </span>
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                            {hasPermission('RULES', 'edit') && editingRuleId !== rule.pr_rule_id && (
                                                <button
                                                    onClick={() => handleEdit(rule)}
                                                    title="Edit Rule"
                                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-600 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors"
                                                >
                                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
                                                    Edit
                                                </button>
                                            )}
                                            {hasPermission('RULES', 'delete') && (
                                                <button
                                                    onClick={() => confirmAndDeleteRule(rule.pr_rule_id)}
                                                    title="Delete Rule"
                                                    className="p-1.5 text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg transition-colors"
                                                >
                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-2 gap-3">
                                        <div className="bg-blue-50/60 border border-blue-100 rounded-xl p-3.5">
                                            <span className="text-[11px] font-semibold text-blue-700 uppercase tracking-wide block">Max Free Lates / Exits</span>
                                            <span className="text-xl font-bold text-gray-900 mt-1 block">{rule.pr_max_permissions_count}</span>
                                        </div>
                                        <div className="bg-red-50/60 border border-red-100 rounded-xl p-3.5">
                                            <span className="text-[11px] font-semibold text-red-700 uppercase tracking-wide block">Penalty Deduction</span>
                                            <span className="text-xl font-bold text-red-700 mt-1 block">{rule.pr_permission_penalty_days} days</span>
                                        </div>
                                        <div className="bg-gray-50 border border-gray-200/80 rounded-xl p-3.5">
                                            <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wide block">Late Penalty Cycle</span>
                                            <span className="text-base font-bold text-gray-900 mt-1 block">Every {rule.pr_max_permissions_count + rule.pr_late_occurrence_threshold}</span>
                                            <span className="text-[11px] text-gray-500">Threshold: {rule.pr_late_occurrence_threshold}</span>
                                        </div>
                                        <div className="bg-gray-50 border border-gray-200/80 rounded-xl p-3.5">
                                            <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wide block">Early Exit Cycle</span>
                                            {rule.pr_early_exit_occurrence_threshold >= 999 ? (
                                                <>
                                                    <span className="text-base font-bold text-gray-400 mt-1 block">Disabled</span>
                                                    <span className="text-[11px] text-gray-400">Early Exit Penalty Off</span>
                                                </>
                                            ) : (
                                                <>
                                                    <span className="text-base font-bold text-gray-900 mt-1 block">Every {rule.pr_max_permissions_count + rule.pr_early_exit_occurrence_threshold}</span>
                                                    <span className="text-[11px] text-gray-500">Threshold: {rule.pr_early_exit_occurrence_threshold}</span>
                                                </>
                                            )}
                                        </div>
                                    </div>

                                    <p className="text-[11px] text-gray-500 pt-1">
                                        Uses Shift Master Grace In / Grace Out. Counters reset at the start of each month and after each penalty.
                                    </p>

                                    {(() => {
                                        const companyHist = [...ruleHistory]
                                            .filter((h) => Number(h.pr_company_id) === Number(rule.pr_company_id))
                                            .sort((a, b) => b.pr_effective_from.localeCompare(a.pr_effective_from));
                                        if (companyHist.length === 0) return null;
                                        return (
                                            <div className="pt-3 border-t border-gray-100 space-y-1.5">
                                                <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wide block">Rule Timeline</span>
                                                <div className="space-y-1 max-h-32 overflow-y-auto pr-1">
                                                    {companyHist.map((entry, idx) => {
                                                        const isCurrent = idx === 0;
                                                        return (
                                                            <div
                                                                key={`${entry.pr_history_id}-${entry.pr_effective_from}`}
                                                                className={`flex items-center justify-between text-xs border rounded-lg px-2.5 py-1.5 ${isCurrent ? 'bg-blue-50/40 border-blue-200/70' : 'bg-gray-50 border-gray-200/70 opacity-80'}`}
                                                            >
                                                                <div className="flex items-center gap-1.5">
                                                                    <span className="font-medium text-gray-800">
                                                                        {formatTimelinePeriodLabel(entry, idx, companyHist)}
                                                                    </span>
                                                                    {isCurrent && (
                                                                        <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-blue-100 text-blue-700">
                                                                            Current
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                <div className="flex items-center gap-2">
                                                                    <span className="text-[11px] text-gray-500">
                                                                        Max {entry.pr_max_permissions_count} &bull; {Number(entry.pr_permission_penalty_days || 0).toFixed(2)}d
                                                                    </span>
                                                                    {isCurrent ? (
                                                                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${entry.pr_is_active ? 'bg-green-100 text-green-800' : 'bg-gray-200 text-gray-700'}`}>
                                                                            {entry.pr_is_active ? 'Active' : 'Inactive'}
                                                                        </span>
                                                                    ) : (
                                                                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-gray-100 text-gray-600">
                                                                            {entry.pr_is_active ? 'Was Active' : 'Was Inactive'}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                        );
                                    })()}
                                </div>
                            ))}
                        </div>
                    ) : (
                        <>
                            {/* Desktop Table View */}
                            <div className="hidden md:block overflow-x-auto rounded-xl border border-gray-200">
                                <table className="w-full">
                                    <thead className="bg-gray-50">
                                        <tr>
                                            <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase border-r border-gray-200">Max Free</th>
                                            <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase border-r border-gray-200">Penalty Cycle</th>
                                            <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase border-r border-gray-200">Penalty Days</th>
                                            <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase border-r border-gray-200">Status</th>
                                            <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase">Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-200">
                                        {rules.map((rule) => (
                                            <tr key={rule.pr_rule_id} className="hover:bg-gray-50">
                                                <td className="px-6 py-4 border-r border-gray-200"><span className="px-3 py-1 bg-blue-100 text-blue-800 rounded-full text-sm font-medium">{rule.pr_max_permissions_count}</span></td>
                                                <td className="px-6 py-4 border-r border-gray-200">
                                                    <div className="flex flex-col gap-1">
                                                        <span className="text-xs font-medium text-gray-600">Late: Every {rule.pr_max_permissions_count + rule.pr_late_occurrence_threshold}</span>
                                                        <span className="text-xs font-medium text-gray-600">Exit: Every {rule.pr_max_permissions_count + rule.pr_early_exit_occurrence_threshold}</span>
                                                    </div>
                                                </td>
                                                <td className="px-6 py-4 border-r border-gray-200"><span className="px-3 py-1 bg-red-100 text-red-800 rounded-full text-sm font-medium">{rule.pr_permission_penalty_days} days</span></td>
                                                <td className="px-6 py-4 border-r border-gray-200"><span className={`px-3 py-1 rounded-full text-xs font-semibold ${rule.pr_is_active ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-800'}`}>{rule.pr_is_active ? 'Active' : 'Inactive'}</span></td>
                                                <td className="px-6 py-4">
                                                    <div className="flex items-center gap-2">
                                                        {hasPermission('RULES', 'edit') && (
                                                            <button onClick={() => handleEdit(rule)} title="Edit Rule" className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg">
                                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
                                                            </button>
                                                        )}
                                                        {hasPermission('RULES', 'delete') && (
                                                            <button onClick={() => confirmAndDeleteRule(rule.pr_rule_id)} title="Delete Rule" className="p-2 text-red-600 hover:bg-red-50 rounded-lg">
                                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                                                            </button>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>

                            {/* Mobile Cards View */}
                            <div className="block md:hidden divide-y divide-gray-200 border border-gray-200 rounded-xl overflow-hidden bg-white">
                                {rules.map((rule) => (
                                    <div key={`mobile-rule-${rule.pr_rule_id}`} className="p-4 space-y-3">
                                        <div className="flex items-center justify-between">
                                            <span className="font-bold text-gray-900 text-sm">Penalty Rule</span>
                                            <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${rule.pr_is_active ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-800'}`}>
                                                {rule.pr_is_active ? 'Active' : 'Inactive'}
                                            </span>
                                        </div>
                                        <div className="grid grid-cols-2 gap-2 text-xs bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                                            <div>
                                                <span className="text-gray-500 block text-[10px]">Max Free</span>
                                                <span className="font-semibold text-blue-700">{rule.pr_max_permissions_count}</span>
                                            </div>
                                            <div>
                                                <span className="text-gray-500 block text-[10px]">Penalty Days</span>
                                                <span className="font-semibold text-red-700">{rule.pr_permission_penalty_days} days</span>
                                            </div>
                                            <div className="col-span-2 pt-1 border-t border-gray-200/60">
                                                <span className="text-gray-500 block text-[10px]">Penalty Cycle</span>
                                                <span className="font-medium text-gray-800">
                                                    Late: Every {rule.pr_max_permissions_count + rule.pr_late_occurrence_threshold} | Exit: Every {rule.pr_max_permissions_count + rule.pr_early_exit_occurrence_threshold}
                                                </span>
                                            </div>
                                        </div>
                                        <div className="flex items-center justify-end gap-2 pt-1">
                                            {hasPermission('RULES', 'edit') && (
                                                <button onClick={() => handleEdit(rule)} className="px-3 py-1.5 text-xs font-semibold text-blue-600 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100">
                                                    Edit
                                                </button>
                                            )}
                                            {hasPermission('RULES', 'delete') && (
                                                <button onClick={() => confirmAndDeleteRule(rule.pr_rule_id)} className="px-3 py-1.5 text-xs font-semibold text-red-600 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100">
                                                    Delete
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </>
                    )
                ) : (
                    <div className="p-12 text-center border border-gray-200 rounded-xl bg-white">
                        <p className="text-gray-500">No rules configured</p>
                    </div>
                )}
                </div>
                </div>
            </div>
            <InputFocusFix />
        </div>
    );
}
