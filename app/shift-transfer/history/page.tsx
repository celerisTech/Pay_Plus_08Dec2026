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
    Table,
    TableHead,
    TableRow,
    TableCell,
    TableBody,
    TableContainer,
    Chip,
    Tabs,
    Tab,
    Alert,
    CircularProgress,
    Grid,
    InputAdornment,
    IconButton,
} from '@mui/material';
import HistoryIcon from '@mui/icons-material/History';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import SearchIcon from '@mui/icons-material/Search';
import CloseIcon from '@mui/icons-material/Close';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { useModal } from '@/components/ModalProvider';
import { parseJsonSafely } from '@/lib/safeJson';

interface ShiftTransferRow {
    pr_transfer_id: number;
    pr_employee_id: number;
    pr_from_shift_id: number;
    pr_to_shift_id: number;
    pr_from_date: string;
    pr_to_date: string;
    pr_replaced_employee_id: number | null;
    pr_reason: string | null;
    pr_status: 'active' | 'cancelled';
    employee_name?: string;
    employee_code?: string;
    employee_business_id?: string | number | null;
    department_id?: number | null;
    department_name?: string | null;
    from_shift_name?: string;
    to_shift_name?: string;
    replaced_employee_name?: string;
    replaced_employee_code?: string;
    replaced_employee_business_id?: string | number | null;
}

interface DepartmentItem {
    pr_department_id: number | string;
    pr_department_name: string;
}

interface DepartmentOption {
    id: string;
    name: string;
}

type ComputedStatus = 'active' | 'upcoming' | 'completed' | 'cancelled';

