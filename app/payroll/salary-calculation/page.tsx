'use client';

import React, { useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { Calendar, Clock, CalendarDays, Sun, ArrowLeft, Loader2 } from 'lucide-react';

// Dynamic sub-page imports for lazy-loading each calculation engine cleanly
const MonthlyView = dynamic(() => import('../calculate/page'), {
    loading: () => <TabLoading title="Monthly Salary Calculation" />,
    ssr: false
});

const WeeklyView = dynamic(() => import('../weekly-calculation/page'), {
    loading: () => <TabLoading title="Weekly Wage Calculation" />,
    ssr: false
});

const DailyView = dynamic(() => import('../daily-calculation/page'), {
    loading: () => <TabLoading title="Daily Wage Calculation" />,
    ssr: false
});

const HourlyView = dynamic(() => import('../hourly-calculation/page'), {
    loading: () => <TabLoading title="Hourly Wage Calculation" />,
    ssr: false
});

function TabLoading({ title }: { title: string }) {
    return (
        <div className="flex flex-col items-center justify-center min-h-[500px] bg-white rounded-2xl border border-gray-100 p-8 shadow-sm">
            <Loader2 className="w-9 h-9 text-purple-600 animate-spin mb-3" />
            <h3 className="text-sm font-semibold text-gray-800">Loading {title}...</h3>
            <p className="text-xs text-gray-400 mt-1">Fetching employee wage parameters & attendance records</p>
        </div>
    );
}

type TabType = 'monthly' | 'weekly' | 'daily' | 'hourly';

function SalaryCalculationContent() {
    const router = useRouter();
    const searchParams = useSearchParams();

    const paramType = (searchParams?.get('type') || '').toLowerCase() as TabType;
    const validParamTab: TabType | null = ['monthly', 'weekly', 'daily', 'hourly'].includes(paramType)
        ? paramType
        : null;
    const [localTab, setLocalTab] = useState<TabType>(validParamTab ?? 'monthly');
    const activeTab: TabType = validParamTab ?? localTab;
    const [visitedTabs, setVisitedTabs] = useState<Set<TabType>>(() => new Set([activeTab]));

    const handleTabChange = (tab: TabType) => {
        setLocalTab(tab);
        setVisitedTabs((prev) => {
            if (prev.has(activeTab) && prev.has(tab)) return prev;
            const next = new Set(prev);
            next.add(activeTab);
            next.add(tab);
            return next;
        });
        const currentParams = new URLSearchParams(searchParams ? searchParams.toString() : '');
        currentParams.set('type', tab);
        currentParams.delete('from');
        router.replace(`/payroll/salary-calculation?${currentParams.toString()}`);
    };

    return (
        <div className="min-h-screen bg-gray-50/60 pb-12">
            {/* Top Navigation Banner */}
            <div className="bg-white border-b border-gray-200 sticky top-0 z-30 shadow-xs">
                <div className="max-w-[1700px] mx-auto px-4 sm:px-6 py-3.5 sm:py-4">
                    <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                        {/* Title Section */}
                        <div className="flex items-center gap-3.5">
                            <button
                                onClick={() => router.push('/payroll')}
                                className="p-2.5 hover:bg-gray-100 rounded-xl border border-gray-200 transition-colors text-gray-700 hover:text-gray-900 shadow-2xs"
                                title="Back to Payroll Dashboard"
                            >
                                <ArrowLeft className="w-5 h-5" />
                            </button>
                            <div>
                                <div className="flex items-center gap-2.5">
                                    <h1 className="text-xl sm:text-2xl font-black text-gray-900 tracking-tight">
                                        Salary Calculation
                                    </h1>
                                </div>
                                <p className="text-xs sm:text-sm text-gray-500 mt-0.5">
                                    Switch between Monthly, Weekly, Daily, and Hourly wage processing
                                </p>
                            </div>
                        </div>

                        {/* 4 Mode Tabs - Enlarged & Professionally Styled */}
                        <div className="overflow-x-auto pb-1 xl:pb-0">
                            <div className="inline-flex items-center p-1.5 sm:p-2 bg-slate-100/95 border border-slate-200/90 rounded-2xl shadow-inner gap-1.5 sm:gap-2">
                                {/* Monthly */}
                                <button
                                    type="button"
                                    onClick={() => handleTabChange('monthly')}
                                    className={`flex items-center gap-2.5 px-5 py-2.5 sm:px-6 sm:py-3 rounded-xl text-sm sm:text-base font-bold transition-all duration-200 select-none whitespace-nowrap ${
                                        activeTab === 'monthly'
                                            ? 'bg-white text-blue-700 shadow-md border border-blue-200/90 ring-2 ring-blue-500/20'
                                            : 'text-slate-600 hover:text-blue-700 hover:bg-white/70'
                                    }`}
                                >
                                    <Calendar className={`w-5 h-5 transition-transform duration-200 ${
                                        activeTab === 'monthly' ? 'text-blue-600 scale-105' : 'text-blue-500/80'
                                    }`} />
                                    <span>Monthly</span>
                                </button>

                                {/* Weekly */}
                                <button
                                    type="button"
                                    onClick={() => handleTabChange('weekly')}
                                    className={`flex items-center gap-2.5 px-5 py-2.5 sm:px-6 sm:py-3 rounded-xl text-sm sm:text-base font-bold transition-all duration-200 select-none whitespace-nowrap ${
                                        activeTab === 'weekly'
                                            ? 'bg-white text-purple-700 shadow-md border border-purple-200/90 ring-2 ring-purple-500/20'
                                            : 'text-slate-600 hover:text-purple-700 hover:bg-white/70'
                                    }`}
                                >
                                    <CalendarDays className={`w-5 h-5 transition-transform duration-200 ${
                                        activeTab === 'weekly' ? 'text-purple-600 scale-105' : 'text-purple-500/80'
                                    }`} />
                                    <span>Weekly</span>
                                </button>

                                {/* Daily */}
                                <button
                                    type="button"
                                    onClick={() => handleTabChange('daily')}
                                    className={`flex items-center gap-2.5 px-5 py-2.5 sm:px-6 sm:py-3 rounded-xl text-sm sm:text-base font-bold transition-all duration-200 select-none whitespace-nowrap ${
                                        activeTab === 'daily'
                                            ? 'bg-white text-emerald-700 shadow-md border border-emerald-200/90 ring-2 ring-emerald-500/20'
                                            : 'text-slate-600 hover:text-emerald-700 hover:bg-white/70'
                                    }`}
                                >
                                    <Sun className={`w-5 h-5 transition-transform duration-200 ${
                                        activeTab === 'daily' ? 'text-emerald-600 scale-105' : 'text-emerald-500/80'
                                    }`} />
                                    <span>Daily</span>
                                </button>

                                {/* Hourly */}
                                <button
                                    type="button"
                                    onClick={() => handleTabChange('hourly')}
                                    className={`flex items-center gap-2.5 px-5 py-2.5 sm:px-6 sm:py-3 rounded-xl text-sm sm:text-base font-bold transition-all duration-200 select-none whitespace-nowrap ${
                                        activeTab === 'hourly'
                                            ? 'bg-white text-amber-700 shadow-md border border-amber-300 ring-2 ring-amber-500/20'
                                            : 'text-slate-600 hover:text-amber-700 hover:bg-white/70'
                                    }`}
                                >
                                    <Clock className={`w-5 h-5 transition-transform duration-200 ${
                                        activeTab === 'hourly' ? 'text-amber-600 scale-105' : 'text-amber-500/80'
                                    }`} />
                                    <span>Hourly</span>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Tab Body (keep visited tabs mounted to preserve state & cache on switch) */}
            <div className="pt-2">
                {(visitedTabs.has('monthly') || activeTab === 'monthly') && (
                    <div className={activeTab === 'monthly' ? '' : 'hidden'} aria-hidden={activeTab !== 'monthly'}>
                        <MonthlyView />
                    </div>
                )}
                {(visitedTabs.has('weekly') || activeTab === 'weekly') && (
                    <div className={activeTab === 'weekly' ? '' : 'hidden'} aria-hidden={activeTab !== 'weekly'}>
                        <WeeklyView />
                    </div>
                )}
                {(visitedTabs.has('daily') || activeTab === 'daily') && (
                    <div className={activeTab === 'daily' ? '' : 'hidden'} aria-hidden={activeTab !== 'daily'}>
                        <DailyView />
                    </div>
                )}
                {(visitedTabs.has('hourly') || activeTab === 'hourly') && (
                    <div className={activeTab === 'hourly' ? '' : 'hidden'} aria-hidden={activeTab !== 'hourly'}>
                        <HourlyView />
                    </div>
                )}
            </div>
        </div>
    );
}
export default function SalaryCalculationPage() {
    return (
        <Suspense fallback={<TabLoading title="Salary Calculation" />}>
            <SalaryCalculationContent />
        </Suspense>
    );
}
