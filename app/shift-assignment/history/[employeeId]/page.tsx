"use client";

import { useEffect, useState } from "react";
import { useRouter, useParams } from "next/navigation";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { authenticatedFetch } from "@/app/utils/authHelper";


interface ShiftAssignmentHistory {
    pr_shift_assignment_id: string;
    pr_employee_id: string;
    pr_company_id?: string;
    pr_employee_code: string;
    pr_business_id: string;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_shift_id: string;
    pr_shift_name: string;
    pr_from_date: string;
    pr_to_date: string;
    pr_is_temporary: boolean;
    pr_is_active: boolean;
    pr_created_at: string;
    pr_created_by?: string;
    is_completed: boolean;
}

export default function EmployeeShiftHistoryPage() {
    const router = useRouter();
    const params = useParams();
    const employeeId = params?.employeeId as string;
    const { hasPermission } = usePermissions();

    const [assignmentHistory, setAssignmentHistory] = useState<ShiftAssignmentHistory[]>([]);
    const [employeeInfo, setEmployeeInfo] = useState<{ code: string; name: string } | null>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        if (employeeId) {
            fetchEmployeeHistory();
        }
    }, [employeeId]);

    const fetchEmployeeHistory = async () => {
        try {
            setLoading(true);
            const historyRes = await authenticatedFetch("/api/shift-assignment?history=1");
            const historyData = await historyRes.json();
            if (historyData.success) {
                const allHistory = historyData.data || [];
                const employeeHistory = allHistory.filter((h: ShiftAssignmentHistory) => h.pr_employee_id === employeeId);
                setAssignmentHistory(employeeHistory);

                if (employeeHistory.length > 0) {
                    const first = employeeHistory[0];
                    setEmployeeInfo({
                        code: first.pr_business_id,
                        name: `${first.pr_first_name} ${first.pr_middle_name ? first.pr_middle_name + " " : ""}${first.pr_last_name}`
                    });
                }
            }
        } catch (error) {
            console.error("Error fetching employee history:", error);
        } finally {
            setLoading(false);
        }
    };

    const activeAssignments = assignmentHistory.filter(a => !a.is_completed && a.pr_is_active);
    const completedAssignments = assignmentHistory.filter(a => a.is_completed || !a.pr_is_active);

    if (!hasPermission('SHIFT_ASSIGNMENT', 'view')) {
        return (
            <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
                <div className="bg-white p-8 rounded-2xl shadow-xl max-w-md w-full text-center">
                    <div className="w-16 h-16 bg-red-100 text-red-500 rounded-full flex items-center justify-center mx-auto mb-4">
                        <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
                    </div>
                    <h2 className="text-2xl font-bold text-gray-800 mb-2">Access Denied</h2>
                    <p className="text-gray-600 mb-6">You do not have permission to view shift history.</p>
                    <button onClick={() => router.back()} className="bg-blue-600 text-white px-6 py-2 rounded-lg font-medium hover:bg-blue-700 transition-colors">
                        Go Back
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="p-6 bg-gray-50 min-h-screen">
            <div className="w-full">
                {/* Header */}
                <div className="flex items-center justify-between mb-6">
                    <div>
                        <h1 className="text-2xl font-semibold text-gray-800">Employee Shift Assignment History</h1>
                        {employeeInfo && (
                            <p className="text-sm text-gray-600 mt-1">
                                ID: {employeeInfo.code} - {employeeInfo.name}
                            </p>
                        )}
                    </div>
                </div>

                {/* History Table */}
                <div className="bg-white rounded-lg shadow-sm border border-gray-200">
                    <div className="px-6 py-4 border-b border-gray-200 bg-gray-50">
                        <div className="flex items-center justify-between">
                            <h2 className="text-lg font-semibold text-gray-800">All Assignments</h2>
                            <div className="text-sm text-gray-600">
                                Total: {assignmentHistory.length} assignment(s)
                            </div>
                        </div>
                    </div>

                    {loading ? (
                        <div className="p-6 text-center text-gray-500">Loading history...</div>
                    ) : assignmentHistory.length === 0 ? (
                        <div className="p-6 text-center text-gray-500">No shift assignments found for this employee</div>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead className="bg-gray-50">
                                    <tr className="text-gray-600 text-xs uppercase">
                                        <th className="px-4 py-3 text-left">Shift</th>
                                        <th className="px-4 py-3 text-left">From Date</th>
                                        <th className="px-4 py-3 text-left">To Date</th>
                                        <th className="px-4 py-3 text-center">Status</th>
                                        <th className="px-4 py-3 text-center">Temporary</th>
                                        <th className="px-4 py-3 text-left">Created At</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-200">
                                    {/* Active Assignments First */}
                                    {activeAssignments.map((assignment) => (
                                        <tr key={assignment.pr_shift_assignment_id} className="hover:bg-gray-50 bg-green-50">
                                            <td className="px-4 py-3 text-gray-600">
                                                {assignment.pr_shift_name}
                                            </td>
                                            <td className="px-4 py-3 text-gray-600">
                                                {new Date(assignment.pr_from_date).toLocaleDateString()}
                                            </td>
                                            <td className="px-4 py-3 text-gray-600">
                                                {new Date(assignment.pr_to_date).toLocaleDateString()}
                                            </td>
                                            <td className="px-4 py-3 text-center">
                                                <span className="inline-block px-2 py-1 rounded text-xs font-medium bg-green-100 text-green-700">
                                                    Active
                                                </span>
                                            </td>
                                            <td className="px-4 py-3 text-center">
                                                {assignment.pr_is_temporary ? (
                                                    <span className="text-yellow-600">Yes</span>
                                                ) : (
                                                    <span className="text-gray-400">No</span>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 text-gray-600">
                                                {new Date(assignment.pr_created_at).toLocaleString()}
                                            </td>
                                        </tr>
                                    ))}

                                    {/* Completed Assignments Last */}
                                    {completedAssignments.map((assignment) => (
                                        <tr key={assignment.pr_shift_assignment_id} className="hover:bg-gray-50">
                                            <td className="px-4 py-3 text-gray-600">
                                                {assignment.pr_shift_name}
                                            </td>
                                            <td className="px-4 py-3 text-gray-600">
                                                {new Date(assignment.pr_from_date).toLocaleDateString()}
                                            </td>
                                            <td className="px-4 py-3 text-gray-600">
                                                {new Date(assignment.pr_to_date).toLocaleDateString()}
                                            </td>
                                            <td className="px-4 py-3 text-center">
                                                <span className="inline-block px-2 py-1 rounded text-xs font-medium bg-gray-100 text-gray-600">
                                                    Completed
                                                </span>
                                            </td>
                                            <td className="px-4 py-3 text-center">
                                                {assignment.pr_is_temporary ? (
                                                    <span className="text-yellow-600">Yes</span>
                                                ) : (
                                                    <span className="text-gray-400">No</span>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 text-gray-600">
                                                {new Date(assignment.pr_created_at).toLocaleString()}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}

