'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import { usePendingRequests } from './PendingRequestsContext';

export default function PendingApprovalsAlertBanner() {
    const pathname = usePathname();
    const { counts, dismissed, canViewAlert, dismissBanner, navigateToRequest } = usePendingRequests();

    // Don't render banner if:
    // - No pending requests exist
    // - Dismissed by the user (moved to Quick Actions right-side links)
    // - User has no permission to see approval alerts
    // - Current page is license page or login
    if (counts.totalPending === 0 || dismissed || !canViewAlert) {
        return null;
    }

    if (pathname === '/license' || pathname === '/login') {
        return null;
    }

    const handleDismiss = (e: React.MouseEvent) => {
        e.stopPropagation();
        dismissBanner();
    };

    const handleReviewNow = () => {
        if (counts.leaveRequests > 0) {
            navigateToRequest('/leave-request?status=PENDING');
        } else if (counts.accountRequests > 0) {
            navigateToRequest('/user?status=pending');
        } else if (counts.passwordRequests > 0) {
            navigateToRequest('/user?status=password_pending');
        } else {
            navigateToRequest('/leave-request?status=PENDING');
        }
    };

    return (
        <div className="shrink-0 bg-white px-6 pt-3 pb-2 transition-all">
            <div
                className="w-full bg-[#FFF1F2] border border-[#FECDD3] rounded-2xl px-4 sm:px-5 py-3 shadow-xs flex flex-wrap lg:flex-nowrap items-center justify-between gap-3 text-gray-900"
                style={{ fontFamily: 'inherit' }}
            >
                {/* Left Alert Warning Block */}
                <div className="flex items-center gap-3 shrink-0">
                    {/* Red Alert Triangle Icon */}
                    <div className="text-[#DC2626] flex items-center justify-center shrink-0">
                        <svg
                            className="w-7 h-7 sm:w-8 sm:h-8"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        >
                            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                            <line x1="12" y1="9" x2="12" y2="13" />
                            <line x1="12" y1="17" x2="12.01" y2="17" />
                        </svg>
                    </div>

                    {/* Text Details & Red Badge */}
                    <div className="flex flex-col gap-0.5">
                        <span className="bg-[#DC2626] text-white text-[10px] sm:text-[11px] font-bold px-2.5 py-0.5 rounded-full uppercase tracking-wider w-fit">
                            PENDING APPROVALS
                        </span>
                        <div className="text-xs sm:text-sm font-semibold text-gray-800">
                            You have{' '}
                            <span className="text-[#DC2626] font-extrabold text-sm sm:text-base">
                                {counts.totalPending}
                            </span>{' '}
                            pending request{counts.totalPending !== 1 ? 's' : ''}
                        </div>
                    </div>
                </div>

                {/* Vertical Divider */}
                <div className="h-8 w-px bg-[#FECDD3] hidden xl:block shrink-0" />

                {/* Middle Action Cards */}
                <div className="flex items-center gap-2.5 sm:gap-3 flex-wrap flex-1 justify-start lg:justify-center">
                    {/* 1. Leave Requests Card */}
                    <button
                        type="button"
                        onClick={() => navigateToRequest('/leave-request?status=PENDING')}
                        className="group bg-white hover:bg-amber-50/50 border border-gray-200/90 hover:border-amber-400 rounded-xl px-3.5 py-2 flex items-center gap-2 shadow-xs transition-all cursor-pointer active:scale-98"
                        title="View and approve leave requests"
                    >
                        <svg
                            className="w-4 h-4 text-amber-500 shrink-0"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                        >
                            <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth="2"
                                d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
                            />
                        </svg>
                        <span className="text-xs sm:text-sm font-bold text-gray-900">
                            {counts.leaveRequests}
                        </span>
                        <span className="text-xs sm:text-sm font-semibold text-gray-800">
                            Leave Request{counts.leaveRequests !== 1 ? 's' : ''}
                        </span>
                        <svg
                            className="w-3.5 h-3.5 text-gray-400 group-hover:text-gray-600 transition-transform group-hover:translate-x-0.5"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                        >
                            <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth="2.5"
                                d="M9 5l7 7-7 7"
                            />
                        </svg>
                    </button>

                    {/* 2. Account Creation Requests Card */}
                    <button
                        type="button"
                        onClick={() => navigateToRequest('/user?status=pending')}
                        className="group bg-white hover:bg-blue-50/50 border border-gray-200/90 hover:border-blue-400 rounded-xl px-3.5 py-2 flex items-center gap-2 shadow-xs transition-all cursor-pointer active:scale-98"
                        title="View and approve self-registered user accounts"
                    >
                        <svg
                            className="w-4 h-4 text-blue-500 shrink-0"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                        >
                            <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth="2"
                                d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"
                            />
                        </svg>
                        <span className="text-xs sm:text-sm font-bold text-gray-900">
                            {counts.accountRequests}
                        </span>
                        <span className="text-xs sm:text-sm font-semibold text-gray-800">
                            Account Creation Request{counts.accountRequests !== 1 ? 's' : ''}
                        </span>
                        <svg
                            className="w-3.5 h-3.5 text-gray-400 group-hover:text-gray-600 transition-transform group-hover:translate-x-0.5"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                        >
                            <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth="2.5"
                                d="M9 5l7 7-7 7"
                            />
                        </svg>
                    </button>

                    {/* 3. Password Change Request Card */}
                    <button
                        type="button"
                        onClick={() => navigateToRequest('/user?status=password_pending')}
                        className="group bg-white hover:bg-purple-50/50 border border-gray-200/90 hover:border-purple-400 rounded-xl px-3.5 py-2 flex items-center gap-2 shadow-xs transition-all cursor-pointer active:scale-98"
                        title="View and approve password change requests"
                    >
                        <svg
                            className="w-4 h-4 text-purple-600 shrink-0"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                        >
                            <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth="2"
                                d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z"
                            />
                        </svg>
                        <span className="text-xs sm:text-sm font-bold text-gray-900">
                            {counts.passwordRequests}
                        </span>
                        <span className="text-xs sm:text-sm font-semibold text-gray-800">
                            Password Change Request{counts.passwordRequests !== 1 ? 's' : ''}
                        </span>
                        <svg
                            className="w-3.5 h-3.5 text-gray-400 group-hover:text-gray-600 transition-transform group-hover:translate-x-0.5"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                        >
                            <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth="2.5"
                                d="M9 5l7 7-7 7"
                            />
                        </svg>
                    </button>
                </div>

                {/* Right Action & Dismiss Block */}
                <div className="flex items-center gap-2 sm:gap-2.5 shrink-0 self-center">
                    {/* Review Now > Button */}
                    <button
                        type="button"
                        onClick={handleReviewNow}
                        className="bg-[#DC2626] hover:bg-[#B91C1C] text-white font-semibold text-xs sm:text-sm px-4 sm:px-5 py-2 sm:py-2.5 rounded-xl shadow-xs hover:shadow transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 whitespace-nowrap"
                    >
                        <span>Review Now</span>
                        <svg
                            className="w-3.5 h-3.5"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                        >
                            <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth="2.5"
                                d="M9 5l7 7-7 7"
                            />
                        </svg>
                    </button>

                    {/* Close / Dismiss Button */}
                    <button
                        type="button"
                        onClick={handleDismiss}
                        className="p-1.5 sm:p-2 text-gray-400 hover:text-gray-700 hover:bg-red-100/60 rounded-xl transition-colors cursor-pointer"
                        title="Dismiss alert for this session"
                    >
                        <svg
                            className="w-4 h-4 sm:w-4.5 sm:h-4.5"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                        >
                            <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth="2.2"
                                d="M6 18L18 6M6 6l12 12"
                            />
                        </svg>
                    </button>
                </div>
            </div>
        </div>
    );
}
