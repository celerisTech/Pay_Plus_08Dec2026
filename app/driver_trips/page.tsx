'use client';

import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { useModal } from '@/components/ModalProvider';
import { 
    getFormatter, 
    capitalizeWords, 
    validateVehicleNumber, 
    formatVehicleNumber, 
    validateCalendarDate, 
    validateDateRange 
} from '@/lib/validations';
import { authenticatedFetch } from "@/app/utils/authHelper";

interface TripForm {
    pr_company_id: string;
    pr_driver_employee_id: string;
    pr_vehicle_no: string;
    pr_trip_date: string;
    pr_trip_end_date: string;
    pr_start_time: string;
    pr_end_time: string;
    pr_from_location: string;
    pr_to_location: string;
    pr_start_km: string | number;
    pr_end_km: string | number;
    pr_total_km: string | number;
    pr_trip_purpose: string;
    pr_trip_status: string;
    pr_salary_status: string;
    pr_driver_amount: string | number;
    pr_fuel_cost: string | number;
    pr_other_expenses: string | number;
    pr_remarks: string;
    pr_trip_id?: number;
}

export default function DriverTripsPage() {
    const { hasPermission } = usePermissions();
    const { showAlert, showConfirm } = useModal();
    const router = useRouter();

    const [companies, setCompanies] = useState<any[]>([]);
    const [drivers, setDrivers] = useState<any[]>([]);
    const [trips, setTrips] = useState<any[]>([]);
    const [showModal, setShowModal] = useState(false);
    const [selectedTrip, setSelectedTrip] = useState<any>(null);
    const [isEditingInModal, setIsEditingInModal] = useState(false);
    const [isAddingInModal, setIsAddingInModal] = useState(false);
    const [openedInViewMode, setOpenedInViewMode] = useState(false);
    const [modalForm, setModalForm] = useState<Partial<TripForm>>({});
    const [showHistoryModal, setShowHistoryModal] = useState(false);
    const [selectedHistoryDriverId, setSelectedHistoryDriverId] = useState<number | null>(null);
    const [loading, setLoading] = useState(true);
    const [selectedDriverId, setSelectedDriverId] = useState('');
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');


    const filteredTrips = useMemo(() => {
        let list = trips;
        if (selectedCompanyId) {
            list = list.filter(t => String(t.pr_company_id) === String(selectedCompanyId));
        }
        return list;
    }, [trips, selectedCompanyId]);

    const driverSummaries = useMemo(() => {
        const summaries: { [key: number]: any } = {};

        // Include company drivers
        const relevantDrivers = drivers.filter(d => !selectedCompanyId || String(d.pr_company_id) === String(selectedCompanyId));
        relevantDrivers.forEach((d: any) => {
            const fullName = [d.pr_first_name, d.pr_middle_name, d.pr_last_name].filter(Boolean).join(' ').trim() || 'Driver';
            summaries[d.id] = {
                id: d.id,
                employeeId: d.pr_employee_id || String(d.id),
                name: fullName,
                phone: d.pr_phone || '',
                totalTrips: 0,
                totalKm: 0,
                totalAmount: 0,
                trips: []
            };
        });

        // Add trip details
        filteredTrips.forEach(t => {
            const id = t.pr_driver_employee_id;
            if (!summaries[id]) {
                summaries[id] = {
                    id,
                    employeeId: t.pr_employee_id || String(id),
                    name: t.driver_name,
                    phone: t.pr_phone || '',
                    totalTrips: 0,
                    totalKm: 0,
                    totalAmount: 0,
                    trips: []
                };
            }
            if (t.pr_employee_id && !summaries[id].employeeId) {
                summaries[id].employeeId = t.pr_employee_id;
            }
            summaries[id].totalTrips += 1;
            summaries[id].totalKm += parseFloat(t.pr_total_km) || 0;
            summaries[id].totalAmount += parseFloat(t.pr_driver_amount) || 0;
            summaries[id].trips.push(t);
        });
        return Object.values(summaries);
    }, [filteredTrips, drivers, selectedCompanyId]);

    const availableDrivers = useMemo(() => {
        const list = driverSummaries.map((s: any) => ({
            id: String(s.id),
            employeeId: s.employeeId || String(s.id),
            name: s.name,
            phone: s.phone || '',
        }));
        return list.sort((a, b) => a.name.localeCompare(b.name));
    }, [driverSummaries]);

    const filteredDriverSummaries = useMemo(() => {
        if (!selectedDriverId) return driverSummaries;
        return driverSummaries.filter(summary => String(summary.id) === String(selectedDriverId));
    }, [driverSummaries, selectedDriverId]);

    const memoizedCompanyName = useMemo(() => {
        if (companies.length === 0) return 'Loading...';
        return companies.find(c => String(c.pr_company_id) === String(selectedCompanyId))?.pr_company_name || companies[0].pr_company_name;
    }, [companies, selectedCompanyId]);

    const totalStats = useMemo(() => ({
        totalKm: driverSummaries.reduce((acc, s) => acc + s.totalKm, 0),
        totalEarnings: driverSummaries.reduce((acc, s) => acc + s.totalAmount, 0),
    }), [driverSummaries]);

    const currencyFormatter = useMemo(() => new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }), []);

    const modalDrivers = useMemo(() => {
        if (!modalForm.pr_company_id) return drivers;
        return drivers.filter(d => String(d.pr_company_id) === String(modalForm.pr_company_id));
    }, [drivers, modalForm.pr_company_id]);

    const handleDriverClick = (summary: any) => {
        setSelectedHistoryDriverId(summary.id);
        setShowHistoryModal(true);
    };

    const activeHistoryDriver = useMemo(() => {
        if (!selectedHistoryDriverId) return null;
        return driverSummaries.find(s => s.id === selectedHistoryDriverId);
    }, [selectedHistoryDriverId, driverSummaries]);

    const initialForm: TripForm = {
        pr_company_id: '',
        pr_driver_employee_id: '',
        pr_vehicle_no: '',
        pr_trip_date: '',
        pr_trip_end_date: '',
        pr_start_time: '',
        pr_end_time: '',
        pr_from_location: '',
        pr_to_location: '',
        pr_start_km: '',
        pr_end_km: '',
        pr_total_km: '',
        pr_trip_purpose: '',
        pr_trip_status: 'PLANNED',
        pr_salary_status: 'PENDING',
        pr_driver_amount: '',
        pr_fuel_cost: '',
        pr_other_expenses: '',
        pr_remarks: '',
    };

    useEffect(() => {
        fetchData();
    }, []);



    // Auto-calculate total KM in modal when start_km or end_km changes
    useEffect(() => {
        const startStr = modalForm.pr_start_km?.toString();
        const endStr = modalForm.pr_end_km?.toString();

        if (isEditingInModal && startStr !== '' && endStr !== '' && startStr !== undefined && endStr !== undefined) {
            const startKm = parseFloat(startStr);
            const endKm = parseFloat(endStr);
            if (!isNaN(startKm) && !isNaN(endKm) && endKm >= startKm) {
                setModalForm((prev: Partial<TripForm>) => ({ ...prev, pr_total_km: (endKm - startKm).toFixed(2) }));
            }
        }
    }, [modalForm.pr_start_km, modalForm.pr_end_km, isEditingInModal]);

    const fetchData = async () => {
        try {
            setLoading(true);
            const res = await authenticatedFetch('/api/driver_trips');
            const data = await res.json();
            if (data.success) {
                setCompanies(data.companies || []);
                setDrivers(data.drivers || []);
                setTrips(data.trips || []);
                if (data.companies?.length > 0 && !selectedCompanyId) {
                    setSelectedCompanyId(String(data.companies[0].pr_company_id));
                }
                // Format trip data on load
                if (data.trips) {
                    const formattedTrips = data.trips.map((t: any) => ({
                        ...t,
                        driver_name: capitalizeWords(t.driver_name || ''),
                        pr_from_location: capitalizeWords(t.pr_from_location || ''),
                        pr_to_location: capitalizeWords(t.pr_to_location || ''),
                    }));
                    setTrips(formattedTrips);
                }
                // Format driver data on load
                if (data.drivers) {
                    const formattedDrivers = data.drivers.map((d: any) => ({
                        ...d,
                        pr_first_name: capitalizeWords(d.pr_first_name || ''),
                        pr_middle_name: capitalizeWords(d.pr_middle_name || ''),
                        pr_last_name: capitalizeWords(d.pr_last_name || ''),
                    }));
                    setDrivers(formattedDrivers);
                }
            }
        } catch (error) {
            console.error('Error fetching data:', error);
        } finally {
            setLoading(false);
        }
    };

    const handleOpenAddModal = () => {
        setModalForm({
            ...initialForm,
            pr_company_id: selectedCompanyId || (companies.length > 0 ? String(companies[0].pr_company_id) : '')
        });
        setIsAddingInModal(true);
        setIsEditingInModal(true);
        setOpenedInViewMode(false);
        setShowModal(true);
    };

    const handleDelete = async (tripId: number) => {
        if (!(await showConfirm('Are you sure you want to delete this trip?'))) return;

        try {
            const res = await authenticatedFetch(`/api/driver_trips?id=${tripId}`, {
                method: 'DELETE',
            });

            const data = await res.json();
            if (data.success) {
                await showAlert('Trip deleted successfully', 'success');
                fetchData();
            } else {
                await showAlert('Error: ' + (data.message || 'Unknown error'), 'error');
            }
        } catch (error) {
            console.error('Error deleting trip:', error);
            await showAlert('Failed to delete trip', 'error');
        }
    };

    const handleViewDetails = (trip: any) => {
        setSelectedTrip(trip);
        setModalForm({
            pr_company_id: trip.pr_company_id || '',
            pr_driver_employee_id: trip.pr_driver_employee_id || '',
            pr_vehicle_no: trip.pr_vehicle_no || '',
            pr_trip_date: trip.pr_trip_date ? trip.pr_trip_date.split('T')[0] : '',
            pr_trip_end_date: trip.pr_trip_end_date ? trip.pr_trip_end_date.split('T')[0] : '',
            pr_start_time: trip.pr_start_time || '',
            pr_end_time: trip.pr_end_time || '',
            pr_from_location: trip.pr_from_location || '',
            pr_to_location: trip.pr_to_location || '',
            pr_start_km: trip.pr_start_km || '',
            pr_end_km: trip.pr_end_km || '',
            pr_total_km: trip.pr_total_km || '',
            pr_trip_purpose: trip.pr_trip_purpose || '',
            pr_trip_status: trip.pr_trip_status || 'PLANNED',
            pr_salary_status: trip.pr_salary_status || 'PENDING',
            pr_driver_amount: trip.pr_driver_amount || '',
            pr_fuel_cost: trip.pr_fuel_cost || '',
            pr_other_expenses: trip.pr_other_expenses || '',
            pr_remarks: trip.pr_remarks || '',
            pr_trip_id: trip.pr_trip_id,
        });
        setIsAddingInModal(false);
        setIsEditingInModal(false);
        setOpenedInViewMode(true);
        setShowModal(true);
    };

    const handleEditTrip = (trip: any) => {
        setSelectedTrip(trip);
        setModalForm({
            pr_company_id: trip.pr_company_id || '',
            pr_driver_employee_id: trip.pr_driver_employee_id || '',
            pr_vehicle_no: trip.pr_vehicle_no || '',
            pr_trip_date: trip.pr_trip_date ? trip.pr_trip_date.split('T')[0] : '',
            pr_trip_end_date: trip.pr_trip_end_date ? trip.pr_trip_end_date.split('T')[0] : '',
            pr_start_time: trip.pr_start_time || '',
            pr_end_time: trip.pr_end_time || '',
            pr_from_location: trip.pr_from_location || '',
            pr_to_location: trip.pr_to_location || '',
            pr_start_km: trip.pr_start_km || '',
            pr_end_km: trip.pr_end_km || '',
            pr_total_km: trip.pr_total_km || '',
            pr_trip_purpose: trip.pr_trip_purpose || '',
            pr_trip_status: trip.pr_trip_status || 'PLANNED',
            pr_salary_status: trip.pr_salary_status || 'PENDING',
            pr_driver_amount: trip.pr_driver_amount || '',
            pr_fuel_cost: trip.pr_fuel_cost || '',
            pr_other_expenses: trip.pr_other_expenses || '',
            pr_remarks: trip.pr_remarks || '',
            pr_trip_id: trip.pr_trip_id,
        });
        setIsAddingInModal(false);
        setIsEditingInModal(true);
        setOpenedInViewMode(false);
        setShowModal(true);
    };

    const handleModalEdit = () => {
        setIsEditingInModal(true);
    };

    const handleDateChange = (field: 'pr_trip_date' | 'pr_trip_end_date', value: string) => {
        if (value) {
            const parts = value.split('-');
            if (parts[0] && parts[0].length > 4) {
                parts[0] = parts[0].slice(0, 4);
                value = parts.join('-');
            }
        }
        setModalForm(prev => ({ ...prev, [field]: value }));
    };

    const handleModalSave = async () => {
        if (!modalForm.pr_company_id || !modalForm.pr_driver_employee_id || !modalForm.pr_vehicle_no || !modalForm.pr_trip_date) {
            await showAlert('Please fill required fields: Company, Driver, Vehicle No, and Trip Start Date', 'alert');
            return;
        }

        // Validate Vehicle No
        if (modalForm.pr_vehicle_no) {
            const vRes = validateVehicleNumber(modalForm.pr_vehicle_no);
            if (!vRes.isValid) {
                await showAlert(vRes.message, 'alert');
                return;
            }
        }

        // Validate Trip Start Date (4-digit year, valid calendar date)
        const startDateRes = validateCalendarDate(modalForm.pr_trip_date, 'Trip Start Date');
        if (!startDateRes.isValid) {
            await showAlert(startDateRes.message, 'alert');
            return;
        }

        // Validate Trip End Date (if provided)
        if (modalForm.pr_trip_end_date) {
            const endDateRes = validateCalendarDate(modalForm.pr_trip_end_date, 'Trip End Date');
            if (!endDateRes.isValid) {
                await showAlert(endDateRes.message, 'alert');
                return;
            }

            const rangeRes = validateDateRange(modalForm.pr_trip_date, modalForm.pr_trip_end_date, 'Trip Start Date', 'Trip End Date');
            if (!rangeRes.isValid) {
                await showAlert('Trip End Date cannot be before Trip Start Date', 'alert');
                return;
            }

            // Same-day check for time: End Time cannot be earlier than Start Time
            if (
                modalForm.pr_trip_date === modalForm.pr_trip_end_date &&
                modalForm.pr_start_time &&
                modalForm.pr_end_time &&
                modalForm.pr_end_time < modalForm.pr_start_time
            ) {
                await showAlert('End Time cannot be earlier than Start Time on the same day', 'alert');
                return;
            }
        }

        try {
            const method = isAddingInModal ? 'POST' : 'PUT';
            const res = await authenticatedFetch('/api/driver_trips', {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...modalForm,
                    pr_trip_id: isAddingInModal ? undefined : selectedTrip?.pr_trip_id,
                    pr_created_by: 'ADMIN',
                    pr_updated_by: 'ADMIN',
                }),
            });

            const data = await res.json();
            if (data.success) {
                await showAlert(isAddingInModal ? 'Trip added successfully' : 'Trip updated successfully', 'success');
                setShowModal(false);
                setIsEditingInModal(false);
                setIsAddingInModal(false);
                fetchData();
            } else {
                await showAlert('Error: ' + (data.message || 'Unknown error'), 'error');
            }
        } catch (error) {
            console.error('Error saving trip:', error);
            await showAlert('Failed to save trip', 'error');
        }
    };

    const handleCloseAllToMain = useCallback(() => {
        setShowModal(false);
        setSelectedTrip(null);
        setIsEditingInModal(false);
        setIsAddingInModal(false);
        setOpenedInViewMode(false);
        setModalForm({});
        setShowHistoryModal(false);
        setSelectedHistoryDriverId(null);
    }, []);

    const handleBackFromHistory = handleCloseAllToMain;

    const handleModalClose = useCallback(() => {
        setShowModal(false);
        setSelectedTrip(null);
        setIsEditingInModal(false);
        setIsAddingInModal(false);
        setOpenedInViewMode(false);
        setModalForm({});
    }, []);

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            const isEscape = e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape' || e.keyCode === 27;
            if (!isEscape) return;

            if (showHistoryModal || showModal || selectedHistoryDriverId !== null || selectedTrip !== null) {
                e.preventDefault();
                e.stopPropagation();
                handleCloseAllToMain();
            } else if (selectedDriverId) {
                setSelectedDriverId('');
                (document.activeElement as HTMLElement)?.blur();
            }
        };

        window.addEventListener('keydown', handleKeyDown, true);
        return () => window.removeEventListener('keydown', handleKeyDown, true);
    }, [showHistoryModal, showModal, selectedHistoryDriverId, selectedTrip, selectedDriverId, handleCloseAllToMain]);

    const formatCurrency = (amount: number) => {
        return currencyFormatter.format(amount);
    };

    const formatDate = (dateString: string) => {
        return new Date(dateString).toLocaleDateString('en-US', {
            day: '2-digit',
            month: 'short',
            year: 'numeric'
        });
    };
    if (!hasPermission('DRIVER_TRIPS', 'view')) {
        return (
            <div className="min-h-screen bg-white p-4 md:p-8 flex items-center justify-center">
                <div className="max-w-md w-full text-center">
                    <div className="bg-red-50 p-8 rounded-3xl border border-red-100 shadow-sm">
                        <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                            <svg className="w-8 h-8 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                            </svg>
                        </div>
                        <h2 className="text-2xl font-bold text-gray-900 mb-2">Access Denied</h2>
                        <p className="text-gray-600">You don't have permission to view Driver Trips.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div id="main-content" className="relative h-full flex flex-col bg-gray-50 overflow-hidden">
            {/* Header - Fixed at top of content area */}
            <div className="flex-none bg-white border-b border-gray-200 px-6 py-4 shadow-sm z-10">
                <div className="w-full flex items-center justify-between">
                    <div className="flex items-center gap-4">
                        <div>
                            <h1 className="text-2xl font-semibold text-gray-800">Driver Trip Management</h1>
                            <p className="text-gray-500 mt-1">Track and manage driver trips, earnings, and expenses</p>
                        </div>
                    </div>
                    {hasPermission('DRIVER_TRIPS', 'create') ? (
                        <button
                            onClick={handleOpenAddModal}
                            className="px-6 py-2.5 bg-blue-600 text-white rounded-lg font-medium text-sm hover:bg-blue-700 transition-colors flex items-center gap-2"
                        >
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
                            </svg>
                            Add New Trip
                        </button>
                    ) : (
                        <div className="px-5 py-2.5 bg-red-50 text-red-600 border border-red-100 font-bold text-sm rounded-lg flex items-center">
                            READ ONLY
                        </div>
                    )}
                </div>
            </div>

            {/* Content Area - Scrollable */}
            <div className="flex-1 overflow-y-auto">
                <div className="w-full p-4 md:p-6">
                    {/* Filters */}
                    <div className="flex flex-col md:flex-row gap-4 mb-6">
                        <div className="flex-1">
                            <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">Company</label>
                            <div className="w-full px-4 py-2 bg-white border border-gray-300 rounded-lg text-gray-700 font-semibold h-[46px] flex items-center">
                                {memoizedCompanyName}
                            </div>
                            <input type="hidden" value={selectedCompanyId} />
                        </div>

                        <div className="flex-1">
                            <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">Driver</label>
                            <select
                                value={selectedDriverId}
                                onChange={(e) => setSelectedDriverId(e.target.value)}
                                className="w-full px-4 py-2 bg-white border border-gray-300 rounded-lg text-gray-800 font-semibold focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[46px] cursor-pointer shadow-xs"
                            >
                                <option value="">All Drivers</option>
                                {availableDrivers.map((driver) => (
                                    <option key={driver.id} value={String(driver.id)}>
                                        {driver.name} ({driver.employeeId || driver.id})
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>

                    {/* Stats Overview */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
                        <div className="bg-white border border-gray-200 rounded-lg shadow-sm p-6">
                            <div className="flex items-center justify-between">
                                <div>
                                    <p className="text-sm font-medium text-gray-500">Total Drivers</p>
                                    <p className="text-3xl font-bold text-gray-800 mt-2">{driverSummaries.length}</p>
                                </div>
                                <div className="p-3 bg-blue-50 rounded-lg">
                                    <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                                    </svg>
                                </div>
                            </div>
                        </div>
                        <div className="bg-white border border-gray-200 rounded-lg shadow-sm p-6">
                            <div className="flex items-center justify-between">
                                <div>
                                    <p className="text-sm font-medium text-gray-500">Total Trips</p>
                                    <p className="text-3xl font-bold text-gray-800 mt-2">{filteredTrips.length}</p>
                                </div>
                                <div className="p-3 bg-green-50 rounded-lg">
                                    <svg className="w-6 h-6 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
                                    </svg>
                                </div>
                            </div>
                        </div>
                        <div className="bg-white border border-gray-200 rounded-lg shadow-sm p-6">
                            <div className="flex items-center justify-between">
                                <div>
                                    <p className="text-sm font-medium text-gray-500">Total Distance</p>
                                    <p className="text-3xl font-bold text-gray-800 mt-2">
                                        {totalStats.totalKm.toFixed(2)} KM
                                    </p>
                                </div>
                                <div className="p-3 bg-purple-50 rounded-lg">
                                    <svg className="w-6 h-6 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7" />
                                    </svg>
                                </div>
                            </div>
                        </div>
                        <div className="bg-white border border-gray-200 rounded-lg shadow-sm p-6">
                            <div className="flex items-center justify-between">
                                <div>
                                    <p className="text-sm font-medium text-gray-500">Total Earnings</p>
                                    <p className="text-3xl font-bold text-gray-800 mt-2">
                                        {formatCurrency(totalStats.totalEarnings)}
                                    </p>
                                </div>
                                <div className="p-3 bg-amber-50 rounded-lg">
                                    <svg className="w-6 h-6 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                                    </svg>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Drivers Table - Full Width */}
                    <div className="bg-white border border-gray-200 rounded-lg shadow-sm overflow-hidden">
                        <div className="px-6 py-4 border-b border-gray-200">
                            <h2 className="text-lg font-semibold text-gray-800">Driver Summary</h2>
                            <p className="text-gray-500 mt-1">Click on a driver to view trip history</p>
                        </div>

                        <div className="overflow-x-auto">
                            {loading ? (
                                <div className="py-12 text-center">
                                    <div className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent"></div>
                                    <p className="text-gray-500 mt-2 font-medium">Loading driver data...</p>
                                </div>
                            ) : filteredDriverSummaries.length === 0 ? (
                                <div className="py-12 text-center">
                                    <div className="mx-auto w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mb-4">
                                        <svg className="w-8 h-8 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
                                        </svg>
                                    </div>
                                    <p className="text-gray-700 font-medium">No drivers found</p>
                                    <p className="text-gray-600 text-sm mt-1">
                                        {selectedDriverId ? 'No trips found for selected driver' : 'Add a new trip to get started'}
                                    </p>
                                </div>
                            ) : (
                                <table className="w-full">
                                    <thead className="bg-gray-50">
                                        <tr>
                                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider border-b border-gray-200">
                                                Driver Details
                                            </th>
                                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider border-b border-gray-200">
                                                Trips
                                            </th>
                                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider border-b border-gray-200">
                                                Distance
                                            </th>
                                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider border-b border-gray-200">
                                                Earnings
                                            </th>
                                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider border-b border-gray-200">
                                                Actions
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {filteredDriverSummaries.map((summary) => (
                                            <tr
                                                key={summary.id}
                                                className="hover:bg-gray-50 transition-colors cursor-pointer border-b border-gray-200 last:border-b-0"
                                                onClick={() => handleDriverClick(summary)}
                                            >
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <div className="flex items-center gap-4">
                                                        <div className="w-10 h-10 bg-blue-50 rounded-full flex items-center justify-center flex-shrink-0 border border-blue-100">
                                                            <span className="font-bold text-blue-600 text-sm">
                                                                {summary.name
                                                                    ? summary.name
                                                                        .trim()
                                                                        .split(' ')
                                                                        .filter(Boolean)
                                                                        .map((n: string) => n[0])
                                                                        .join('')
                                                                        .toUpperCase() || 'D'
                                                                    : 'D'}
                                                            </span>
                                                        </div>
                                                        <div>
                                                            <p className="font-medium text-gray-800">{summary.name}</p>
                                                            <p className="text-sm text-gray-500">{summary.phone}</p>
                                                        </div>
                                                    </div>
                                                </td>
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <span className="text-sm font-bold text-gray-800">{summary.totalTrips}</span>
                                                </td>
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <div className="flex items-center gap-1">
                                                        <span className="text-sm font-bold text-gray-800">{summary.totalKm.toFixed(2)}</span>
                                                        <span className="text-xs text-gray-700">KM</span>
                                                    </div>
                                                </td>
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <span className="text-sm font-bold text-gray-800">
                                                        {formatCurrency(summary.totalAmount)}
                                                    </span>
                                                </td>
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            handleDriverClick(summary);
                                                        }}
                                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-blue-600 hover:bg-blue-50 rounded-lg font-medium transition-colors border border-blue-200"
                                                    >
                                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                                                        </svg>
                                                        <span>View History</span>
                                                    </button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                        </div>
                    </div>
                </div>

                {/* Driver History Modal - Contained within main area */}
                {showHistoryModal && activeHistoryDriver && (
                    <div
                        tabIndex={-1}
                        onKeyDown={(e) => {
                            if (e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape' || e.keyCode === 27) {
                                e.preventDefault();
                                e.stopPropagation();
                                handleCloseAllToMain();
                            }
                        }}
                        className="absolute inset-0 bg-white z-[50] flex flex-col h-full animate-modal-fade-in shadow-2xl focus:outline-none"
                    >
                        {/* Modal Header */}
                        <div className="flex-none bg-white border-b border-gray-200 px-6 py-4 flex items-center z-10 shadow-sm">
                            <div className="flex items-center gap-4">
                                {/* Back Button */}
                                <button
                                    onClick={handleBackFromHistory}
                                    className="flex items-center gap-2 px-3.5 py-2 text-gray-700 hover:text-black hover:bg-gray-100 rounded-lg transition-colors border border-gray-300 text-sm font-semibold shadow-xs cursor-pointer"
                                    title="Back (Esc)"
                                >
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                                    </svg>
                                    <span>Back</span>
                                </button>

                                <div className="h-6 w-px bg-gray-200" />

                                <div className="w-10 h-10 bg-blue-50 rounded-full flex items-center justify-center border border-blue-100">
                                    <span className="font-bold text-blue-600 text-sm">
                                        {activeHistoryDriver.name
                                            ? activeHistoryDriver.name
                                                .trim()
                                                .split(' ')
                                                .filter(Boolean)
                                                .map((n: string) => n[0])
                                                .join('')
                                                .toUpperCase() || 'D'
                                            : 'D'}
                                    </span>
                                </div>
                                <div>
                                    <h2 className="text-xl font-bold text-gray-800">Trip History</h2>
                                    <p className="text-xs text-gray-500">
                                        {activeHistoryDriver.name ? `${activeHistoryDriver.name} • ` : ''}{activeHistoryDriver.phone}
                                    </p>
                                </div>
                            </div>
                        </div>

                        {/* Modal Content */}
                        <div className="flex-1 overflow-auto p-6">
                            {/* Top Stats Summary Cards */}
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
                                {/* Total Trips Card */}
                                <div className="flex items-center gap-3.5 bg-white px-4 py-3.5 rounded-xl border border-gray-200 shadow-xs">
                                    <div className="w-10 h-10 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center flex-shrink-0">
                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
                                        </svg>
                                    </div>
                                    <div>
                                        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Total Trips</p>
                                        <p className="text-xl font-bold text-gray-900">{activeHistoryDriver.totalTrips}</p>
                                    </div>
                                </div>

                                {/* Total Distance Card */}
                                <div className="flex items-center gap-3.5 bg-white px-4 py-3.5 rounded-xl border border-gray-200 shadow-xs">
                                    <div className="w-10 h-10 rounded-lg bg-purple-50 text-purple-600 flex items-center justify-center flex-shrink-0">
                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7" />
                                        </svg>
                                    </div>
                                    <div>
                                        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Total Distance</p>
                                        <p className="text-xl font-bold text-gray-900">
                                            {activeHistoryDriver.totalKm.toFixed(2)} <span className="text-xs font-semibold text-gray-500">KM</span>
                                        </p>
                                    </div>
                                </div>

                                {/* Total Earnings Card */}
                                <div className="flex items-center gap-3.5 bg-white px-4 py-3.5 rounded-xl border border-emerald-200 bg-gradient-to-r from-emerald-50/30 to-white shadow-xs">
                                    <div className="w-10 h-10 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center flex-shrink-0">
                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                                        </svg>
                                    </div>
                                    <div>
                                        <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wider">Total Earnings</p>
                                        <p className="text-xl font-bold text-emerald-700">{formatCurrency(activeHistoryDriver.totalAmount)}</p>
                                    </div>
                                </div>
                            </div>

                            <div className="overflow-x-auto bg-white border border-gray-200 rounded-lg shadow-sm">
                                <table className="w-full">
                                    <thead className="bg-gray-50">
                                        <tr>
                                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider border-b border-gray-200">
                                                Date
                                            </th>
                                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider border-b border-gray-200">
                                                Vehicle
                                            </th>
                                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider border-b border-gray-200">
                                                Route
                                            </th>
                                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider border-b border-gray-200">
                                                Distance
                                            </th>
                                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider border-b border-gray-200">
                                                Earnings
                                            </th>
                                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider border-b border-gray-200">
                                                Trip Status
                                            </th>
                                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider border-b border-gray-200">
                                                Salary Status
                                            </th>
                                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider border-b border-gray-200">
                                                Actions
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {activeHistoryDriver.trips.map((t: any) => (
                                            <tr key={t.pr_trip_id} className="hover:bg-gray-50 transition-colors border-b border-gray-200 last:border-b-0">
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <div className="text-sm font-medium text-gray-800">
                                                        {formatDate(t.pr_trip_date)}
                                                    </div>
                                                </td>
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <span className="px-3 py-1 bg-blue-50 text-blue-700 rounded-full text-xs font-medium">
                                                        {t.pr_vehicle_no}
                                                    </span>
                                                </td>
                                                <td className="px-6 py-4">
                                                    <div className="flex items-center gap-2">
                                                        <span className="text-sm font-medium text-gray-800">{t.pr_from_location || '-'}</span>
                                                        <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 8l4 4m0 0l-4 4m4-4H3" />
                                                        </svg>
                                                        <span className="text-sm font-medium text-gray-800">{t.pr_to_location || '-'}</span>
                                                    </div>
                                                </td>
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <div className="flex items-center gap-1">
                                                        <span className="text-sm font-bold text-gray-800">{t.pr_total_km || '0.00'}</span>
                                                        <span className="text-xs text-gray-700">KM</span>
                                                    </div>
                                                </td>
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <div className="text-sm font-bold text-gray-800">
                                                        {formatCurrency(parseFloat(t.pr_driver_amount) || 0)}
                                                    </div>
                                                </td>
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <span className={`px-3 py-1 rounded-full text-xs font-semibold border ${t.pr_trip_status === 'COMPLETED'
                                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                                        : t.pr_trip_status === 'ONGOING'
                                                            ? 'bg-blue-50 text-blue-700 border-blue-200'
                                                            : t.pr_trip_status === 'CANCELLED'
                                                                ? 'bg-red-50 text-red-700 border-red-200'
                                                                : 'bg-gray-100 text-gray-800 border-gray-300'
                                                        }`}>
                                                        {t.pr_trip_status || 'PLANNED'}
                                                    </span>
                                                </td>
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <span className={`px-3 py-1 rounded-full text-xs font-semibold border ${t.pr_salary_status === 'PAID'
                                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                                        : t.pr_salary_status === 'PROCESSED'
                                                            ? 'bg-blue-50 text-blue-700 border-blue-200'
                                                            : t.pr_salary_status === 'HOLD'
                                                                ? 'bg-rose-50 text-rose-700 border-rose-200'
                                                                : 'bg-amber-50 text-amber-700 border-amber-200'
                                                        }`}>
                                                        {t.pr_salary_status || 'PENDING'}
                                                    </span>
                                                </td>
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <div className="flex items-center gap-2">
                                                        {/* View Details Button */}
                                                        <button
                                                            onClick={() => handleViewDetails(t)}
                                                            className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition-colors border border-gray-300"
                                                            title="View Details"
                                                        >
                                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                                                            </svg>
                                                        </button>

                                                        {/* Edit Trip Button (Direct to Edit Mode) */}
                                                        {hasPermission('DRIVER_TRIPS', 'edit') && (
                                                            <button
                                                                onClick={() => handleEditTrip(t)}
                                                                className="p-2 text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors border border-gray-300"
                                                                title="Edit Trip"
                                                            >
                                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                                                </svg>
                                                            </button>
                                                        )}

                                                        {/* Delete Button */}
                                                        {hasPermission('DRIVER_TRIPS', 'delete') && (
                                                            <button
                                                                onClick={() => handleDelete(t.pr_trip_id)}
                                                                className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors border border-gray-300"
                                                                title="Delete"
                                                            >
                                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                                                </svg>
                                                            </button>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                )}

                {/* Trip Details/Add Modal - Contained within main area */}
                {showModal && (isAddingInModal || selectedTrip !== null) && (
                    <div
                        tabIndex={-1}
                        onKeyDown={(e) => {
                            if (e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape' || e.keyCode === 27) {
                                e.preventDefault();
                                e.stopPropagation();
                                handleCloseAllToMain();
                            }
                        }}
                        className="absolute inset-0 bg-white z-[60] flex flex-col h-full animate-modal-fade-in shadow-2xl focus:outline-none"
                    >
                        {/* Modal Header */}
                        <div className="flex-none bg-white border-b border-gray-200 px-6 py-3.5 flex items-center justify-between z-10 shadow-sm">
                            <h2 className="text-xl font-bold text-gray-800">
                                {isAddingInModal ? 'Add New Trip' : isEditingInModal ? 'Edit Trip' : 'Trip Details'}
                            </h2>

                            {/* Top Right Action Buttons */}
                            <div className="flex items-center gap-3">
                                {isEditingInModal ? (
                                    <>
                                        <button
                                            type="button"
                                            onClick={() => (isAddingInModal || !openedInViewMode) ? handleModalClose() : setIsEditingInModal(false)}
                                            className="px-4 py-2 border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-lg font-medium text-sm transition-colors shadow-xs"
                                        >
                                            {(isAddingInModal || !openedInViewMode) ? 'Cancel' : 'Cancel Edit'}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleModalSave}
                                            className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-medium text-sm transition-colors shadow-sm flex items-center gap-1.5"
                                        >
                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                            </svg>
                                            <span>{isAddingInModal ? 'Save Trip' : 'Save Changes'}</span>
                                        </button>
                                    </>
                                ) : (
                                    <>
                                        {hasPermission('DRIVER_TRIPS', 'edit') && (
                                            <button
                                                type="button"
                                                onClick={handleModalEdit}
                                                className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-medium text-sm transition-colors shadow-sm flex items-center gap-1.5"
                                            >
                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                                </svg>
                                                <span>Edit Trip</span>
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={handleModalClose}
                                            className="px-4 py-2 border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-lg font-medium text-sm transition-colors shadow-xs"
                                        >
                                            Close
                                        </button>
                                    </>
                                )}
                            </div>
                        </div>

                        {/* Modal Content */}
                        <div className="flex-1 overflow-auto px-6 py-4">
                            <div className="w-full">
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-3">
                                    {/* Company */}
                                    <div>
                                        <label className="block text-xs font-semibold text-gray-700 mb-1">
                                            Company <span className="text-red-500">*</span>
                                        </label>
                                        {isEditingInModal ? (
                                            <div className="w-full px-3 py-2 bg-gray-50 border border-gray-300 rounded-lg text-sm text-black font-semibold min-h-[38px] flex items-center">
                                                {memoizedCompanyName}
                                            </div>
                                        ) : (
                                            <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                <p className="text-black">{selectedTrip?.pr_company_name || '-'}</p>
                                            </div>
                                        )}
                                    </div>

                                    {/* Driver */}
                                    <div>
                                        <label className="block text-xs font-semibold text-gray-700 mb-1">
                                            Driver <span className="text-red-500">*</span>
                                        </label>
                                        {isEditingInModal ? (
                                            <select
                                                autoFocus
                                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                value={modalForm.pr_driver_employee_id}
                                                onChange={(e) => setModalForm({ ...modalForm, pr_driver_employee_id: e.target.value })}
                                            >
                                                <option value="">Select Driver</option>
                                                {modalDrivers.map((d) => (
                                                    <option key={d.id} value={d.id}>
                                                        {d.pr_employee_id} - {d.pr_first_name} {d.pr_middle_name || ''} {d.pr_last_name}
                                                    </option>
                                                ))}
                                            </select>
                                        ) : (
                                            <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                <p className="text-black">{selectedTrip?.driver_name || '-'}</p>
                                            </div>
                                        )}
                                    </div>

                                    {/* Vehicle No */}
                                    <div>
                                        <label className="block text-xs font-semibold text-gray-700 mb-1">
                                            Vehicle No <span className="text-red-500">*</span> <span className="text-[10px] text-gray-500 font-normal">(e.g. TN 01 AB 1234)</span>
                                        </label>
                                        {isEditingInModal ? (
                                            <input
                                                type="text"
                                                placeholder="e.g. TN 01 AB 1234"
                                                maxLength={13}
                                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px] uppercase"
                                                value={modalForm.pr_vehicle_no || ''}
                                                onChange={(e) => {
                                                    const formatted = formatVehicleNumber(e.target.value);
                                                    setModalForm({ ...modalForm, pr_vehicle_no: formatted });
                                                }}
                                            />
                                        ) : (
                                            <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                <p className="text-black font-semibold">{selectedTrip?.pr_vehicle_no || '-'}</p>
                                            </div>
                                        )}
                                    </div>

                                    {/* Trip Purpose */}
                                    <div>
                                        <label className="block text-xs font-semibold text-gray-700 mb-1">Trip Purpose</label>
                                        {isEditingInModal ? (
                                            <input
                                                type="text"
                                                placeholder="e.g. Client visit, Delivery"
                                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                value={modalForm.pr_trip_purpose || ''}
                                                onChange={(e) => setModalForm({ ...modalForm, pr_trip_purpose: e.target.value })}
                                            />
                                        ) : (
                                            <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                <p className="text-black">{selectedTrip?.pr_trip_purpose || '-'}</p>
                                            </div>
                                        )}
                                    </div>

                                    {/* Trip Date (Start) */}
                                    <div>
                                        <label className="block text-xs font-semibold text-gray-700 mb-1">
                                            Trip Start Date <span className="text-red-500">*</span>
                                        </label>
                                        {isEditingInModal ? (
                                            <input
                                                type="date"
                                                min="1900-01-01"
                                                max="9999-12-31"
                                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                value={modalForm.pr_trip_date || ''}
                                                onChange={(e) => handleDateChange('pr_trip_date', e.target.value)}
                                            />
                                        ) : (
                                            <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                <p className="text-black">
                                                    {selectedTrip?.pr_trip_date ? formatDate(selectedTrip.pr_trip_date) : '-'}
                                                </p>
                                            </div>
                                        )}
                                    </div>

                                    {/* Start Time */}
                                    <div>
                                        <label className="block text-xs font-semibold text-gray-700 mb-1">Start Time</label>
                                        {isEditingInModal ? (
                                            <input
                                                type="time"
                                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                value={modalForm.pr_start_time || ''}
                                                onChange={(e) => setModalForm({ ...modalForm, pr_start_time: e.target.value })}
                                            />
                                        ) : (
                                            <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                <p className="text-black">{selectedTrip?.pr_start_time || '-'}</p>
                                            </div>
                                        )}
                                    </div>

                                    {/* Trip End Date */}
                                    <div>
                                        <label className="block text-xs font-semibold text-gray-700 mb-1">Trip End Date</label>
                                        {isEditingInModal ? (
                                            <input
                                                type="date"
                                                min={modalForm.pr_trip_date || "1900-01-01"}
                                                max="9999-12-31"
                                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                value={modalForm.pr_trip_end_date || ''}
                                                onChange={(e) => handleDateChange('pr_trip_end_date', e.target.value)}
                                            />
                                        ) : (
                                            <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                <p className="text-black">
                                                    {selectedTrip?.pr_trip_end_date ? formatDate(selectedTrip.pr_trip_end_date) : '-'}
                                                </p>
                                            </div>
                                        )}
                                    </div>

                                    {/* End Time */}
                                    <div>
                                        <label className="block text-xs font-semibold text-gray-700 mb-1">End Time</label>
                                        {isEditingInModal ? (
                                            <input
                                                type="time"
                                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                value={modalForm.pr_end_time}
                                                onChange={(e) => setModalForm({ ...modalForm, pr_end_time: e.target.value })}
                                            />
                                        ) : (
                                            <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                <p className="text-black">{selectedTrip?.pr_end_time || '-'}</p>
                                            </div>
                                        )}
                                    </div>

                                    {/* From Location */}
                                    <div>
                                        <label className="block text-xs font-semibold text-gray-700 mb-1">From Location</label>
                                        {isEditingInModal ? (
                                            <input
                                                type="text"
                                                placeholder="Starting location"
                                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                value={modalForm.pr_from_location}
                                                onChange={(e) => {
                                                    const formatter = getFormatter('pr_from_location');
                                                    setModalForm({ ...modalForm, pr_from_location: formatter ? formatter(e.target.value) : e.target.value });
                                                }}
                                            />
                                        ) : (
                                            <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                <p className="text-black">{capitalizeWords(selectedTrip?.pr_from_location || '') || '-'}</p>
                                            </div>
                                        )}
                                    </div>

                                    {/* To Location */}
                                    <div>
                                        <label className="block text-xs font-semibold text-gray-700 mb-1">To Location</label>
                                        {isEditingInModal ? (
                                            <input
                                                type="text"
                                                placeholder="Destination location"
                                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                value={modalForm.pr_to_location}
                                                onChange={(e) => {
                                                    const formatter = getFormatter('pr_to_location');
                                                    setModalForm({ ...modalForm, pr_to_location: formatter ? formatter(e.target.value) : e.target.value });
                                                }}
                                            />
                                        ) : (
                                            <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                <p className="text-black">{capitalizeWords(selectedTrip?.pr_to_location || '') || '-'}</p>
                                            </div>
                                        )}
                                    </div>

                                    {/* Kilometers (Start, End, Total) */}
                                    <div className="md:col-span-2 grid grid-cols-1 sm:grid-cols-3 gap-3">
                                        <div>
                                            <label className="block text-xs font-semibold text-gray-700 mb-1">Start KM</label>
                                            {isEditingInModal ? (
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    placeholder="0.00"
                                                    className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                    value={modalForm.pr_start_km}
                                                    onChange={(e) => setModalForm({ ...modalForm, pr_start_km: e.target.value })}
                                                />
                                            ) : (
                                                <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                    <p className="text-black">{selectedTrip?.pr_start_km || '-'}</p>
                                                </div>
                                            )}
                                        </div>

                                        <div>
                                            <label className="block text-xs font-semibold text-gray-700 mb-1">End KM</label>
                                            {isEditingInModal ? (
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    placeholder="0.00"
                                                    className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                    value={modalForm.pr_end_km}
                                                    onChange={(e) => setModalForm({ ...modalForm, pr_end_km: e.target.value })}
                                                />
                                            ) : (
                                                <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                    <p className="text-black">{selectedTrip?.pr_end_km || '-'}</p>
                                                </div>
                                            )}
                                        </div>

                                        <div>
                                            <label className="block text-xs font-semibold text-gray-700 mb-1">
                                                Total KM <span className="text-[10px] text-gray-500 font-normal">(Auto)</span>
                                            </label>
                                            {isEditingInModal ? (
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    className="w-full px-3 py-2 bg-gray-100 border border-gray-300 rounded-lg text-sm text-black font-semibold focus:ring-2 focus:ring-blue-500 outline-none h-[38px]"
                                                    value={modalForm.pr_total_km}
                                                    onChange={(e) => setModalForm({ ...modalForm, pr_total_km: e.target.value })}
                                                    readOnly
                                                />
                                            ) : (
                                                <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                    <p className="text-black font-semibold">{selectedTrip?.pr_total_km || '-'}</p>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {/* Financials (Driver Amount, Fuel Cost, Other Expenses) */}
                                    <div className="md:col-span-2 grid grid-cols-1 sm:grid-cols-3 gap-3">
                                        <div>
                                            <label className="block text-xs font-semibold text-gray-700 mb-1">Driver Amount (₹)</label>
                                            {isEditingInModal ? (
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    placeholder="0.00"
                                                    className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                    value={modalForm.pr_driver_amount}
                                                    onChange={(e) => setModalForm({ ...modalForm, pr_driver_amount: e.target.value })}
                                                />
                                            ) : (
                                                <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                    <p className="text-black">
                                                        {selectedTrip?.pr_driver_amount ? formatCurrency(parseFloat(selectedTrip.pr_driver_amount)) : '-'}
                                                    </p>
                                                </div>
                                            )}
                                        </div>

                                        <div>
                                            <label className="block text-xs font-semibold text-gray-700 mb-1">Fuel Cost (₹)</label>
                                            {isEditingInModal ? (
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    placeholder="0.00"
                                                    className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                    value={modalForm.pr_fuel_cost}
                                                    onChange={(e) => setModalForm({ ...modalForm, pr_fuel_cost: e.target.value })}
                                                />
                                            ) : (
                                                <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                    <p className="text-black">
                                                        {selectedTrip?.pr_fuel_cost ? formatCurrency(parseFloat(selectedTrip.pr_fuel_cost)) : '-'}
                                                    </p>
                                                </div>
                                            )}
                                        </div>

                                        <div>
                                            <label className="block text-xs font-semibold text-gray-700 mb-1">Other Expenses (₹)</label>
                                            {isEditingInModal ? (
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    placeholder="0.00"
                                                    className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                    value={modalForm.pr_other_expenses}
                                                    onChange={(e) => setModalForm({ ...modalForm, pr_other_expenses: e.target.value })}
                                                />
                                            ) : (
                                                <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 text-sm min-h-[38px] flex items-center">
                                                    <p className="text-black">
                                                        {selectedTrip?.pr_other_expenses ? formatCurrency(parseFloat(selectedTrip.pr_other_expenses)) : '-'}
                                                    </p>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {/* Trip Status */}
                                    <div>
                                        <label className="block text-xs font-semibold text-gray-700 mb-1">Trip Status</label>
                                        {isEditingInModal ? (
                                            <select
                                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                value={modalForm.pr_trip_status}
                                                onChange={(e) => setModalForm({ ...modalForm, pr_trip_status: e.target.value })}
                                            >
                                                <option value="PLANNED">Planned</option>
                                                <option value="ONGOING">Ongoing</option>
                                                <option value="COMPLETED">Completed</option>
                                                <option value="CANCELLED">Cancelled</option>
                                            </select>
                                        ) : (
                                            <div className="px-3 py-1.5 bg-gray-100 rounded-lg border border-gray-300 inline-block text-sm">
                                                <span className="text-black font-medium">{selectedTrip?.pr_trip_status || '-'}</span>
                                            </div>
                                        )}
                                    </div>

                                    {/* Salary Status */}
                                    <div>
                                        <label className="block text-xs font-semibold text-gray-700 mb-1">Salary Status</label>
                                        {isEditingInModal ? (
                                            <select
                                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none h-[38px]"
                                                value={modalForm.pr_salary_status}
                                                onChange={(e) => setModalForm({ ...modalForm, pr_salary_status: e.target.value })}
                                            >
                                                <option value="PENDING">Pending</option>
                                                <option value="PROCESSED">Processed</option>
                                                <option value="PAID">Paid</option>
                                                <option value="HOLD">Hold</option>
                                            </select>
                                        ) : (
                                            <div className="px-3 py-1.5 bg-gray-100 rounded-lg border border-gray-300 inline-block text-sm">
                                                <span className="text-black font-medium">{selectedTrip?.pr_salary_status || '-'}</span>
                                            </div>
                                        )}
                                    </div>

                                    {/* Remarks */}
                                    <div className="md:col-span-2">
                                        <label className="block text-xs font-semibold text-gray-700 mb-1">Remarks</label>
                                        {isEditingInModal ? (
                                            <textarea
                                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-black focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none resize-none"
                                                rows={2}
                                                placeholder="Add remarks or notes..."
                                                value={modalForm.pr_remarks}
                                                onChange={(e) => setModalForm({ ...modalForm, pr_remarks: e.target.value })}
                                            />
                                        ) : (
                                            <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-300 min-h-[50px] text-sm">
                                                <p className="text-black">{selectedTrip?.pr_remarks || '-'}</p>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}