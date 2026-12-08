'use client';

import React from 'react';
import { MultiCheckboxDropdown } from '@/components/MultiCheckboxDropdown';

interface LeaveCheckboxDropdownProps {
    leaveTypes: any[];
    leaveEntitlements: any[];
    onToggleLeaveType: (leaveType: any, checked: boolean) => void;
}

/**
 * Compact dropdown trigger matching select inputs that opens a checkbox list of active Leave Types.
 */
export function LeaveCheckboxDropdown({
    leaveTypes,
    leaveEntitlements,
    onToggleLeaveType,
}: LeaveCheckboxDropdownProps) {
    const activeLeaveTypes = leaveTypes.filter(
        (lt: any) => lt.pr_is_active === 1 || lt.pr_is_active === undefined
    );

    const options = activeLeaveTypes.map((lt: any) => ({
        value: String(lt.pr_leave_type_id),
        label: lt.pr_leave_name,
    }));

    const selectedValues = leaveEntitlements.map((e: any) => String(e.pr_leave_type_id));

    const handleToggle = (value: string, checked: boolean) => {
        const matched = activeLeaveTypes.find(
            (lt: any) => String(lt.pr_leave_type_id) === String(value)
        );
        if (matched) {
            onToggleLeaveType(matched, checked);
        }
    };

    return (
        <MultiCheckboxDropdown
            label="Leave"
            options={options}
            selectedValues={selectedValues}
            onToggleAction={handleToggle}
            placeholder="Select Leave"
            emptyText="No Leave Types Available"
        />
    );
}
