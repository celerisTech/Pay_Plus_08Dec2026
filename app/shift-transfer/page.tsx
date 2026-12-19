'use client';

import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
    Box,
    Card,
    CardContent,
    Typography,
    TextField,
    Autocomplete,
    Button,
    Alert,
    CircularProgress,
    Grid,
} from '@mui/material';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import HistoryIcon from '@mui/icons-material/History';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { parseJsonSafely } from '@/lib/safeJson';

interface EmployeeOption {
    id?: number;
    pr_employee_id?: number;
    pr_business_id?: string | number | null;
    pr_employee_name?: string;
    pr_first_name?: string;
    pr_middle_name?: string | null;
    pr_last_name?: string | null;
    pr_employee_code?: string;
    pr_department_id?: number | null;
    pr_department_name?: string | null;
    current_shift_id?: number | null;
    current_shift_name?: string | null;
}

interface ShiftAssignmentRecord {
    pr_employee_id: number | string;
    pr_business_id?: string | number | null;
    pr_shift_id: number;
    pr_shift_name: string;
    pr_from_date: string;
    pr_to_date: string;
    pr_is_active: boolean | number;
    is_completed: boolean | number;
}

const getEmployeeFullName = (emp: EmployeeOption): string => {
    const parts = [emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name]
        .map((p) => (p ? p.trim() : ''))
        .filter(Boolean);
    return parts.join(' ') || emp.pr_employee_name || '';
};

const getEmployeeOptionLabel = (emp: EmployeeOption): string => {
    const val = String(emp.id || emp.pr_employee_id || '');
    const empIdDisplay = emp.pr_business_id ?? emp.pr_employee_id ?? emp.id;
    const fullName = getEmployeeFullName(emp);
    if (empIdDisplay && fullName) return `${empIdDisplay} - ${fullName}`;
    return String(empIdDisplay || fullName || val);
};

interface ShiftOption {
    pr_shift_id: number;
    pr_shift_name: string;
    pr_start_time: string;
    pr_end_time: string;
}

