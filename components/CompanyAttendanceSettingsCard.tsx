'use client';

import React from 'react';
import { Clock3 } from 'lucide-react';

export interface CompanyAttendanceSettingsValues {
    pr_enable_24h_duty_split: 0 | 1;
    pr_protect_manual_attendance_sync: 0 | 1;
}

export const DEFAULT_COMPANY_ATTENDANCE_SETTINGS: CompanyAttendanceSettingsValues = {
    pr_enable_24h_duty_split: 0,
    pr_protect_manual_attendance_sync: 0,
};

export function extractCompanyAttendanceSettings(
    company: Record<string, unknown> | null | undefined
): CompanyAttendanceSettingsValues {
    return {
        pr_enable_24h_duty_split: Number(company?.pr_enable_24h_duty_split || 0) === 1 ? 1 : 0,
        pr_protect_manual_attendance_sync: Number(company?.pr_protect_manual_attendance_sync || 0) === 1 ? 1 : 0,
    };
}

interface Props {
    values: CompanyAttendanceSettingsValues;
    onChange: (patch: Partial<CompanyAttendanceSettingsValues>) => void;
}

export default function CompanyAttendanceSettingsCard({ values, onChange }: Props) {
    const enable24h = Number(values.pr_enable_24h_duty_split || 0) === 1;
    const protectManual = Number(values.pr_protect_manual_attendance_sync || 0) === 1;

    return (
        <div className="mt-8 bg-white border border-gray-300 shadow-sm rounded-lg">
            <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 rounded-t-lg flex items-center gap-1.5">
                <Clock3 className="w-4 h-4 text-gray-800" />
                <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">
                    Attendance Settings
                </h3>
            </div>
            <div className="p-3.5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <label
                        className={`flex items-start gap-3 p-3 rounded border cursor-pointer transition-colors ${
                            enable24h
                                ? 'bg-blue-50/70 border-blue-300 text-blue-950'
                                : 'bg-gray-50 border-gray-200 text-gray-800 hover:bg-gray-100'
                        }`}
                    >
                        <input
                            type="checkbox"
                            name="pr_enable_24h_duty_split"
                            checked={enable24h}
                            onChange={(e) =>
                                onChange({ pr_enable_24h_duty_split: e.target.checked ? 1 : 0 })
                            }
                            className="mt-0.5 w-4 h-4 accent-blue-600 rounded cursor-pointer shrink-0"
                        />
                        <div className="text-sm leading-snug">
                            <div className="font-bold text-gray-900">
                                Enable 24-Hour Continuous Duty
                            </div>
                            <p className="text-xs text-gray-600 mt-0.5">
                                When enabled, Manual Attendance splits a continuous 24-hour two-session duty (day + overnight) across Day 1 and Day 2.
                            </p>
                        </div>
                    </label>

                    <label
                        className={`flex items-start gap-3 p-3 rounded border cursor-pointer transition-colors ${
                            protectManual
                                ? 'bg-blue-50/70 border-blue-300 text-blue-950'
                                : 'bg-gray-50 border-gray-200 text-gray-800 hover:bg-gray-100'
                        }`}
                    >
                        <input
                            type="checkbox"
                            name="pr_protect_manual_attendance_sync"
                            checked={protectManual}
                            onChange={(e) =>
                                onChange({
                                    pr_protect_manual_attendance_sync: e.target.checked ? 1 : 0,
                                })
                            }
                            className="mt-0.5 w-4 h-4 accent-blue-600 rounded cursor-pointer shrink-0"
                        />
                        <div className="text-sm leading-snug">
                            <div className="font-bold text-gray-900">
                                Manual Attendance Protection
                            </div>
                            <p className="text-xs text-gray-600 mt-0.5">
                                When enabled, Biometric Sync will not overwrite attendance entered manually. When off, Biometric Sync updates existing records using standard sync rules.
                            </p>
                        </div>
                    </label>
                </div>
            </div>
        </div>
    );
}