export default function ShiftTransferHistoryPage() {
    const router = useRouter();
    const { hasPermission } = usePermissions();
    const { showConfirm } = useModal();

    const [transfers, setTransfers] = useState<ShiftTransferRow[]>([]);
    const [departmentList, setDepartmentList] = useState<DepartmentItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [success, setSuccess] = useState<string | null>(null);

    const [tab, setTab] = useState<'all' | ComputedStatus>('all');
    const [searchQuery, setSearchQuery] = useState<string>('');
    const [departmentFilter, setDepartmentFilter] = useState<string>('');
    const [filterFromDate, setFilterFromDate] = useState<string>('');
    const [filterToDate, setFilterToDate] = useState<string>('');

    const today = useMemo(() => new Date().toISOString().slice(0, 10), []);

    const loadHistory = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const [transferRes, deptRes] = await Promise.all([
                authenticatedFetch('/api/shift-transfer'),
                authenticatedFetch('/api/department'),
            ]);
            const [transferJson, deptJson] = await Promise.all([
                parseJsonSafely(transferRes),
                parseJsonSafely(deptRes),
            ]);

            if (transferRes.ok && transferJson?.success) {
                setTransfers(Array.isArray(transferJson.data) ? transferJson.data : []);
            } else {
                setError(transferJson?.message || 'Failed to load shift transfer history');
            }

            if (deptRes.ok && deptJson?.success) {
                setDepartmentList(Array.isArray(deptJson.data) ? deptJson.data : []);
            }
        } catch (err: unknown) {
            console.error('Error loading shift transfer history:', err);
            setError('Failed to load shift transfer history');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        if (hasPermission('SHIFT_TRANSFER', 'view')) {
            loadHistory();
        } else {
            setLoading(false);
        }
    }, [hasPermission, loadHistory]);

    const getComputedStatus = useCallback(
        (row: ShiftTransferRow): ComputedStatus => {
            if (row.pr_status === 'cancelled') return 'cancelled';
            if (today < row.pr_from_date) return 'upcoming';
            if (today > row.pr_to_date) return 'completed';
            return 'active';
        },
        [today]
    );

    const handleCancel = async (id: number) => {
        const confirmed = await showConfirm(
            'Are you sure you want to cancel this shift transfer?',
            'Cancel Shift Transfer'
        );
        if (!confirmed) return;

        setError(null);
        setSuccess(null);
        try {
            const res = await authenticatedFetch(`/api/shift-transfer?id=${id}`, { method: 'DELETE' });
            const data = await parseJsonSafely(res);
            if (!res.ok || !data?.success) {
                setError(data?.message || 'Failed to cancel shift transfer');
            } else {
                setSuccess('Shift transfer cancelled.');
                await loadHistory();
            }
        } catch (err: unknown) {
            console.error('Error cancelling shift transfer:', err);
            setError('Error cancelling shift transfer');
        }
    };

    const departments = useMemo<DepartmentOption[]>(() => {
        const map = new Map<string, string>();
        departmentList.forEach((dept) => {
            if (dept.pr_department_id && dept.pr_department_name) {
                map.set(String(dept.pr_department_id), dept.pr_department_name);
            }
        });
        transfers.forEach((t) => {
            if (t.department_id && t.department_name) {
                map.set(String(t.department_id), t.department_name);
            }
        });
        return Array.from(map.entries())
            .map(([id, name]) => ({ id, name }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }, [departmentList, transfers]);

    const selectedDepartment = useMemo(
        () => departments.find((d) => d.id === departmentFilter) || null,
        [departments, departmentFilter]
    );

    const hasHistoryFilters = Boolean(
        searchQuery.trim() || departmentFilter || filterFromDate || filterToDate
    );

    const clearHistoryFilters = () => {
        setSearchQuery('');
        setDepartmentFilter('');
        setFilterFromDate('');
        setFilterToDate('');
    };

    const filteredTransfers = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return transfers.filter((t) => {
            if (tab !== 'all' && getComputedStatus(t) !== tab) return false;
            if (departmentFilter && String(t.department_id || '') !== departmentFilter) return false;
            if (filterFromDate && t.pr_to_date < filterFromDate) return false;
            if (filterToDate && t.pr_from_date > filterToDate) return false;
            if (q) {
                const matches = [
                    t.employee_name,
                    t.employee_business_id ?? t.pr_employee_id,
                    t.department_name,
                    t.from_shift_name,
                    t.to_shift_name,
                    t.replaced_employee_name,
                    t.replaced_employee_business_id ?? t.pr_replaced_employee_id,
                    t.pr_reason,
                ]
                    .filter(Boolean)
                    .some((val) => String(val).toLowerCase().includes(q));
                if (!matches) return false;
            }
            return true;
        });
    }, [transfers, tab, getComputedStatus, searchQuery, departmentFilter, filterFromDate, filterToDate]);

    const statusColor = (status: ComputedStatus): 'success' | 'info' | 'error' | 'default' => {
        switch (status) {
            case 'active':
                return 'success';
            case 'upcoming':
                return 'info';
            case 'cancelled':
                return 'error';
            default:
                return 'default';
        }
    };

    if (!hasPermission('SHIFT_TRANSFER', 'view')) {
        return <div className="p-8 text-center text-red-500 font-bold">Access Denied</div>;
    }

    return (
        <Box
            className="shift-transfer-history-page"
            sx={{
                p: { xs: 1.5, sm: 2 },
                width: '100%',
                fontFamily: 'inherit',
                '& .MuiTypography-root, & .MuiInputBase-root, & .MuiInputLabel-root, & .MuiButton-root, & .MuiTab-root, & .MuiTableCell-root': {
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
                        <HistoryIcon color="primary" />
                        <Typography variant="h5" fontWeight={700}>
                            Shift Transfer History
                        </Typography>
                    </Box>
                    <Typography variant="body2" color="text.secondary">
                        View, filter, and manage employee temporary shift transfer records.
                    </Typography>
                </Box>
                <Button
                    variant="outlined"
                    startIcon={<ArrowBackIcon />}
                    onClick={() => router.push('/shift-transfer')}
                    sx={{
                        textTransform: 'none',
                        fontWeight: 600,
                        bgcolor: '#fff',
                        borderColor: '#cbd5e1',
                        color: '#334155',
                        '&:hover': { bgcolor: '#f8fafc', borderColor: '#94a3b8' },
                    }}
                >
                    Back to Shift Transfer
                </Button>
            </Box>

            {error && (
                <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>
                    {error}
                </Alert>
            )}
            {success && (
                <Alert severity="success" sx={{ mb: 2 }} onClose={() => setSuccess(null)}>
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
                            flexWrap: 'wrap',
                            gap: 1,
                            mb: 1,
                        }}
                    >
                        <Typography variant="h6" fontWeight={600}>
                            Transfer Records
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                            Showing {filteredTransfers.length} of {transfers.length} records
                        </Typography>
                    </Box>

                    <Tabs
                        value={tab}
                        onChange={(_, v) => setTab(v)}
                        variant="scrollable"
                        scrollButtons="auto"
                        allowScrollButtonsMobile
                        sx={{ mb: 2, borderBottom: '1px solid #e2e8f0' }}
                    >
                        <Tab label="All" value="all" />
                        <Tab label="Active Today" value="active" />
                        <Tab label="Upcoming" value="upcoming" />
                        <Tab label="Completed" value="completed" />
                        <Tab label="Cancelled" value="cancelled" />
                    </Tabs>

                    <Box
                        sx={{
                            pt: 2.25,
                            pb: 1.75,
                            px: 2,
                            mb: 2,
                            bgcolor: '#f8fafc',
                            border: '1px solid #e2e8f0',
                            borderRadius: 2,
                            '& .MuiInputBase-root': { height: 40, bgcolor: '#fff', borderRadius: 1.5 },
                        }}
                    >
                        <Grid container spacing={1.5} alignItems="center">
                            <Grid size={{ xs: 12, sm: 6, md: 4 }}>
                                <TextField
                                    fullWidth
                                    size="small"
                                    label="Search"
                                    placeholder="Employee ID, name, shift, reason..."
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    slotProps={{
                                        inputLabel: { shrink: true },
                                        input: {
                                            startAdornment: (
                                                <InputAdornment position="start">
                                                    <SearchIcon fontSize="small" color="action" />
                                                </InputAdornment>
                                            ),
                                            endAdornment: searchQuery ? (
                                                <InputAdornment position="end">
                                                    <IconButton
                                                        size="small"
                                                        aria-label="Clear search"
                                                        onClick={() => setSearchQuery('')}
                                                    >
                                                        <CloseIcon fontSize="small" />
                                                    </IconButton>
                                                </InputAdornment>
                                            ) : null,
                                        },
                                    }}
                                />
                            </Grid>
                            <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                                <Autocomplete
                                    fullWidth
                                    size="small"
                                    options={departments}
                                    value={selectedDepartment}
                                    onChange={(_, newValue) => setDepartmentFilter(newValue ? newValue.id : '')}
                                    getOptionLabel={(opt) => opt.name}
                                    isOptionEqualToValue={(opt, val) => opt.id === val.id}
                                    clearOnEscape
                                    sx={{ '& .MuiInputBase-root': { py: '0 !important' } }}
                                    renderInput={(params) => (
                                        <TextField
                                            {...params}
                                            label="Department"
                                            placeholder="All Departments"
                                            slotProps={{ inputLabel: { shrink: true } }}
                                        />
                                    )}
                                />
                            </Grid>
                            <Grid size={{ xs: 6, sm: 4, md: 2 }}>
                                <TextField
                                    fullWidth
                                    size="small"
                                    type="date"
                                    label="From Date"
                                    value={filterFromDate}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        setFilterFromDate(val);
                                        if (filterToDate && val && val > filterToDate) {
                                            setFilterToDate(val);
                                        }
                                    }}
                                    slotProps={{ inputLabel: { shrink: true } }}
                                />
                            </Grid>
                            <Grid size={{ xs: 6, sm: 4, md: 2 }}>
                                <TextField
                                    fullWidth
                                    size="small"
                                    type="date"
                                    label="To Date"
                                    value={filterToDate}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        if (filterFromDate && val && val < filterFromDate) {
                                            setFilterToDate(filterFromDate);
                                        } else {
                                            setFilterToDate(val);
                                        }
                                    }}
                                    slotProps={{
                                        inputLabel: { shrink: true },
                                        htmlInput: { min: filterFromDate || undefined },
                                    }}
                                />
                            </Grid>
                            <Grid size={{ xs: 12, sm: 4, md: 1 }} sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                                <Button
                                    fullWidth
                                    size="small"
                                    variant="outlined"
                                    color="inherit"
                                    disabled={!hasHistoryFilters}
                                    onClick={clearHistoryFilters}
                                    sx={{ height: 40, textTransform: 'none', borderColor: '#cbd5e1', bgcolor: '#fff' }}
                                >
                                    Clear
                                </Button>
                            </Grid>
                        </Grid>
                    </Box>

                    {loading ? (
                        <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
                            <CircularProgress size={28} />
                        </Box>
                    ) : (
                        <TableContainer
                            sx={{
                                overflowX: 'auto',
                                border: '1px solid #e2e8f0',
                                borderRadius: 2,
                            }}
                        >
                            <Table size="small" sx={{ minWidth: 720 }}>
                                <TableHead>
                                    <TableRow
                                        sx={{
                                            bgcolor: '#f8fafc',
                                            '& .MuiTableCell-root': {
                                                fontWeight: 600,
                                                color: 'text.secondary',
                                                whiteSpace: 'nowrap',
                                                py: 1.25,
                                            },
                                        }}
                                    >
                                        <TableCell>Employee</TableCell>
                                        <TableCell>Department</TableCell>
                                        <TableCell>Shift Change</TableCell>
                                        <TableCell>From Date</TableCell>
                                        <TableCell>To Date</TableCell>
                                        <TableCell>Replacing (On Leave)</TableCell>
                                        <TableCell>Reason</TableCell>
                                        <TableCell>Status</TableCell>
                                        <TableCell align="right">Action</TableCell>
                                    </TableRow>
                                </TableHead>
                                <TableBody>
                                    {filteredTransfers.length === 0 ? (
                                        <TableRow>
                                            <TableCell colSpan={9} align="center" sx={{ py: 3, color: 'text.secondary' }}>
                                                No shift transfers found.
                                            </TableCell>
                                        </TableRow>
                                    ) : (
                                        filteredTransfers.map((row) => {
                                            const computed = getComputedStatus(row);
                                            return (
                                                <TableRow key={row.pr_transfer_id}>
                                                    <TableCell>
                                                        {row.employee_business_id ?? row.pr_employee_id
                                                            ? `${row.employee_business_id ?? row.pr_employee_id} - `
                                                            : ''}
                                                        {row.employee_name || row.pr_employee_id}
                                                    </TableCell>
                                                    <TableCell>{row.department_name || '-'}</TableCell>
                                                    <TableCell>
                                                        {row.from_shift_name || row.pr_from_shift_id} &rarr;{' '}
                                                        <strong>{row.to_shift_name || row.pr_to_shift_id}</strong>
                                                    </TableCell>
                                                    <TableCell>{row.pr_from_date}</TableCell>
                                                    <TableCell>{row.pr_to_date}</TableCell>
                                                    <TableCell>
                                                        {row.replaced_employee_name
                                                            ? `${(row.replaced_employee_business_id ?? row.pr_replaced_employee_id) ? `${row.replaced_employee_business_id ?? row.pr_replaced_employee_id} - ` : ''}${row.replaced_employee_name}`
                                                            : '-'}
                                                    </TableCell>
                                                    <TableCell>{row.pr_reason || '-'}</TableCell>
                                                    <TableCell>
                                                        <Chip
                                                            size="small"
                                                            label={computed.toUpperCase()}
                                                            color={statusColor(computed)}
                                                        />
                                                    </TableCell>
                                                    <TableCell align="right">
                                                        {hasPermission('SHIFT_TRANSFER', 'delete') &&
                                                            (computed === 'active' || computed === 'upcoming') && (
                                                                <Button
                                                                    size="small"
                                                                    color="error"
                                                                    onClick={() => handleCancel(row.pr_transfer_id)}
                                                                >
                                                                    Cancel
                                                                </Button>
                                                            )}
                                                    </TableCell>
                                                </TableRow>
                                            );
                                        })
                                    )}
                                </TableBody>
                            </Table>
                        </TableContainer>
                    )}
                </CardContent>
            </Card>
        </Box>
    );
}

