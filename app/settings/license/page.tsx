'use client';

import { useCallback, useEffect, useState } from 'react';
import {
    Calendar,
    Clock,
    History,
    KeyRound,
    Mail,
    Phone,
    ShieldAlert,
    ShieldCheck,
} from 'lucide-react';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import InputFocusFix from '@/components/InputFocusFix';

interface LicenseHistoryItem {
    id: number;
    licenseKey: string;
    startDate: string | null;
    endDate: string | null;
    validationDays: number;
    daysRemaining: number;
    isActive: boolean;
    status: 'ACTIVE' | 'EXPIRING_SOON' | 'EXPIRED' | 'REPLACED';
    alertLevel: string;
    createdAt: string | null;
}

function formatDisplayDate(value: string | null | undefined): string {
    if (!value) return '-';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '-';
    return d.toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
    });
}

function getStatusBadge(status: LicenseHistoryItem['status']) {
    switch (status) {
        case 'ACTIVE':
            return 'bg-emerald-100 text-emerald-800 border border-emerald-300';
        case 'EXPIRING_SOON':
            return 'bg-amber-100 text-amber-800 border border-amber-300';
        case 'EXPIRED':
            return 'bg-red-100 text-red-800 border border-red-300';
        default:
            return 'bg-slate-100 text-slate-700 border border-slate-300';
    }
}