export default function ShiftTransferPage() {
    const router = useRouter();
    const { hasPermission } = usePermissions();

    const [employees, setEmployees] = useState<EmployeeOption[]>([]);
    const [shifts, setShifts] = useState<ShiftOption[]>([]);
    const [loading, setLoading] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [success, setSuccess] = useState<string | null>(null);

    const today = useMemo(() => new Date().toISOString().slice(0, 10), []);
    const [employeeId, setEmployeeId] = useState<string>('');
    const [toShiftId, setToShiftId] = useState<string>('');
    const [fromDate, setFromDate] = useState<string>(today);
    const [toDate, setToDate] = useState<string>(today);
    const [replacedEmployeeId, setReplacedEmployeeId] = useState<string>('');
    const [reason, setReason] = useState<string>('');

    const selectedEmployee = useMemo(
        () => employees.find((e) => String(e.id || e.pr_employee_id) === employeeId) || null,
        [employees, employeeId]
    );

    const selectedReplacedEmployee = useMemo(
        () => employees.find((e) => String(e.id || e.pr_employee_id) === replacedEmployeeId) || null,
        [employees, replacedEmployeeId]
    );

    const selectedToShift = useMemo(
        () => shifts.find((s) => String(s.pr_shift_id) === toShiftId) || null,
        [shifts, toShiftId]
    );

    const loadData = useCallback(async () => {
        setLoading(true);
        try {
            const [empRes, assignRes, shiftRes] = await Promise.all([
                authenticatedFetch('/api/shift-assignment'),
                authenticatedFetch('/api/shift-assignment?history=1'),
                authenticatedFetch('/api/shift?active=1'),
            ]);
            const [empJson, assignJson, shiftJson] = await Promise.all([
                parseJsonSafely(empRes),
                parseJsonSafely(assignRes),
                parseJsonSafely(shiftRes),
            ]);

            const rawEmployees: EmployeeOption[] = empJson?.success ? empJson.data || [] : [];
            const assignments: ShiftAssignmentRecord[] = assignJson?.success ? assignJson.data || [] : [];

            const activeAssignments = assignments.filter(
                (a) => Boolean(a.pr_is_active) && !Boolean(a.is_completed)
            );

            const findCurrentShift = (emp: EmployeeOption) => {
                const empIds = new Set(
                    [emp.id, emp.pr_employee_id, emp.pr_business_id]
                        .filter((v) => v !== undefined && v !== null && v !== '')
                        .map((v) => String(v))
                );
                const matches = activeAssignments.filter(
                    (a) =>
                        empIds.has(String(a.pr_employee_id)) ||
                        (a.pr_business_id != null && empIds.has(String(a.pr_business_id)))
                );
                if (matches.length === 0) return null;
                return (
                    matches.find((a) => a.pr_from_date <= today && a.pr_to_date >= today) ||
                    matches[0]
                );
            };

            const enrichedEmployees = rawEmployees.map((emp) => {
                if (emp.current_shift_id && emp.current_shift_name) return emp;
                const active = findCurrentShift(emp);
                return active
                    ? {
                          ...emp,
                          current_shift_id: active.pr_shift_id,
                          current_shift_name: active.pr_shift_name,
                      }
                    : emp;
            });

            if (empJson?.success) setEmployees(enrichedEmployees);
            if (shiftJson?.success) setShifts(shiftJson.data || []);
        } catch (err: unknown) {
            console.error('Failed to load shift transfer form data:', err);
            setError('Failed to load shift transfer data');
        } finally {
            setLoading(false);
        }
    }, [today]);

    useEffect(() => {
        if (hasPermission('SHIFT_TRANSFER', 'view')) {
            loadData();
        } else {
            setLoading(false);
        }
    }, [hasPermission, loadData]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!hasPermission('SHIFT_TRANSFER', 'create')) {
            setError('You do not have permission to assign shift transfers.');
            return;
        }

        setError(null);
        setSuccess(null);

        if (!employeeId || !toShiftId || !fromDate || !toDate) {
            setError('Please fill all required fields.');
            return;
        }
        if (fromDate > toDate) {
            setError('From Date cannot be after To Date.');
            return;
        }
        if (!selectedEmployee?.current_shift_id) {
            setError('Selected employee does not have a current shift assigned.');
            return;
        }

        setSubmitting(true);
        try {
            const res = await authenticatedFetch('/api/shift-transfer', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeId: Number(employeeId),
                    fromShiftId: selectedEmployee.current_shift_id,
                    toShiftId: Number(toShiftId),
                    fromDate,
                    toDate,
                    replacedEmployeeId: replacedEmployeeId ? Number(replacedEmployeeId) : null,
                    reason: reason.trim() || null,
                }),
            });
            const data = await parseJsonSafely(res);
            if (!res.ok || !data?.success) {
                setError(data?.message || 'Failed to assign shift transfer');
            } else {
                setSuccess('Shift transfer assigned successfully. Employee will automatically revert after To Date.');
                setEmployeeId('');
                setToShiftId('');
                setReplacedEmployeeId('');
                setReason('');
                await loadData();
            }
        } catch (err: unknown) {
            console.error('Error creating shift transfer:', err);
            setError('Error creating shift transfer');
        } finally {
            setSubmitting(false);
        }
    };

    if (!hasPermission('SHIFT_TRANSFER', 'view')) {
        return <div className="p-8 text-center text-red-500 font-bold">Access Denied</div>;
    }

    return (
        <Box
            className="shift-transfer-page"
            sx={{
                p: { xs: 1.5, sm: 2 },
                width: '100%',
                fontFamily: 'inherit',
                '& .MuiTypography-root, & .MuiInputBase-root, & .MuiInputLabel-root, & .MuiButton-root': {
                    fontFamily: 'inherit',
                },
            }}
        >
            <Box
                sx={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    flexWrap: 'wrap',
                    gap: 2,
                    mb: 2,
                }}
            >
                <Box>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
                        <SwapHorizIcon color="primary" />
                        <Typography variant="h5" fontWeight={700}>
                            Shift Transfer
                        </Typography>
                    </Box>
                    <Typography variant="body2" color="text.secondary">
                        Temporarily Transfer an Employee to another Shift for a date range.
                    </Typography>
                </Box>
                <Button
                    variant="outlined"
                    startIcon={<HistoryIcon />}
                    onClick={() => router.push('/shift-transfer/history')}
                    sx={{
                        textTransform: 'none',
                        fontWeight: 600,
                        bgcolor: '#fff',
                        borderColor: '#cbd5e1',
                        color: '#334155',
                        '&:hover': { bgcolor: '#f8fafc', borderColor: '#94a3b8' },
                    }}
                >
                    View History
                </Button>
            </Box>

            {error && (
                <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>
                    {error}
                </Alert>
            )}
            {success && (
                <Alert
                    severity="success"
                    sx={{ mb: 2 }}
                    onClose={() => setSuccess(null)}
                    action={
                        <Button
                            size="small"
                            color="inherit"
                            onClick={() => router.push('/shift-transfer/history')}
                            sx={{ textTransform: 'none', fontWeight: 700 }}
                        >
                            View History
                        </Button>
                    }
                >
                    {success}
                </Alert>
            )}

            <Card>
                <CardContent>
                    <Box
                        sx={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            mb: 2,
                        }}
                    >
                        <Typography variant="h6" fontWeight={600}>
                            New Shift Transfer
                        </Typography>
                        {!hasPermission('SHIFT_TRANSFER', 'create') && (
                            <span className="px-2.5 py-1 bg-red-50 text-red-600 border border-red-100 text-xs font-bold rounded-lg uppercase">
                                Read Only
                            </span>
                        )}
                    </Box>

                    {loading ? (
                        <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
                            <CircularProgress size={28} />
                        </Box>
                    ) : (
                        <Box
                            component="form"
                            className="shift-transfer-form"
                            onSubmit={handleSubmit}
                            sx={{
                                maxWidth: 1200,
                                '& .MuiInputBase-root': { height: 40 },
                            }}
                        >
                            <Grid container spacing={2} alignItems="center">
                                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                                    <Autocomplete
                                        fullWidth
                                        size="small"
                                        options={employees}
                                        value={selectedEmployee}
                                        onChange={(_, newValue) => {
                                            const val = newValue ? String(newValue.id || newValue.pr_employee_id) : '';
                                            setEmployeeId(val);
                                            if (replacedEmployeeId === val) {
                                                setReplacedEmployeeId('');
                                            }
                                            if (newValue?.current_shift_id && String(newValue.current_shift_id) === toShiftId) {
                                                setToShiftId('');
                                            }
                                        }}
                                        getOptionLabel={getEmployeeOptionLabel}
                                        isOptionEqualToValue={(option, value) =>
                                            String(option.id || option.pr_employee_id) ===
                                            String(value.id || value.pr_employee_id)
                                        }
                                        clearOnEscape
                                        slotProps={{
                                            listbox: { sx: { maxHeight: 320 } },
                                        }}
                                        sx={{ '& .MuiInputBase-root': { py: '0 !important' } }}
                                        renderInput={(params) => (
                                            <TextField
                                                {...params}
                                                label="Employee *"
                                                placeholder="Search ID or name..."
                                                slotProps={{
                                                    inputLabel: { shrink: true },
                                                }}
                                            />
                                        )}
                                    />
                                </Grid>
                                <Grid size={{ xs: 12, sm: 6, md: 2 }}>
                                    <TextField
                                        fullWidth
                                        size="small"
                                        label="Current Shift (Original)"
                                        value={selectedEmployee?.current_shift_name || ''}
                                        placeholder="Auto-filled"
                                        slotProps={{ input: { readOnly: true }, inputLabel: { shrink: true } }}
                                    />
                                </Grid>
                                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                                    <Autocomplete
                                        fullWidth
                                        size="small"
                                        options={shifts.filter(
                                            (s) => s.pr_shift_id !== selectedEmployee?.current_shift_id
                                        )}
                                        value={selectedToShift}
                                        onChange={(_, newValue) => {
                                            const newShiftId = newValue ? String(newValue.pr_shift_id) : '';
                                            setToShiftId(newShiftId);
                                            if (
                                                newShiftId &&
                                                selectedReplacedEmployee &&
                                                String(selectedReplacedEmployee.current_shift_id || '') !== newShiftId
                                            ) {
                                                setReplacedEmployeeId('');
                                            }
                                        }}
                                        getOptionLabel={(s) =>
                                            `${s.pr_shift_name} (${s.pr_start_time} - ${s.pr_end_time})`
                                        }
                                        isOptionEqualToValue={(option, value) =>
                                            option.pr_shift_id === value.pr_shift_id
                                        }
                                        clearOnEscape
                                        slotProps={{
                                            listbox: { sx: { maxHeight: 320 } },
                                        }}
                                        sx={{ '& .MuiInputBase-root': { py: '0 !important' } }}
                                        renderInput={(params) => (
                                            <TextField
                                                {...params}
                                                label="Transfer To Shift *"
                                                placeholder="Select shift"
                                                slotProps={{
                                                    inputLabel: { shrink: true },
                                                }}
                                            />
                                        )}
                                    />
                                </Grid>
                                <Grid size={{ xs: 6, sm: 3, md: 2 }}>
                                    <TextField
                                        fullWidth
                                        size="small"
                                        type="date"
                                        label="From Date *"
                                        value={fromDate}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            setFromDate(val);
                                            if (toDate && val > toDate) {
                                                setToDate(val);
                                            }
                                        }}
                                        slotProps={{ inputLabel: { shrink: true } }}
                                    />
                                </Grid>
                                <Grid size={{ xs: 6, sm: 3, md: 2 }}>
                                    <TextField
                                        fullWidth
                                        size="small"
                                        type="date"
                                        label="To Date *"
                                        value={toDate}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            if (fromDate && val && val < fromDate) {
                                                setToDate(fromDate);
                                            } else {
                                                setToDate(val);
                                            }
                                        }}
                                        slotProps={{
                                            inputLabel: { shrink: true },
                                            htmlInput: { min: fromDate || undefined },
                                        }}
                                    />
                                </Grid>
                                <Grid size={{ xs: 12, sm: 6, md: 4 }}>
                                    <Autocomplete
                                        fullWidth
                                        size="small"
                                        options={employees.filter((emp) => {
                                            if (String(emp.id || emp.pr_employee_id) === employeeId) return false;
                                            if (toShiftId) {
                                                return String(emp.current_shift_id || '') === toShiftId;
                                            }
                                            return true;
                                        })}
                                        value={selectedReplacedEmployee}
                                        onChange={(_, newValue) => {
                                            const val = newValue ? String(newValue.id || newValue.pr_employee_id) : '';
                                            setReplacedEmployeeId(val);
                                            if (
                                                newValue?.current_shift_id &&
                                                newValue.current_shift_id !== selectedEmployee?.current_shift_id &&
                                                shifts.some((s) => s.pr_shift_id === newValue.current_shift_id)
                                            ) {
                                                setToShiftId(String(newValue.current_shift_id));
                                            }
                                        }}
                                        getOptionLabel={getEmployeeOptionLabel}
                                        isOptionEqualToValue={(option, value) =>
                                            String(option.id || option.pr_employee_id) ===
                                            String(value.id || value.pr_employee_id)
                                        }
                                        clearOnEscape
                                        slotProps={{
                                            listbox: { sx: { maxHeight: 320 } },
                                        }}
                                        sx={{ '& .MuiInputBase-root': { py: '0 !important' } }}
                                        renderInput={(params) => (
                                            <TextField
                                                {...params}
                                                label="Replacing Employee on Leave (Optional)"
                                                placeholder="Search ID or name..."
                                                slotProps={{
                                                    inputLabel: { shrink: true },
                                                }}
                                            />
                                        )}
                                    />
                                </Grid>
                                <Grid size={{ xs: 12, sm: 6, md: 5 }}>
                                    <TextField
                                        fullWidth
                                        size="small"
                                        label="Reason (Optional)"
                                        value={reason}
                                        onChange={(e) => setReason(e.target.value)}
                                        placeholder="e.g. Leave coverage"
                                        slotProps={{ inputLabel: { shrink: true } }}
                                    />
                                </Grid>
                                <Grid
                                    size={{ xs: 12, sm: 12, md: 3 }}
                                    sx={{ display: 'flex', justifyContent: { xs: 'stretch', md: 'flex-end' } }}
                                >
                                    <Button
                                        type="submit"
                                        variant="contained"
                                        disabled={submitting || !hasPermission('SHIFT_TRANSFER', 'create')}
                                        sx={{ height: 40, width: { xs: '100%', md: 'auto' }, whiteSpace: 'nowrap' }}
                                    >
                                        {submitting ? 'Assigning...' : 'Assign Shift Transfer'}
                                    </Button>
                                </Grid>
                            </Grid>
                        </Box>
                    )}
                </CardContent>
            </Card>
        </Box>
    );
}