export default function LicenseManagementPage() {
    const { hasPermission, loading: permissionsLoading } = usePermissions();

    const [loading, setLoading] = useState(true);
    const [companyName, setCompanyName] = useState('');
    const [activeLicense, setActiveLicense] = useState<LicenseHistoryItem | null>(null);
    const [history, setHistory] = useState<LicenseHistoryItem[]>([]);
    const [fetchError, setFetchError] = useState('');

    const canView = hasPermission('LICENSE', 'view') || hasPermission('COMPANY', 'view');

    const fetchHistory = useCallback(async () => {
        setLoading(true);
        setFetchError('');
        try {
            const res = await authenticatedFetch('/api/license/history', { cache: 'no-store' });
            const data = await res.json();
            if (!res.ok || !data?.success) {
                setFetchError(data?.message || 'Failed to load license details.');
                return;
            }
            setCompanyName(data.companyName || '');
            setActiveLicense(data.activeLicense || null);
            setHistory(Array.isArray(data.history) ? data.history : []);
        } catch (err: unknown) {
            setFetchError(err instanceof Error ? err.message : 'Unable to fetch license details.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        if (permissionsLoading) return;
        if (canView) {
            void fetchHistory();
        } else {
            setLoading(false);
        }
    }, [permissionsLoading, canView, fetchHistory]);

    useEffect(() => {
        const handleCompanySwitch = () => {
            void fetchHistory();
        };
        window.addEventListener('company-switched', handleCompanySwitch);
        return () => window.removeEventListener('company-switched', handleCompanySwitch);
    }, [fetchHistory]);

    if (!permissionsLoading && !canView) {
        return (
            <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
                <div className="bg-white border border-slate-200 rounded-2xl p-8 max-w-md w-full text-center shadow-sm">
                    <ShieldAlert className="w-12 h-12 text-red-500 mx-auto mb-3" />
                    <h2 className="text-lg font-bold text-slate-900 mb-1">Access Denied</h2>
                    <p className="text-sm text-slate-600">You do not have permission to view License Management.</p>
                </div>
            </div>
        );
    }

    const totalDays = activeLicense?.validationDays || 0;
    const remainingDays = activeLicense?.daysRemaining || 0;
    const progressPct = totalDays > 0 ? Math.min(100, Math.max(0, Math.round((remainingDays / totalDays) * 100))) : 0;

    return (
        <div className="min-h-full w-full bg-slate-50/70 p-2 sm:p-3 pb-16">
            <div className="w-full space-y-4">
                {/* Header */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs">
                    <div className="flex items-center gap-2">
                        <ShieldCheck className="w-5 h-5 text-blue-600" />
                        <h1 className="text-lg sm:text-xl font-bold text-slate-900">License Management</h1>
                        {companyName && (
                            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                                {companyName}
                            </span>
                        )}
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                        View active license validity, start &amp; end dates, validation days, and full license history.
                    </p>
                </div>

                {fetchError && (
                    <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm font-medium">
                        {fetchError}
                    </div>
                )}

                {/* Active License Summary Cards */}
                {loading ? (
                    <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
                        Loading license details...
                    </div>
                ) : (
                    <>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs">
                                <div className="flex items-center justify-between mb-2">
                                    <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Active License Key</span>
                                    <KeyRound className="w-4 h-4 text-blue-600" />
                                </div>
                                <div className="text-sm sm:text-base font-bold text-slate-900 break-all">
                                    {activeLicense?.licenseKey || 'No Active License'}
                                </div>
                                {activeLicense && (
                                    <span className={`inline-block mt-2 px-2 py-0.5 rounded text-[11px] font-bold ${getStatusBadge(activeLicense.status)}`}>
                                        {activeLicense.status.replace('_', ' ')}
                                    </span>
                                )}
                            </div>

                            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs">
                                <div className="flex items-center justify-between mb-2">
                                    <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Start Date</span>
                                    <Calendar className="w-4 h-4 text-emerald-600" />
                                </div>
                                <div className="text-base font-bold text-slate-900">
                                    {formatDisplayDate(activeLicense?.startDate)}
                                </div>
                                <p className="text-xs text-slate-500 mt-1">Activated on</p>
                            </div>

                            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs">
                                <div className="flex items-center justify-between mb-2">
                                    <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">End Date</span>
                                    <Calendar className="w-4 h-4 text-red-500" />
                                </div>
                                <div className="text-base font-bold text-slate-900">
                                    {formatDisplayDate(activeLicense?.endDate)}
                                </div>
                                <p className="text-xs text-slate-500 mt-1">Expiry date</p>
                            </div>

                            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs">
                                <div className="flex items-center justify-between mb-2">
                                    <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Validation</span>
                                    <Clock className="w-4 h-4 text-indigo-600" />
                                </div>
                                <div className="flex items-baseline gap-2">
                                    <span className="text-base font-bold text-slate-900">
                                        {totalDays} Day{totalDays !== 1 ? 's' : ''}
                                    </span>
                                    <span className={`text-xs font-semibold ${
                                        activeLicense?.status === 'EXPIRED'
                                            ? 'text-red-600'
                                            : remainingDays <= 7
                                            ? 'text-amber-600'
                                            : 'text-emerald-600'
                                    }`}>
                                        ({activeLicense?.status === 'EXPIRED' ? 'Expired' : `${remainingDays} left`})
                                    </span>
                                </div>
                                <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden mt-2.5">
                                    <div
                                        className={`h-full rounded-full transition-all ${
                                            activeLicense?.status === 'EXPIRED'
                                                ? 'bg-red-500'
                                                : remainingDays <= 7
                                                ? 'bg-amber-500'
                                                : 'bg-emerald-500'
                                        }`}
                                        style={{ width: `${progressPct}%` }}
                                    />
                                </div>
                            </div>
                        </div>

                        {/* License History Table */}
                        <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
                            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50/70">
                                <div className="flex items-center gap-2">
                                    <History className="w-4 h-4 text-slate-700" />
                                    <h2 className="text-sm font-bold text-slate-900">License History</h2>
                                </div>
                                <span className="text-xs font-semibold text-slate-500">
                                    {history.length} Record{history.length !== 1 ? 's' : ''}
                                </span>
                            </div>

                            {history.length === 0 ? (
                                <div className="p-8 text-center text-sm text-slate-500">
                                    No license records found for this company.
                                </div>
                            ) : (
                                <div className="overflow-x-auto">
                                    <table className="w-full text-left border-collapse">
                                        <thead>
                                            <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                                                <th className="px-4 py-2.5 text-center w-16">S.No</th>
                                                <th className="px-4 py-2.5">License Key</th>
                                                <th className="px-4 py-2.5">Start Date</th>
                                                <th className="px-4 py-2.5">End Date</th>
                                                <th className="px-4 py-2.5 text-center">Validation Days</th>
                                                <th className="px-4 py-2.5 text-center">Remaining</th>
                                                <th className="px-4 py-2.5 text-center">Status</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-200 text-sm">
                                            {history.map((item, idx) => (
                                                <tr key={item.id} className="hover:bg-slate-50/80 transition-colors">
                                                    <td className="px-4 py-2.5 text-center text-slate-600 font-medium">
                                                        {idx + 1}
                                                    </td>
                                                    <td className="px-4 py-2.5 font-mono text-xs sm:text-sm font-bold text-slate-900">
                                                        {item.licenseKey}
                                                    </td>
                                                    <td className="px-4 py-2.5 text-slate-700">
                                                        {formatDisplayDate(item.startDate)}
                                                    </td>
                                                    <td className="px-4 py-2.5 text-slate-700">
                                                        {formatDisplayDate(item.endDate)}
                                                    </td>
                                                    <td className="px-4 py-2.5 text-center font-semibold text-slate-800">
                                                        {item.validationDays} Day{item.validationDays !== 1 ? 's' : ''}
                                                    </td>
                                                    <td className="px-4 py-2.5 text-center font-semibold text-slate-700">
                                                        {item.isActive
                                                            ? item.status === 'EXPIRED'
                                                                ? '0 Days'
                                                                : `${item.daysRemaining} Day${item.daysRemaining !== 1 ? 's' : ''}`
                                                            : '-'}
                                                    </td>
                                                    <td className="px-4 py-2.5 text-center">
                                                        <span className={`inline-block px-2.5 py-0.5 rounded text-xs font-bold ${getStatusBadge(item.status)}`}>
                                                            {item.status.replace('_', ' ')}
                                                        </span>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>

                        {/* Support Contact Footer */}
                        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-slate-600">
                            <span className="font-medium">Need to extend or purchase a new license? Contact Celeris Support:</span>
                            <div className="flex flex-wrap items-center gap-4 font-semibold text-slate-800">
                                <a href="tel:9940356707" className="inline-flex items-center gap-1.5 hover:text-blue-600">
                                    <Phone className="w-3.5 h-3.5 text-emerald-600" />
                                    <span>9940356707</span>
                                </a>
                                <a href="mailto:info@celerissolutions.in" className="inline-flex items-center gap-1.5 hover:text-blue-600">
                                    <Mail className="w-3.5 h-3.5 text-blue-600" />
                                    <span>info@celerissolutions.in</span>
                                </a>
                            </div>
                        </div>
                    </>
                )}
            </div>
            <InputFocusFix />
        </div>
    );
}
