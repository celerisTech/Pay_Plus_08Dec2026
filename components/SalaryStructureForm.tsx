'use client';

import React, { useState, useEffect, useMemo, forwardRef, useImperativeHandle, useRef } from 'react';
import { SalaryStructure, SalaryBreakdown } from '@/lib/types';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { resolveActiveCompany } from '@/app/utils/companyHelper';
import { Layers, Calendar, Clock, Sun, Plus, Edit2, Trash2 } from 'lucide-react';
export interface SalaryFormData {
    ctc: string;
    pr_tax_regime: 'OLD' | 'NEW';
    pr_formula_mode: 'OLD' | 'NEW';
    pr_deduction_basis: 'TOTAL_SALARY' | 'NET_SALARY';
    pr_has_components_division: number;
    pr_daily_rate: number;
    pr_hourly_rate: number;
    pr_weekly_rate: number;
    pr_basic_percent: number;
    pr_hra_percent: number;
    pr_conveyance_percent: number;
    pr_medical_percent: number;
    pr_da_percent: number;
    pr_lta_percent: number;
    pr_special_allowance_percent: number;
    pr_bonus_percent: number;
    pr_pf_percent: number;
    pr_pf_amount: number;
    pr_pf_include_attendance: number;
    pr_esi_percent: number;
    pr_esi_include_attendance: number;
    pr_professional_tax: number;
    pr_tds: number;
    pr_split_amount: number;
    pr_effective_from: string;
    pr_effective_to: string;
}

export const initialSalaryFormData: SalaryFormData = {
    ctc: '',
    pr_tax_regime: 'NEW',
    pr_formula_mode: 'NEW',
    pr_deduction_basis: 'TOTAL_SALARY',
    pr_has_components_division: 1,
    pr_daily_rate: 0,
    pr_hourly_rate: 0,
    pr_weekly_rate: 0,
    pr_basic_percent: 40,
    pr_hra_percent: 20,
    pr_conveyance_percent: 5,
    pr_medical_percent: 5,
    pr_da_percent: 0,
    pr_lta_percent: 10,
    pr_special_allowance_percent: 0,
    pr_bonus_percent: 0,
    pr_pf_percent: 0,
    pr_pf_amount: 0,
    pr_pf_include_attendance: 0,
    pr_esi_percent: 0.75,
    pr_esi_include_attendance: 0,
    pr_professional_tax: 0,
    pr_tds: 0,
    pr_split_amount: 0,
    pr_effective_from: '',
    pr_effective_to: '',
};

export interface SalaryStructureFormHandle {
    getPayload: (overrideEmployeeId?: string | number, overrideCompanyId?: string | number) => any;
    validate: (showAlertOnError?: boolean) => boolean;
    getValidationResult: () => { isValid: boolean; message: string };
    hasSalaryData: () => boolean;
    isDirty: () => boolean;
    getFormData: () => SalaryFormData;
    getSalaryBreakdown: () => SalaryBreakdown;
    resetForm: () => void;
    loadHistoricalRecord: (record: SalaryStructure) => void;
}

export interface SalaryStructureFormProps {
    employeeId?: string | number | null;
    companyId?: string | number | null;
    companies?: any[];
    selectedEmployeeIds?: string[];
    initialData?: Partial<SalaryFormData>;
    salaryType?: string;
    employeeType?: string;
    isDriver?: boolean;
    onSalaryTypeChange?: (newType: 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY') => void;
    onGoToPersonalInfo?: () => void;
    onChange?: (state: {
        formData: SalaryFormData;
        salaryBreakdown: SalaryBreakdown;
        payload: any;
        hasSalaryData: boolean;
        salaryFrequency: 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY';
    }) => void;
    showSaveButton?: boolean;
    saveButtonText?: string;
    onSaveSuccess?: () => void;
    onSave?: (payload: any) => Promise<boolean | void>;
    showHistory?: boolean;
    showHeader?: boolean;
    title?: string;
    description?: string;
    className?: string;
    readOnly?: boolean;
}

export const SalaryStructureForm = forwardRef<SalaryStructureFormHandle, SalaryStructureFormProps>(({
    employeeId,
    companyId,
    companies: propCompanies,
    selectedEmployeeIds,
    initialData,
    salaryType,
    employeeType,
    isDriver,
    onSalaryTypeChange,
    onGoToPersonalInfo,
    onChange,
    showSaveButton = false,
    saveButtonText = 'Save Salary Structure',
    onSaveSuccess,
    onSave,
    showHistory = false,
    showHeader = false,
    title = 'Salary Structure',
    description = 'Configure salary components and statutory details',
    className = '',
    readOnly = false,
}, ref) => {
    const { showAlert, showConfirm } = useModal();
    const { hasPermission } = usePermissions();

    const normalizedSalaryType = useMemo(() => {
        if (!salaryType) return '';
        return salaryType.toUpperCase().trim();
    }, [salaryType]);

    const isDriverEmployee = useMemo(() => {
        return Boolean(
            isDriver ||
            employeeType?.toUpperCase() === 'DRIVER' ||
            normalizedSalaryType === 'TRIP'
        );
    }, [isDriver, employeeType, normalizedSalaryType]);

    const initialFreq = useMemo<'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY'>(() => {
        if (['MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY'].includes(normalizedSalaryType)) {
            return normalizedSalaryType as any;
        }
        return 'MONTHLY';
    }, [normalizedSalaryType]);

    const [definedType, setDefinedType] = useState<string | null>(() => {
        if (salaryType && ['MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY'].includes(salaryType.toUpperCase().trim())) {
            return salaryType.toUpperCase().trim();
        }
        return null;
    });
    const [isChangingType, setIsChangingType] = useState(false);
    const [loading, setLoading] = useState(false);
    const [fetchedCompanies, setFetchedCompanies] = useState<any[]>([]);
    const [salaryFrequency, setSalaryFrequency] = useState<'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY'>(initialFreq);
    const [isMonthly, setIsMonthly] = useState(true);
    const [hasComponentsDivision, setHasComponentsDivision] = useState(true);
    const [workingDaysPerWeek, setWorkingDaysPerWeek] = useState<number>(6);
    const [weeklyOffDay, setWeeklyOffDay] = useState<string>('Sunday');
    const [workingHoursPerDay, setWorkingHoursPerDay] = useState<number>(9);
    const [showAdvanced, setShowAdvanced] = useState(true);
    const [epfApplicable, setEpfApplicable] = useState(false);
    const [esiApplicable, setEsiApplicable] = useState(false);
    const [history, setHistory] = useState<SalaryStructure[]>([]);
    const [historyLoading, setHistoryLoading] = useState(false);
    const [inputMode, setInputMode] = useState<'PERCENTAGE' | 'AMOUNT'>('PERCENTAGE');
    const originalDataRef = useRef<string | null>(null);
    const frequencyValuesRef = useRef<{
        MONTHLY?: string;
        WEEKLY?: string;
        DAILY?: string;
        HOURLY?: string;
    }>({});
    const [formData, setFormData] = useState<SalaryFormData>(() => ({
        ...initialSalaryFormData,
        pr_effective_from: initialSalaryFormData.pr_effective_from || '',
        ...(initialData || {})
    }));

    // Companies resolution
    const companies = propCompanies && propCompanies.length > 0 ? propCompanies : fetchedCompanies;

    useEffect(() => {
        if (!propCompanies || propCompanies.length === 0) {
            authenticatedFetch('/api/company')
                .then(res => res.json())
                .then(result => {
                    if (result.success && Array.isArray(result.data)) {
                        setFetchedCompanies(result.data);
                    }
                })
                .catch(err => console.error('Failed to fetch companies in SalaryStructureForm:', err));
        }
    }, [propCompanies]);

    const activeCompanyId = useMemo(() => {
        if (companyId) return String(companyId);
        if (companies.length > 0) {
            const resolved = resolveActiveCompany(companies);
            return resolved ? String(resolved.pr_company_id) : String(companies[0].pr_company_id);
        }
        return '';
    }, [companyId, companies]);
    const currentCompany = useMemo(() => {
        return companies.find(c => String(c.pr_company_id) === String(activeCompanyId));
    }, [companies, activeCompanyId]);

    const fullDayHours = useMemo(() => {
        return parseFloat(currentCompany?.pr_full_day_hours);
    }, [currentCompany]);

    const workingDaysPerMonth = useMemo(() => {
        return parseFloat(currentCompany?.pr_working_days_per_month) || 30.0;
    }, [currentCompany]);

    const fromMonthly = (monthly: number, targetFreq: 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY') => {
        const hours = fullDayHours > 0 ? fullDayHours : 0;
        switch (targetFreq) {
            case 'DAILY': return Math.round((monthly / 30) * 100) / 100;
            case 'HOURLY': return hours > 0 ? Math.round((monthly / 30 / hours) * 100) / 100 : 0;
            case 'WEEKLY': return Math.round(((monthly / 30) * 7) * 100) / 100;
            default: return monthly;
        }
    };

    const toMonthly = (val: number, freq: 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY') => {
        const hours = fullDayHours > 0 ? fullDayHours : 0;
        switch (freq) {
            case 'DAILY': {
                const raw = val * 30;
                if (frequencyValuesRef.current.MONTHLY) {
                    const cachedM = parseFloat(frequencyValuesRef.current.MONTHLY);
                    if (cachedM > 0 && Math.abs(val - fromMonthly(cachedM, 'DAILY')) < 0.01) {
                        return cachedM;
                    }
                }
                return Math.round(raw * 100) / 100;
            }
            case 'HOURLY': {
                const raw = val * hours * 30;
                if (frequencyValuesRef.current.MONTHLY) {
                    const cachedM = parseFloat(frequencyValuesRef.current.MONTHLY);
                    if (cachedM > 0 && Math.abs(val - fromMonthly(cachedM, 'HOURLY')) < 0.01) {
                        return cachedM;
                    }
                }
                // Smart snap check against rounding truncation (e.g. 44.44 * 270 = 11998.80 -> 12000)
                const hrsPerMonth = 30 * hours;
                const maxDiff = 0.005 * hrsPerMonth; // 1.35
                const nearest100 = Math.round(raw / 100) * 100;
                const nearest10 = Math.round(raw / 10) * 10;
                const nearestInt = Math.round(raw);
                if (Math.abs(raw - nearest100) <= maxDiff + 0.001 && parseFloat((nearest100 / hrsPerMonth).toFixed(2)) === parseFloat(val.toFixed(2))) {
                    return nearest100;
                }
                if (Math.abs(raw - nearest10) <= maxDiff + 0.001 && parseFloat((nearest10 / hrsPerMonth).toFixed(2)) === parseFloat(val.toFixed(2))) {
                    return nearest10;
                }
                if (Math.abs(raw - (nearestInt + 1)) <= maxDiff + 0.001 && parseFloat(((nearestInt + 1) / hrsPerMonth).toFixed(2)) === parseFloat(val.toFixed(2))) {
                    return nearestInt + 1;
                }
                if (Math.abs(raw - (nearestInt - 1)) <= maxDiff + 0.001 && parseFloat(((nearestInt - 1) / hrsPerMonth).toFixed(2)) === parseFloat(val.toFixed(2))) {
                    return nearestInt - 1;
                }
                return Math.round(raw * 100) / 100;
            }
            case 'WEEKLY': {
                const raw = (val / 7) * 30;
                if (frequencyValuesRef.current.MONTHLY) {
                    const cachedM = parseFloat(frequencyValuesRef.current.MONTHLY);
                    if (cachedM > 0 && Math.abs(val - fromMonthly(cachedM, 'WEEKLY')) < 0.01) {
                        return cachedM;
                    }
                }
                return Math.round(raw * 100) / 100;
            }
            default: return val;
        }
    };

    const handleFrequencySwitch = (newFreq: 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY') => {
        if (formData.ctc) {
            const currentVal = parseFloat(formData.ctc) || 0;
            const lastFreq = salaryFrequency;

            let targetValStr = '';

            // Check if we can directly restore from memory cache
            const cachedTarget = frequencyValuesRef.current[newFreq];
            const cachedCurrent = frequencyValuesRef.current[lastFreq];

            if (cachedTarget && cachedCurrent && parseFloat(formData.ctc) === parseFloat(cachedCurrent)) {
                targetValStr = cachedTarget;
            } else {
                const currentMonthly = toMonthly(currentVal, lastFreq);
                const converted = fromMonthly(currentMonthly, newFreq);

                if (newFreq === 'MONTHLY') {
                    if (Math.abs(converted - Math.round(converted)) < 0.0001) {
                        targetValStr = Math.round(converted).toString();
                    } else {
                        targetValStr = (Math.round(converted * 100) / 100).toString();
                    }
                } else {
                    const rounded2 = Math.round(converted * 100) / 100;
                    targetValStr = rounded2 % 1 === 0 ? rounded2.toString() : rounded2.toFixed(2);
                }
            }

            // Update cache
            frequencyValuesRef.current[lastFreq] = formData.ctc;
            frequencyValuesRef.current[newFreq] = targetValStr;
            if (newFreq === 'MONTHLY') {
                frequencyValuesRef.current.MONTHLY = targetValStr;
            }

            setFormData(prev => ({
                ...prev,
                ctc: targetValStr
            }));
        }
        setSalaryFrequency(newFreq);
        setIsMonthly(true);
    };

    // Keep salaryFrequency and definedType in sync whenever salaryType prop changes
    useEffect(() => {
        if (salaryType && ['MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY'].includes(salaryType.toUpperCase().trim())) {
            const norm = salaryType.toUpperCase().trim() as 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY';
            setDefinedType(norm);
            setIsChangingType(false);
            if (norm !== salaryFrequency) {
                if (norm === 'HOURLY' && formData.pr_hourly_rate && formData.pr_hourly_rate > 0) {
                    setFormData(prev => ({ ...prev, ctc: Number(formData.pr_hourly_rate).toString() }));
                    setSalaryFrequency('HOURLY');
                    setIsMonthly(true);
                } else if (norm === 'DAILY' && formData.pr_daily_rate && formData.pr_daily_rate > 0) {
                    setFormData(prev => ({ ...prev, ctc: Number(formData.pr_daily_rate).toString() }));
                    setSalaryFrequency('DAILY');
                    setIsMonthly(true);
                } else if (norm === 'WEEKLY' && formData.pr_weekly_rate && formData.pr_weekly_rate > 0) {
                    setFormData(prev => ({ ...prev, ctc: Number(formData.pr_weekly_rate).toString() }));
                    setSalaryFrequency('WEEKLY');
                    setIsMonthly(true);
                } else {
                    handleFrequencySwitch(norm);
                }
            }
        } else if (!salaryType) {
            setDefinedType(null);
            setIsChangingType(false);
        }
    }, [salaryType]);

    const onSelectFrequency = (newFreq: 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY') => {
        handleFrequencySwitch(newFreq);
        setDefinedType(newFreq);
        setIsChangingType(false);
        onSalaryTypeChange?.(newFreq);
    };

    // Fetch existing structure and history if employeeId is provided
    useEffect(() => {
        if (employeeId && String(employeeId).trim() !== '' && String(employeeId) !== '0') {
            fetchExistingStructure(String(employeeId));
             if (showHistory && !isDriverEmployee) {
                fetchHistory(String(employeeId));
            }
        }
    }, [employeeId, showHistory, isDriverEmployee]);

    const fetchExistingStructure = async (empId: string) => {
        try {
            const response = await authenticatedFetch(`/api/salary?employeeId=${empId}`);
            if (!response.ok) return;
            const result = await response.json();
            if (result.success && result.data) {
                const structure = result.data;
                const ctcValue = structure.pr_ctc_monthly || structure.pr_ctc_annual / 12 || 0;

                // 1. Detect frequency: Check defined salary type first
                const rawType = salaryType || (structure as any).emp_salary_type || (structure as any).pr_salary_type;
                const normalizedType = rawType ? String(rawType).toUpperCase().trim() : '';

                let detectedFreq: 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY' = 'MONTHLY';
                if (['MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY'].includes(normalizedType)) {
                    detectedFreq = normalizedType as any;
                } else if (structure.pr_hourly_rate && Number(structure.pr_hourly_rate) > 0 && (!structure.pr_daily_rate || Number(structure.pr_daily_rate) <= 0)) {
                    detectedFreq = 'HOURLY';
                } else if (structure.pr_daily_rate && Number(structure.pr_daily_rate) > 0 && (!structure.pr_hourly_rate || Number(structure.pr_hourly_rate) <= 0)) {
                    detectedFreq = 'DAILY';
                } else if (structure.pr_weekly_rate && Number(structure.pr_weekly_rate) > 0) {
                    detectedFreq = 'WEEKLY';
                }

                // 2. Set displayedCtc according to the detected frequency
                let displayedCtc = ctcValue > 0 ? ctcValue.toString() : '';
                if (detectedFreq === 'HOURLY') {
                    if (structure.pr_hourly_rate !== null && structure.pr_hourly_rate !== undefined && Number(structure.pr_hourly_rate) > 0) {
                        displayedCtc = Number(structure.pr_hourly_rate).toFixed(2);
                    } else if (ctcValue > 0) {
                        displayedCtc = fromMonthly(ctcValue, 'HOURLY').toFixed(2);
                    } else {
                        displayedCtc = '';
                    }
                } else if (detectedFreq === 'DAILY') {
                    if (structure.pr_daily_rate !== null && structure.pr_daily_rate !== undefined && Number(structure.pr_daily_rate) > 0) {
                        displayedCtc = Number(structure.pr_daily_rate).toFixed(2);
                    } else if (ctcValue > 0) {
                        displayedCtc = fromMonthly(ctcValue, 'DAILY').toFixed(2);
                    } else {
                        displayedCtc = '';
                    }
                } else if (detectedFreq === 'WEEKLY') {
                    if (structure.pr_weekly_rate !== null && structure.pr_weekly_rate !== undefined && Number(structure.pr_weekly_rate) > 0) {
                        displayedCtc = Number(structure.pr_weekly_rate).toFixed(2);
                    } else if (ctcValue > 0) {
                        displayedCtc = fromMonthly(ctcValue, 'WEEKLY').toFixed(2);
                    } else {
                        displayedCtc = '';
                    }
                } else {
                    const monthlyVal = structure.pr_ctc_monthly || ctcValue;
                    displayedCtc = monthlyVal > 0 ? (Number(monthlyVal) % 1 === 0 ? Math.round(Number(monthlyVal)).toString() : Number(monthlyVal).toFixed(2)) : '';
                }

                if (ctcValue > 0) {
                    const mVal = Number(structure.pr_ctc_monthly || ctcValue);
                    frequencyValuesRef.current.MONTHLY = mVal % 1 === 0 ? Math.round(mVal).toString() : mVal.toFixed(2);
                }
                if (structure.pr_hourly_rate && Number(structure.pr_hourly_rate) > 0) {
                    frequencyValuesRef.current.HOURLY = Number(structure.pr_hourly_rate).toFixed(2);
                }
                if (structure.pr_daily_rate && Number(structure.pr_daily_rate) > 0) {
                    frequencyValuesRef.current.DAILY = Number(structure.pr_daily_rate).toFixed(2);
                }
                if (structure.pr_weekly_rate && Number(structure.pr_weekly_rate) > 0) {
                    frequencyValuesRef.current.WEEKLY = Number(structure.pr_weekly_rate).toFixed(2);
                }
                frequencyValuesRef.current[detectedFreq] = displayedCtc;

                setSalaryFrequency(detectedFreq);
                setDefinedType(detectedFreq);
                setIsChangingType(false);
                if (onSalaryTypeChange && !salaryType) {
                    onSalaryTypeChange(detectedFreq);
                }

                const loadedData: SalaryFormData = {
                    ctc: displayedCtc,
                    pr_tax_regime: structure.pr_tax_regime || 'NEW',
                    pr_formula_mode: 'NEW',
                    pr_deduction_basis: structure.pr_deduction_basis || 'TOTAL_SALARY',
                    pr_has_components_division: structure.pr_has_components_division !== undefined ? structure.pr_has_components_division : 1,
                    pr_daily_rate: structure.pr_daily_rate || 0,
                    pr_hourly_rate: structure.pr_hourly_rate || 0,
                    pr_weekly_rate: structure.pr_weekly_rate || 0,
                    pr_basic_percent: structure.pr_basic_percent !== undefined && structure.pr_basic_percent !== null ? Number(structure.pr_basic_percent) : 40,
                    pr_hra_percent: structure.pr_hra_percent !== undefined && structure.pr_hra_percent !== null ? Number(structure.pr_hra_percent) : 20,
                    pr_conveyance_percent: structure.pr_conveyance_percent !== undefined && structure.pr_conveyance_percent !== null ? Number(structure.pr_conveyance_percent) : 5,
                    pr_medical_percent: structure.pr_medical_percent !== undefined && structure.pr_medical_percent !== null ? Number(structure.pr_medical_percent) : 5,
                    pr_da_percent: 0,
                    pr_lta_percent: structure.pr_lta_percent !== undefined && structure.pr_lta_percent !== null ? Number(structure.pr_lta_percent) : 10,
                    pr_special_allowance_percent: structure.pr_special_allowance_percent !== undefined && structure.pr_special_allowance_percent !== null ? Number(structure.pr_special_allowance_percent) : 0,
                    pr_bonus_percent: structure.pr_bonus_percent || 0,
                    pr_pf_percent: structure.pr_pf_percent !== undefined && structure.pr_pf_percent !== null ? Number(structure.pr_pf_percent) : 0,
                    pr_pf_amount: structure.pr_pf_amount !== undefined && structure.pr_pf_amount !== null ? Number(structure.pr_pf_amount) : 0,
                    pr_pf_include_attendance: (structure.pr_deduction_basis || 'TOTAL_SALARY') === 'TOTAL_SALARY' ? 0 : (structure.pr_pf_include_attendance !== undefined ? Number(structure.pr_pf_include_attendance) : 0),
                    pr_esi_percent: structure.pr_esi_percent !== undefined && structure.pr_esi_percent !== null ? Number(structure.pr_esi_percent) : 0.75,
                    pr_esi_include_attendance: (structure.pr_deduction_basis || 'TOTAL_SALARY') === 'TOTAL_SALARY' ? 0 : (structure.pr_esi_include_attendance !== undefined ? Number(structure.pr_esi_include_attendance) : 0),
                    pr_professional_tax: structure.pr_professional_tax || 0,
                    pr_tds: structure.pr_tds || 0,
                    pr_split_amount: structure.pr_split_amount || 0,
                    pr_effective_from: structure.pr_effective_from ? structure.pr_effective_from.split('T')[0] : '',
                    pr_effective_to: structure.pr_effective_to ? structure.pr_effective_to.split('T')[0] : '',
                };
                setFormData(loadedData);

                const loadedHasComponentsDivision = structure.pr_has_components_division !== 0;
                const loadedEpfApplicable = Number(structure.pr_pf_amount) > 0 || Number(structure.pr_pf_percent) > 0;
                const loadedEsiApplicable = structure.pr_esi_percent > 0;

                originalDataRef.current = JSON.stringify({
                    formData: loadedData,
                    freq: detectedFreq,
                    hasComponentsDivision: loadedHasComponentsDivision,
                    epfApplicable: loadedEpfApplicable,
                    esiApplicable: loadedEsiApplicable,
                });

                setHasComponentsDivision(loadedHasComponentsDivision);
                if (structure.pr_working_days_per_week) setWorkingDaysPerWeek(structure.pr_working_days_per_week);
                if (structure.pr_weekly_off_day) setWeeklyOffDay(structure.pr_weekly_off_day);
                if (structure.pr_working_hours_per_day) setWorkingHoursPerDay(structure.pr_working_hours_per_day);
                setEpfApplicable(loadedEpfApplicable);
                setEsiApplicable(loadedEsiApplicable);
            } else {
                setEpfApplicable(false);
            }
        } catch (error) {
            console.error('Failed to fetch existing structure:', error);
        }
    };

    const fetchHistory = async (empId: string) => {
        setHistoryLoading(true);
        try {
            const response = await authenticatedFetch(`/api/salary?employeeId=${empId}&history=true`);
            const result = await response.json();
            if (result.success) {
                const rawList = Array.isArray(result.data) ? result.data : [];
                const seen = new Set();
                const uniqueList = rawList.filter((item: any) => {
                    const idKey = item.pr_salary_structure_id;
                    if (idKey !== undefined && idKey !== null) {
                        if (seen.has(idKey)) return false;
                        seen.add(idKey);
                    }
                    return true;
                });
                setHistory(uniqueList);
            }
        } catch (error) {
            console.error('Failed to fetch salary history:', error);
        } finally {
            setHistoryLoading(false);
        }
    };

    const loadHistoricalRecord = (record: SalaryStructure) => {
        const ctcValue = record.pr_ctc_monthly || (record.pr_ctc_annual / 12) || 0;
        const rawType = (record as any).pr_salary_type || (record as any).emp_salary_type || salaryType;
        const normalizedType = rawType ? String(rawType).toUpperCase().trim() : '';

        let detectedFreq: 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY' = 'MONTHLY';
        if (['MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY'].includes(normalizedType)) {
            detectedFreq = normalizedType as any;
        } else if (record.pr_hourly_rate && Number(record.pr_hourly_rate) > 0 && (!record.pr_daily_rate || Number(record.pr_daily_rate) <= 0)) {
            detectedFreq = 'HOURLY';
        } else if (record.pr_daily_rate && Number(record.pr_daily_rate) > 0 && (!record.pr_hourly_rate || Number(record.pr_hourly_rate) <= 0)) {
            detectedFreq = 'DAILY';
        } else if (record.pr_weekly_rate && Number(record.pr_weekly_rate) > 0) {
            detectedFreq = 'WEEKLY';
        }

        let displayedCtc = ctcValue > 0 ? (Number(ctcValue) % 1 === 0 ? Math.round(ctcValue).toString() : Number(ctcValue).toFixed(2)) : '';
        if (detectedFreq === 'HOURLY' && record.pr_hourly_rate && Number(record.pr_hourly_rate) > 0) {
            displayedCtc = Number(record.pr_hourly_rate).toFixed(2);
        } else if (detectedFreq === 'DAILY' && record.pr_daily_rate && Number(record.pr_daily_rate) > 0) {
            displayedCtc = Number(record.pr_daily_rate).toFixed(2);
        } else if (detectedFreq === 'WEEKLY' && record.pr_weekly_rate && Number(record.pr_weekly_rate) > 0) {
            displayedCtc = Number(record.pr_weekly_rate).toFixed(2);
        }

        if (ctcValue > 0) {
            const mVal = Number(record.pr_ctc_monthly || ctcValue);
            frequencyValuesRef.current.MONTHLY = mVal % 1 === 0 ? Math.round(mVal).toString() : mVal.toFixed(2);
        }
        if (record.pr_hourly_rate && Number(record.pr_hourly_rate) > 0) {
            frequencyValuesRef.current.HOURLY = Number(record.pr_hourly_rate).toFixed(2);
        }
        if (record.pr_daily_rate && Number(record.pr_daily_rate) > 0) {
            frequencyValuesRef.current.DAILY = Number(record.pr_daily_rate).toFixed(2);
        }
        if (record.pr_weekly_rate && Number(record.pr_weekly_rate) > 0) {
            frequencyValuesRef.current.WEEKLY = Number(record.pr_weekly_rate).toFixed(2);
        }
        frequencyValuesRef.current[detectedFreq] = displayedCtc;

        setSalaryFrequency(detectedFreq);
        setDefinedType(detectedFreq);
        setIsChangingType(false);
        if (onSalaryTypeChange && !salaryType) {
            onSalaryTypeChange(detectedFreq);
        }
        setFormData({
            ctc: displayedCtc,
            pr_tax_regime: record.pr_tax_regime || 'NEW',
            pr_formula_mode: 'NEW',
            pr_deduction_basis: record.pr_deduction_basis || 'TOTAL_SALARY',
            pr_has_components_division: record.pr_has_components_division !== undefined ? record.pr_has_components_division : 1,
            pr_daily_rate: record.pr_daily_rate || 0,
            pr_hourly_rate: record.pr_hourly_rate || 0,
            pr_weekly_rate: record.pr_weekly_rate || 0,
            pr_basic_percent: record.pr_basic_percent !== undefined && record.pr_basic_percent !== null ? Number(record.pr_basic_percent) : 40,
            pr_hra_percent: record.pr_hra_percent !== undefined && record.pr_hra_percent !== null ? Number(record.pr_hra_percent) : 20,
            pr_conveyance_percent: record.pr_conveyance_percent !== undefined && record.pr_conveyance_percent !== null ? Number(record.pr_conveyance_percent) : 5,
            pr_medical_percent: record.pr_medical_percent !== undefined && record.pr_medical_percent !== null ? Number(record.pr_medical_percent) : 5,
            pr_da_percent: 0,
            pr_lta_percent: record.pr_lta_percent !== undefined && record.pr_lta_percent !== null ? Number(record.pr_lta_percent) : 10,
            pr_special_allowance_percent: record.pr_special_allowance_percent !== undefined && record.pr_special_allowance_percent !== null ? Number(record.pr_special_allowance_percent) : 0,
            pr_bonus_percent: 0,
            pr_pf_percent: record.pr_pf_percent !== undefined && record.pr_pf_percent !== null ? Number(record.pr_pf_percent) : 0,
            pr_pf_amount: record.pr_pf_amount !== undefined && record.pr_pf_amount !== null ? Number(record.pr_pf_amount) : 0,
            pr_pf_include_attendance: (record.pr_deduction_basis || 'TOTAL_SALARY') === 'TOTAL_SALARY' ? 0 : (record.pr_pf_include_attendance !== undefined ? Number(record.pr_pf_include_attendance) : 0),
            pr_esi_percent: record.pr_esi_percent !== undefined && record.pr_esi_percent !== null ? Number(record.pr_esi_percent) : 0.75,
            pr_esi_include_attendance: (record.pr_deduction_basis || 'TOTAL_SALARY') === 'TOTAL_SALARY' ? 0 : (record.pr_esi_include_attendance !== undefined ? Number(record.pr_esi_include_attendance) : 0),
            pr_professional_tax: record.pr_professional_tax || 0,
            pr_tds: record.pr_tds || 0,
            pr_split_amount: record.pr_split_amount || 0,
            pr_effective_from: record.pr_effective_from ? record.pr_effective_from.split('T')[0] : '',
            pr_effective_to: record.pr_effective_to ? record.pr_effective_to.split('T')[0] : '',
        });
        setHasComponentsDivision(record.pr_has_components_division !== 0);
        setEpfApplicable(Number(record.pr_pf_amount) > 0 || Number(record.pr_pf_percent) > 0);
        setEsiApplicable(record.pr_esi_percent > 0);
    };

    const handleDeleteRecord = async (id: number) => {
        const confirmed = await showConfirm(
            'Are you sure you want to deactivate this salary structure? This will preserve it in history but mark it as inactive.',
            'Deactivate Salary Structure'
        );
        if (!confirmed) return;

        try {
            const response = await authenticatedFetch(`/api/salary?id=${id}`, { method: 'DELETE' });
            const result = await response.json();
            if (result.success) {
                await showAlert('Salary structure deactivated successfully', 'success');
                if (employeeId) {
                    fetchHistory(String(employeeId));
                    fetchExistingStructure(String(employeeId));
                }
            } else {
                await showAlert('Error: ' + result.message, 'error');
            }
        } catch (error) {
            await showAlert('Failed to delete salary structure', 'error');
        }
    };

    const handleFocusZero = (e: React.FocusEvent<HTMLInputElement>) => {
        const { name, value } = e.target;
        if (value === '0' || Number(value) === 0) {
            setFormData(prev => ({
                ...prev,
                [name]: ''
            }));
        } else {
            e.target.select();
        }
    };

    const handleBlurZero = (e: React.FocusEvent<HTMLInputElement>) => {
        const { name, value } = e.target;
        if (value === '' || value === null || value === undefined) {
            setFormData(prev => ({
                ...prev,
                [name]: 0
            }));
        }
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { name, value } = e.target;
        let processedValue: any = value;
        if (name === 'ctc') {
            if (value === '' || value === null || value === undefined) {
                processedValue = '';
                frequencyValuesRef.current = {};
            } else {
                const num = parseFloat(value);
                if (isNaN(num)) {
                    processedValue = '';
                    frequencyValuesRef.current = {};
                } else if (num < 0) {
                    processedValue = '0';
                    frequencyValuesRef.current[salaryFrequency] = '0';
                } else {
                    processedValue = value;
                    frequencyValuesRef.current[salaryFrequency] = value;
                    if (salaryFrequency === 'MONTHLY') {
                        frequencyValuesRef.current.MONTHLY = value;
                        delete frequencyValuesRef.current.HOURLY;
                        delete frequencyValuesRef.current.DAILY;
                        delete frequencyValuesRef.current.WEEKLY;
                    } else {
                        delete frequencyValuesRef.current.MONTHLY;
                    }
                }
            }
        } else if (name === 'pr_professional_tax' || name === 'pr_tds') {
            if (value === '' || value === null || value === undefined) {
                processedValue = '';
            } else {
                const num = parseFloat(value);
                if (isNaN(num)) {
                    processedValue = '';
                } else if (num < 0) {
                    processedValue = 0;
                } else {
                    processedValue = value;
                }
            }
        } else if (name.includes('percent') || name.includes('tax') || name.includes('amount')) {
            if (value === '' || value === null || value === undefined) {
                processedValue = '';
            } else {
                processedValue = parseFloat(value);
                if (isNaN(processedValue)) {
                    processedValue = '';
                }
            }
            if (name.includes('percent') && typeof processedValue === 'number') {
                if (processedValue < 0) processedValue = 0;
                if (processedValue > 100) {
                    processedValue = 100;
                    showAlert('Percentage cannot exceed 100%', 'info');
                }
            }
            if (name === 'pr_conveyance_percent') {
                const ctcValue = parseFloat(formData.ctc) || 0;
                const monthlyCtc = toMonthly(ctcValue, salaryFrequency);
                const basicMonthly = (monthlyCtc * formData.pr_basic_percent) / 100;
                if (basicMonthly > 0 && (basicMonthly * (Number(processedValue) || 0)) / 100 > 1600) {
                    const maxPercent = Math.round(((1600 / basicMonthly) * 100) * 100) / 100;
                    processedValue = Math.min(100, maxPercent);
                    showAlert("Conveyance Allowance cannot exceed ₹1,600 per month (₹19,200 per year). It should be less than or equal to 1,600.", "alert");
                }
            }
            if (name === 'pr_pf_percent') {
                const ctcValue = parseFloat(formData.ctc) || 0;
                const monthlyCtc = toMonthly(ctcValue, salaryFrequency);
                const basicMonthly = (monthlyCtc * formData.pr_basic_percent) / 100;
                const pfWageBase = Math.min(basicMonthly, 15000);
                const currentPercent = Number(processedValue) || 0;

                if (pfWageBase > 0) {
                    if ((pfWageBase * currentPercent) / 100 > 1800) {
                        const maxPercent = Math.round(((1800 / pfWageBase) * 100) * 100) / 100;
                        processedValue = Math.min(100, maxPercent);
                        showAlert('Warning: Statutory EPF contribution cannot exceed ₹1,800 per month (statutory ceiling limit).', 'info');
                    }
                } else if (currentPercent > 12) {
                    processedValue = 12;
                    showAlert('Warning: Statutory EPF contribution cannot exceed 12% / ₹1,800 per month (statutory ceiling limit).', 'info');
                }
            }
            if (name === 'pr_pf_amount') {
                if (typeof processedValue === 'number' && processedValue < 0) processedValue = 0;
                if (typeof processedValue === 'number' && processedValue > 1800) {
                    processedValue = 1800;
                    showAlert('Warning: Statutory EPF contribution cannot exceed ₹1,800 per month (statutory ceiling limit).', 'info');
                }
            }
        }
        setFormData(prev => {
            const next = {
                ...prev,
                [name]: processedValue,
                ...(name === 'pr_conveyance_percent' ? { pr_da_percent: 0 } : {})
            };
            if (name === 'pr_pf_percent' && typeof processedValue === 'number') {
                const ctcVal = parseFloat(prev.ctc) || 0;
                const mCtc = toMonthly(ctcVal, salaryFrequency);
                const bMonthly = (mCtc * prev.pr_basic_percent) / 100;
                const pfBase = Math.min(bMonthly, 15000);
                next.pr_pf_amount = Math.min(1800, Math.round((pfBase * processedValue) / 100));
            } else if (name === 'pr_pf_amount' && typeof processedValue === 'number') {
                const ctcVal = parseFloat(prev.ctc) || 0;
                const mCtc = toMonthly(ctcVal, salaryFrequency);
                const bMonthly = (mCtc * prev.pr_basic_percent) / 100;
                const pfBase = Math.min(bMonthly, 15000);
                if (pfBase > 0) {
                    next.pr_pf_percent = Math.round(((processedValue / pfBase) * 100) * 100) / 100;
                }
            }
            return next;
        });
    };

    const handlePfPercentBlur = (e: React.FocusEvent<HTMLInputElement>) => {
        const val = parseFloat(e.target.value);
        if (isNaN(val) || val <= 0) {
            setFormData(prev => ({ ...prev, pr_pf_percent: 12 }));
            return;
        }
        const ctcValue = parseFloat(formData.ctc) || 0;
        const monthlyCtc = toMonthly(ctcValue, salaryFrequency);
        const basicMonthly = (monthlyCtc * formData.pr_basic_percent) / 100;
        const pfWageBase = Math.min(basicMonthly, 15000);
        if (pfWageBase > 0) {
            if ((pfWageBase * val) / 100 > 1800) {
                const maxPercent = Math.round(((1800 / pfWageBase) * 100) * 100) / 100;
                setFormData(prev => ({ ...prev, pr_pf_percent: Math.min(100, maxPercent), pr_pf_amount: 1800 }));
                showAlert('Warning: Statutory EPF contribution cannot exceed ₹1,800 per month (statutory ceiling limit).', 'info');
            }
        } else if (val > 12) {
            setFormData(prev => ({ ...prev, pr_pf_percent: 12 }));
            showAlert('Warning: Statutory EPF contribution cannot exceed 12% / ₹1,800 per month (statutory ceiling limit).', 'info');
        }
    };

    const handlePfAmountBlur = (e: React.FocusEvent<HTMLInputElement>) => {
        const val = parseFloat(e.target.value);
        if (isNaN(val) || val <= 0) {
            setFormData(prev => ({ ...prev, pr_pf_amount: 0 }));
            return;
        }
        if (val > 1800) {
            setFormData(prev => ({ ...prev, pr_pf_amount: 1800 }));
            showAlert('Warning: Statutory EPF contribution cannot exceed ₹1,800 per month (statutory ceiling limit).', 'info');
        }
    };

    const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const { name, value } = e.target;
        let numValue = parseFloat(value) || 0;
        if (numValue < 0) numValue = 0;

        const ctcValue = parseFloat(formData.ctc) || 0;
        const monthlyCtc = toMonthly(ctcValue, salaryFrequency);

        if (monthlyCtc <= 0) {
            showAlert("Please enter a valid CTC first.", "alert");
            return;
        }

        const basicMonthly = (monthlyCtc * formData.pr_basic_percent) / 100;
        let newPercent = 0;

        if (name === 'pr_basic_percent') {
            newPercent = (numValue / monthlyCtc) * 100;
        } else if (name === 'pr_hra_percent') {
            if (basicMonthly <= 0 && numValue > 0) {
                showAlert("Please enter Basic Salary first to set HRA amount.", "alert");
                return;
            }
            newPercent = basicMonthly > 0 ? (numValue / basicMonthly) * 100 : 0;
        } else if (name === 'pr_conveyance_percent') {
            if (numValue > 1600) {
                numValue = 1600;
                showAlert("Conveyance Allowance cannot exceed ₹1,600 per month (₹19,200 per year). It should be less than or equal to 1,600.", "alert");
            }
            newPercent = basicMonthly > 0 ? (numValue / basicMonthly) * 100 : 0;
        } else if (name === 'pr_medical_percent') {
            newPercent = basicMonthly > 0 ? (numValue / basicMonthly) * 100 : 0;
        }

        newPercent = Math.round(newPercent * 100) / 100;
        if (newPercent > 100) newPercent = 100;

        setFormData(prev => ({
            ...prev,
            [name]: newPercent,
            ...(name === 'pr_conveyance_percent' ? { pr_da_percent: 0 } : {})
        }));
    };

    // Calculate salary breakdown
    const salaryBreakdown: SalaryBreakdown = useMemo(() => {
        const ctcValue = parseFloat(formData.ctc) || 0;
        const inputMonthly = toMonthly(ctcValue, salaryFrequency);

        const esiLimit = parseFloat(String(currentCompany?.pr_esi_limit ?? '')) || 0;
        const esiEmployerPercent = parseFloat(String(currentCompany?.pr_esi_employer_percent ?? '')) || 0;

        if (ctcValue <= 0) {
            return {
                ctcMonthly: 0,
                ctcAnnual: 0,
                components: {
                    basic: 0,
                    hra: 0,
                    conveyance: 0,
                    medical: 0,
                    specialAllowance: 0,
                    bonus: 0,
                    da: 0,
                    lta: 0
                },
                grossSalary: 0,
                grossSalaryMonthly: 0,
                standardDeduction: 0,
                taxableIncome: 0,
                deductions: {
                    epfEmployee: 0,
                    epfEmployer: 0,
                    esiEmployee: 0,
                    esiEmployer: 0,
                    professionalTax: 0,
                    incomeTax: 0
                },
                totalDeductions: 0,
                netMonthly: 0,
                netAnnual: 0,
                costToCompany: 0
            };
        }

        const conveyancePercent = formData.pr_conveyance_percent ?? 5;
        const medicalPercent = formData.pr_medical_percent ?? 5;
        const professionalTaxMonthly = hasComponentsDivision ? (formData.pr_professional_tax || 0) : 0;
        const tdsMonthly = hasComponentsDivision ? (parseFloat(String(formData.pr_tds || 0)) || 0) : 0;

        const grossSalaryMonthly = inputMonthly;
        let epfEmployeeMonthly = 0;
        let epfEmployerMonthly = 0;
        let esiEmployeeMonthly = 0;
        let esiEmployerMonthly = 0;

        const basicCalc = (grossSalaryMonthly * formData.pr_basic_percent) / 100;
        const pfWageBaseMonthly = Math.min(basicCalc, 15000);

        if (hasComponentsDivision) {
            if (epfApplicable) {
                if (inputMode === 'AMOUNT') {
                    const amt = Math.min(1800, Math.max(0, Number(formData.pr_pf_amount) || 0));
                    epfEmployeeMonthly = amt;
                    epfEmployerMonthly = amt;
                } else if (formData.pr_pf_percent > 0) {
                    const calcEpf = (pfWageBaseMonthly * formData.pr_pf_percent) / 100;
                    epfEmployeeMonthly = Math.min(1800, calcEpf);
                    epfEmployerMonthly = Math.min(1800, calcEpf);
                } else if (formData.pr_pf_amount > 0) {
                    const amt = Math.min(1800, Math.max(0, Number(formData.pr_pf_amount) || 0));
                    epfEmployeeMonthly = amt;
                    epfEmployerMonthly = amt;
                } else {
                    epfEmployeeMonthly = Math.min(1800, Math.round(pfWageBaseMonthly * 0.12));
                    epfEmployerMonthly = Math.min(1800, Math.round(pfWageBaseMonthly * 0.12));
                }
            }

            if (esiApplicable && esiLimit > 0 && grossSalaryMonthly <= esiLimit) {
                esiEmployeeMonthly = (grossSalaryMonthly * formData.pr_esi_percent) / 100;
                esiEmployerMonthly = esiEmployerPercent > 0 ? (grossSalaryMonthly * esiEmployerPercent) / 100 : 0;
            }
        }

        // Components (monthly)
        const basicMonthly = (grossSalaryMonthly * formData.pr_basic_percent) / 100;
        const hraMonthly = (basicMonthly * formData.pr_hra_percent) / 100;
        const rawConveyance = (basicMonthly * conveyancePercent) / 100;
        const conveyanceMonthly = Math.min(1600, rawConveyance);
        const medicalMonthly = (basicMonthly * medicalPercent) / 100;
        const bonusMonthly = (grossSalaryMonthly * (formData.pr_bonus_percent || 0)) / 100;

        // Special Allowance: Gross - (Basic + HRA + Conveyance + Medical + Bonus)
        const otherComponentsSum = basicMonthly + hraMonthly + conveyanceMonthly + medicalMonthly + bonusMonthly;
        const specialAllowanceMonthly = Math.max(0, Math.round((grossSalaryMonthly - otherComponentsSum) * 100) / 100);

        const grossSalaryAnnual = grossSalaryMonthly * 12;

        // Standard Deduction (New regime: ₹75,000, Old: ₹50,000)
        const standardDeductionAnnual = formData.pr_tax_regime === 'NEW' ? 75000 : 50000;
        const standardDeductionMonthly = standardDeductionAnnual / 12;

        const epfEmployeeAnnual = epfEmployeeMonthly * 12;
        const epfEmployerAnnual = epfEmployerMonthly * 12;
        const esiEmployeeAnnual = esiEmployeeMonthly * 12;
        const professionalTaxAnnual = professionalTaxMonthly * 12;

        // Taxable income
        const taxableIncomeForTaxAnnual = formData.pr_tax_regime === 'NEW'
            ? Math.max(0, grossSalaryAnnual - standardDeductionAnnual)
            : Math.max(0, grossSalaryAnnual - standardDeductionAnnual - epfEmployeeAnnual - esiEmployeeAnnual - professionalTaxAnnual);

        // Tax Calculation (Budget 2025-26)
        let incomeTaxAnnual = 0;
        if (taxableIncomeForTaxAnnual > 0) {
            if (formData.pr_tax_regime === 'NEW') {
                if (taxableIncomeForTaxAnnual <= 1200000) {
                    incomeTaxAnnual = 0;
                } else if (taxableIncomeForTaxAnnual <= 1500000) {
                    incomeTaxAnnual = 400000 * 0.05 + 300000 * 0.10 + 200000 * 0.15 + (taxableIncomeForTaxAnnual - 1200000) * 0.20;
                } else {
                    incomeTaxAnnual = 400000 * 0.05 + 300000 * 0.10 + 200000 * 0.15 + 300000 * 0.20 + (taxableIncomeForTaxAnnual - 1500000) * 0.30;
                }
            } else {
                if (taxableIncomeForTaxAnnual <= 500000) {
                    incomeTaxAnnual = 0;
                } else if (taxableIncomeForTaxAnnual <= 1000000) {
                    incomeTaxAnnual = 250000 * 0.05 + (taxableIncomeForTaxAnnual - 500000) * 0.20;
                } else {
                    incomeTaxAnnual = 250000 * 0.05 + 500000 * 0.20 + (taxableIncomeForTaxAnnual - 1000000) * 0.30;
                }
            }
        }

        let incomeTaxMonthly = incomeTaxAnnual / 12;
        if (tdsMonthly > 0) {
            incomeTaxMonthly = tdsMonthly;
            incomeTaxAnnual = incomeTaxMonthly * 12;
        }

        const totalDeductionsMonthly = epfEmployeeMonthly + esiEmployeeMonthly + professionalTaxMonthly + incomeTaxMonthly;
        const totalDeductionsAnnual = totalDeductionsMonthly * 12;
        const taxableIncomeMonthly = taxableIncomeForTaxAnnual / 12;
        const netMonthly = Math.max(0, grossSalaryMonthly - totalDeductionsMonthly);
        const netAnnual = netMonthly * 12;
        const costToCompanyMonthly = grossSalaryMonthly + epfEmployerMonthly + esiEmployerMonthly;
        const costToCompanyAnnual = costToCompanyMonthly * 12;

        return {
            ctcMonthly: grossSalaryMonthly,
            ctcAnnual: grossSalaryAnnual,
            components: {
                basic: basicMonthly,
                hra: hraMonthly,
                conveyance: conveyanceMonthly,
                medical: medicalMonthly,
                specialAllowance: specialAllowanceMonthly,
                bonus: bonusMonthly,
                da: conveyanceMonthly,
                lta: medicalMonthly
            },
            grossSalary: grossSalaryMonthly,
            grossSalaryMonthly: grossSalaryMonthly,
            standardDeduction: standardDeductionMonthly,
            taxableIncome: taxableIncomeMonthly,
            deductions: {
                epfEmployee: epfEmployeeMonthly,
                epfEmployer: epfEmployerMonthly,
                esiEmployee: esiEmployeeMonthly,
                esiEmployer: esiEmployerMonthly,
                professionalTax: professionalTaxMonthly,
                incomeTax: incomeTaxMonthly
            },
            totalDeductions: totalDeductionsMonthly,
            netMonthly,
            netAnnual,
            costToCompany: costToCompanyMonthly
        };
    }, [formData, epfApplicable, esiApplicable, currentCompany, hasComponentsDivision, salaryFrequency, inputMode]);

    // Build payload helper
    const buildPayload = (overrideEmpId?: string | number, overrideCompId?: string | number) => {
        const ctcMonthly = toMonthly(parseFloat(formData.ctc) || 0, salaryFrequency);
        const autoSpecialPercent = salaryBreakdown.grossSalaryMonthly > 0
            ? Math.round(((salaryBreakdown.components.specialAllowance / salaryBreakdown.grossSalaryMonthly) * 100) * 100) / 100
            : 0;

        const targetEmpId = overrideEmpId ?? employeeId ?? (selectedEmployeeIds && selectedEmployeeIds.length === 1 ? selectedEmployeeIds[0] : null);
        const targetCompId = overrideCompId ?? activeCompanyId;

        return {
            pr_company_id: targetCompId ? Number(targetCompId) : null,
            pr_employee_id: targetEmpId ? Number(targetEmpId) : null,
            pr_ctc_monthly: ctcMonthly,
            pr_ctc_annual: ctcMonthly * 12,
            pr_total_ctc: salaryBreakdown.costToCompany,
            pr_tax_regime: formData.pr_tax_regime,
            pr_deduction_basis: formData.pr_deduction_basis || 'TOTAL_SALARY',
            pr_has_components_division: hasComponentsDivision ? 1 : 0,
            pr_salary_type: salaryFrequency,
            salaryFrequency: salaryFrequency,
            pr_daily_rate: salaryFrequency === 'DAILY'
                ? (parseFloat(formData.ctc) || 0)
                : null,
            pr_hourly_rate: salaryFrequency === 'HOURLY'
                ? (parseFloat(formData.ctc) || 0)
                : null,
            pr_weekly_rate: salaryFrequency === 'WEEKLY'
                ? (parseFloat(formData.ctc) || 0)
                : null,
            pr_working_days_per_week: workingDaysPerWeek,
            pr_weekly_off_day: weeklyOffDay,
            pr_working_hours_per_day: workingHoursPerDay,
            pr_basic_percent: formData.pr_basic_percent,
            pr_hra_percent: formData.pr_hra_percent,
            pr_conveyance_percent: formData.pr_conveyance_percent ?? 5,
            pr_medical_percent: formData.pr_medical_percent ?? 5,
            pr_da_percent: formData.pr_da_percent,
            pr_lta_percent: formData.pr_lta_percent ?? 10,
            pr_special_allowance_percent: autoSpecialPercent,
            pr_bonus_percent: formData.pr_bonus_percent,
            pr_pf_percent: epfApplicable && inputMode === 'PERCENTAGE' ? (Number(formData.pr_pf_percent) || 0) : 0,
            pr_pf_amount: epfApplicable
                ? Math.min(1800, inputMode === 'PERCENTAGE'
                    ? Math.round(salaryBreakdown.deductions.epfEmployee)
                    : (Number(formData.pr_pf_amount) || 0))
                : 0,
            pr_pf_include_attendance: formData.pr_deduction_basis === 'TOTAL_SALARY' ? 0 : (epfApplicable ? formData.pr_pf_include_attendance : 0),
            pr_esi_percent: esiApplicable ? formData.pr_esi_percent : 0,
            pr_esi_include_attendance: formData.pr_deduction_basis === 'TOTAL_SALARY' ? 0 : (esiApplicable ? formData.pr_esi_include_attendance : 0),
            pr_professional_tax: parseFloat(String(formData.pr_professional_tax || 0)) || 0,
            pr_tds: parseFloat(String(formData.pr_tds || 0)) || 0,
            pr_split_amount: formData.pr_split_amount || 0,
            pr_effective_from: formData.pr_effective_from || null,
            pr_effective_to: formData.pr_effective_to || null,
        };
    };

    const hasSalaryData = () => {
        if (isDriverEmployee) {
            return false;
        }
        return Boolean(formData.ctc && parseFloat(formData.ctc) > 0);
    };

    const getSalaryValidationResult = (): { isValid: boolean; message: string } => {
        if (isDriverEmployee) {
            return { isValid: true, message: '' };
        }
        if (!formData.ctc || parseFloat(formData.ctc) <= 0) {
            const freqLabel = salaryFrequency === 'HOURLY' ? 'hourly rate' :
                salaryFrequency === 'DAILY' ? 'daily wage' :
                    salaryFrequency === 'WEEKLY' ? 'weekly salary' : 'monthly CTC';
            return { isValid: false, message: `Please enter a valid ${freqLabel} amount` };
        }
        if (formData.pr_basic_percent < 0 || formData.pr_basic_percent > 100) {
            return { isValid: false, message: 'Basic Salary percentage must be between 0% and 100%' };
        }
        if (formData.pr_hra_percent < 0 || formData.pr_hra_percent > 100) {
            return { isValid: false, message: 'HRA percentage must be between 0% and 100%' };
        }
        if ((formData.pr_conveyance_percent ?? 5) < 0 || (formData.pr_conveyance_percent ?? 5) > 100) {
            return { isValid: false, message: 'Conveyance percentage must be between 0% and 100%' };
        }
        if ((formData.pr_medical_percent ?? 5) < 0 || (formData.pr_medical_percent ?? 5) > 100) {
            return { isValid: false, message: 'Medical percentage must be between 0% and 100%' };
        }
        return { isValid: true, message: '' };
    };

    const validateSalary = (showAlertOnError: boolean = true): boolean => {
        const result = getSalaryValidationResult();
        if (!result.isValid) {
            if (showAlertOnError) {
                showAlert(result.message, 'error');
            }
            return false;
        }
        return true;
    };

    // Propagate changes to parent
    useEffect(() => {
        if (onChange) {
            const payload = buildPayload();
            onChange({
                formData,
                salaryBreakdown,
                payload,
                hasSalaryData: hasSalaryData(),
                salaryFrequency,
            });
        }
    }, [formData, salaryBreakdown, salaryFrequency, hasComponentsDivision, epfApplicable, esiApplicable]);

    // Handle saving
    const handleSave = async () => {
        const isValid = validateSalary();
        if (!isValid) return;

        const targetEmployeeIds = selectedEmployeeIds && selectedEmployeeIds.length > 0
            ? selectedEmployeeIds
            : employeeId
                ? [String(employeeId)]
                : [];

        if (targetEmployeeIds.length === 0) {
            await showAlert('Please select or specify an employee for the salary structure', 'error');
            return;
        }

        if (onSave) {
            const payload = buildPayload(targetEmployeeIds[0]);
            await onSave(payload);
            return;
        }

        setLoading(true);
        let successCount = 0;
        let errorList: string[] = [];

        try {
            for (const empId of targetEmployeeIds) {
                const payload = buildPayload(empId);
                try {
                    const response = await authenticatedFetch('/api/salary', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload),
                    });
                    const result = await response.json();
                    if (result.success) {
                        successCount++;
                    } else {
                        errorList.push(`ID ${empId}: ${result.message}`);
                    }
                } catch (err: any) {
                    errorList.push(`ID ${empId}: Failed to save`);
                }
            }

            if (successCount > 0) {
                originalDataRef.current = JSON.stringify({
                    formData,
                    freq: salaryFrequency,
                    hasComponentsDivision,
                    epfApplicable,
                    esiApplicable,
                });
                await showAlert(`Salary structure saved for ${successCount} employee(s)!`, 'success');
                if (employeeId && showHistory) {
                    fetchHistory(String(employeeId));
                    fetchExistingStructure(String(employeeId));
                }
                onSaveSuccess?.();
            }
            if (errorList.length > 0) {
                await showAlert('Some errors occurred:\n' + errorList.join('\n'), 'error');
            }
        } finally {
            setLoading(false);
        }
    };

    // Imperative ref methods
    useImperativeHandle(ref, () => ({
        getPayload: (overrideEmpId?: string | number, overrideCompId?: string | number) => {
            return buildPayload(overrideEmpId, overrideCompId);
        },
        validate: validateSalary,
        getValidationResult: getSalaryValidationResult,
        hasSalaryData,
        isDirty: () => {
            if (originalDataRef.current === null) {
                return Boolean(formData.ctc && parseFloat(formData.ctc) > 0);
            }
            return JSON.stringify({
                formData,
                freq: salaryFrequency,
                hasComponentsDivision,
                epfApplicable,
                esiApplicable,
            }) !== originalDataRef.current;
        },
        getFormData: () => formData,
        getSalaryBreakdown: () => salaryBreakdown,
        resetForm: () => {
            setFormData({ ...initialSalaryFormData });
            setEpfApplicable(false);
        },
        loadHistoricalRecord,
    }));

    // Currency formatters
    const currencyFormatter = useMemo(() => new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR',
        maximumFractionDigits: 0
    }), []);

    const currencyFormatterWithDecimals = useMemo(() => new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }), []);

    const formatCurrency = (amount: number) => {
        return currencyFormatter.format(amount || 0);
    };

    const formatCurrencyWithDecimals = (amount: number) => {
        return currencyFormatterWithDecimals.format(amount || 0);
    };

    const getFreqValue = (monthlyVal: number) => {
        switch (salaryFrequency) {
            case 'DAILY': return monthlyVal / 30;
            case 'HOURLY': return fullDayHours > 0 ? (monthlyVal / 30 / fullDayHours) : 0;
            case 'WEEKLY': return (monthlyVal / 30) * 7;
            default: return monthlyVal;
        }
    };

    const formatFreqCurrency = (monthlyAmount: number) => {
        const val = getFreqValue(monthlyAmount || 0);
        const isSmallUnit = salaryFrequency === 'HOURLY' || salaryFrequency === 'DAILY' || salaryFrequency === 'WEEKLY';
        return new Intl.NumberFormat('en-IN', {
            style: 'currency',
            currency: 'INR',
            minimumFractionDigits: isSmallUnit ? 2 : 0,
            maximumFractionDigits: isSmallUnit ? 2 : 0
        }).format(val || 0);
    };

    const formContainerRef = useRef<HTMLDivElement>(null);

    const handleAddNewStructure = () => {
        setFormData({ ...initialSalaryFormData });
        setEpfApplicable(false);
        setSalaryFrequency('MONTHLY');
        setIsChangingType(false);
        formContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    const formatEffectiveDate = (dateVal: any) => {
        if (!dateVal) return '—';
        try {
            const d = new Date(dateVal);
            if (isNaN(d.getTime())) return String(dateVal);
            return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
        } catch {
            return String(dateVal);
        }
    };

    const getSalaryTypeBadge = (record: SalaryStructure) => {
        const rawType = record.pr_salary_type || (record as any).emp_salary_type || '';
        const upper = String(rawType).toUpperCase().trim();
        let type = 'Monthly';
        if (upper === 'HOURLY') {
            type = 'Hourly';
        } else if (upper === 'WEEKLY') {
            type = 'Weekly';
        } else if (upper === 'DAILY') {
            type = 'Daily';
        } else if (upper === 'MONTHLY') {
            type = 'Monthly';
        } else if (rawType) {
            type = rawType.charAt(0).toUpperCase() + rawType.slice(1).toLowerCase();
        }

        if (type === 'Hourly') {
            return (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-semibold bg-orange-50 text-orange-700 border border-orange-200">
                    <Clock className="w-3.5 h-3.5 text-orange-600 shrink-0" />
                    Hourly
                </span>
            );
        }
        if (type === 'Weekly') {
            return (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-semibold bg-blue-50 text-blue-600 border border-blue-200">
                    <Calendar className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                    Weekly
                </span>
            );
        }
        if (type === 'Daily') {
            return (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                    <Sun className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    Daily
                </span>
            );
        }
        return (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-semibold bg-blue-50 text-blue-600 border border-blue-200">
                <Calendar className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                {type}
            </span>
        );
    };

    return (
        <div ref={formContainerRef} className={`space-y-6 ${className}`}>
            {showHeader && (
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between pb-4 border-b border-gray-200 gap-2">
                    <div>
                        <h2 className="text-xl font-bold text-gray-800">{title}</h2>
                        {description && <p className="text-xs text-gray-500">{description}</p>}
                    </div>
                </div>
            )}

            {isDriverEmployee ? (
                <div className="bg-blue-50/60 border border-blue-200/80 rounded-2xl p-8 text-center max-w-xl mx-auto my-6 shadow-xs">
                    <div className="w-14 h-14 bg-blue-100 text-blue-600 rounded-full flex items-center justify-center mx-auto mb-3 shadow-2xs">
                        <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17a2 2 0 11-4 0 2 2 0 014 0zM19 17a2 2 0 11-4 0 2 2 0 014 0z" />
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16V6a1 1 0 00-1-1H4a1 1 0 00-1 1v10a1 1 0 001 1h1m8-1a1 1 0 01-1 1H9m4-1V8a1 1 0 011-1h2.586a1 1 0 01.707.293l3.414 3.414a1 1 0 01.293.707V16a1 1 0 01-1 1h-1m-6-1a1 1 0 001 1h1M5 17a2 2 0 104 0m-4 0a2 2 0 114 0m6 0a2 2 0 104 0m-4 0a2 2 0 114 0" />
                        </svg>
                    </div>
                    <h3 className="text-base font-bold text-gray-800 mb-1">Trip-Based Salary</h3>
                    <p className="text-sm text-gray-600 leading-relaxed">
                        Driver salary is calculated on a per-trip basis. Individual trip logs and rates are tracked under Driver Trips.
                    </p>
                </div>
            ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                    {/* Left Panel - Inputs */}
                    <div className="space-y-6">
                        {/* Cost to Company / Gross Salary Header */}
                        <div>
                            <div className="flex items-center justify-between mb-2">
                                <label className="block text-sm font-semibold text-gray-700">
                                    {salaryFrequency === 'HOURLY' ? 'Hourly Rate' :
                                        salaryFrequency === 'DAILY' ? 'Daily Wage / Rate' :
                                            salaryFrequency === 'WEEKLY' ? 'Weekly Gross Salary' :
                                                (formData.pr_deduction_basis === 'NET_SALARY' ? 'Net Monthly Salary' : 'Cost to Company (CTC) / Gross Salary')} <span className="text-red-500">*</span>
                                </label>
                                {definedType && !isChangingType && (
                                    <div className="flex items-center gap-2">
                                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-purple-50 text-purple-700 border border-purple-200 text-xs font-bold uppercase tracking-wider shadow-2xs">
                                            <span>{salaryFrequency === 'MONTHLY' ? '📅' : salaryFrequency === 'WEEKLY' ? '📅' : salaryFrequency === 'DAILY' ? '☀️' : '⏱️'}</span>
                                            <span>{salaryFrequency.charAt(0) + salaryFrequency.slice(1).toLowerCase()} Salary</span>
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => setIsChangingType(true)}
                                            className="text-xs text-purple-600 hover:text-purple-800 font-semibold underline cursor-pointer"
                                        >
                                            Change Type
                                        </button>
                                    </div>
                                )}
                            </div>

                            {/* Frequency Toggle Buttons: Shown if new employee (no defined type) OR user clicked 'Change Type' */}
                            {(!definedType || isChangingType) && (
                                <div className="space-y-1.5 mb-2">
                                    {isChangingType && (
                                        <div className="flex items-center justify-between text-xs text-gray-500 font-medium">
                                            <span>Select new salary type for this employee:</span>
                                            <button
                                                type="button"
                                                onClick={() => setIsChangingType(false)}
                                                className="text-xs text-gray-400 hover:text-gray-600 cursor-pointer"
                                            >
                                                Cancel
                                            </button>
                                        </div>
                                    )}
                                    <div className="flex flex-wrap gap-2">
                                        {[
                                            { id: 'MONTHLY', label: 'Monthly', icon: '📅' },
                                            { id: 'WEEKLY', label: 'Weekly', icon: '📅' },
                                            { id: 'DAILY', label: 'Daily', icon: '☀️' },
                                            { id: 'HOURLY', label: 'Hourly', icon: '⏱️' },
                                        ].map(item => (
                                            <button
                                                key={item.id}
                                                type="button"
                                                onClick={() => onSelectFrequency(item.id as any)}
                                                className={`px-4 py-2 rounded-xl font-semibold transition-all text-sm flex items-center gap-2 border cursor-pointer ${salaryFrequency === item.id
                                                    ? 'bg-purple-600 border-purple-600 text-white shadow-xs'
                                                    : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                                                    }`}
                                            >
                                                <span>{item.icon}</span>
                                                <span>{item.label}</span>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Salary Amount Input */}
                        <div>
                            <div className="relative">
                                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 font-bold text-base">₹</span>
                                <input
                                    type="number"
                                    name="ctc"
                                    step="any"
                                    value={formData.ctc}
                                    onChange={handleChange}
                                    onWheel={(e) => e.currentTarget.blur()}
                                    onFocus={(e) => {
                                        if (e.target.value === '0') {
                                            e.target.select();
                                        }
                                    }}
                                    disabled={readOnly}
                                    placeholder={
                                        salaryFrequency === 'WEEKLY' ? 'Enter weekly salary amount' :
                                            salaryFrequency === 'DAILY' ? 'Enter per day salary amount' :
                                                salaryFrequency === 'HOURLY' ? 'Enter per hour rate' :
                                                    'Enter monthly CTC / Gross'
                                    }
                                    className="w-full pl-9 pr-4 py-2.5 bg-white border border-gray-300 rounded-xl focus:ring-2 focus:ring-purple-600 focus:border-transparent text-gray-800 font-semibold text-base shadow-2xs"
                                />
                            </div>
                            <p className="text-xs text-gray-500 mt-1.5 flex items-center gap-1">
                                <span className="text-purple-600 font-bold">ⓘ</span>
                                <span>
                                    {salaryFrequency === 'WEEKLY' ? 'Enter weekly salary amount in Indian Rupees' :
                                        salaryFrequency === 'DAILY' ? 'Enter per day salary amount in Indian Rupees' :
                                            salaryFrequency === 'HOURLY' ? `Enter per hour rate in Indian Rupees${fullDayHours > 0 ? ` (${fullDayHours} hrs/day)` : ''}` :
                                                'Enter your monthly Cost to Company (CTC) amount in Indian Rupees'}
                                </span>
                            </p>
                        </div>

                        {/* Approximate Monthly Conversion Card (For Weekly) */}
                        {salaryFrequency === 'WEEKLY' && (
                            <div className="bg-emerald-50/50 border border-emerald-200 rounded-xl p-4 space-y-3">
                                <div className="flex justify-between items-center">
                                    <span className="text-sm font-bold text-gray-800 flex items-center gap-2">
                                        <span className="text-emerald-600 text-base">📊</span> Weekly Salary Conversion (Daily × 7 Basis)
                                    </span>
                                    <span className="text-xs font-semibold text-emerald-800 bg-emerald-100/90 px-3 py-0.5 rounded-full border border-emerald-200 flex items-center gap-1 shadow-2xs">
                                        ✓ Auto Calculated
                                    </span>
                                </div>

                                <div className="grid grid-cols-2 divide-x divide-emerald-200/70 text-center py-2.5 bg-white/80 rounded-xl border border-emerald-100 shadow-2xs">
                                    <div className="px-2">
                                        <span className="text-xs text-gray-600 block font-medium mb-1">Per Week Salary</span>
                                        <span className="text-2xl font-extrabold text-emerald-700 tabular-nums">
                                            {formatCurrencyWithDecimals(parseFloat(formData.ctc) || 0)}
                                        </span>
                                    </div>
                                    <div className="px-2">
                                        <span className="text-xs text-gray-600 block font-medium mb-1">Approximate Monthly Salary</span>
                                        <span className="text-2xl font-extrabold text-emerald-900 tabular-nums">
                                            {formatCurrency(Math.round(((parseFloat(formData.ctc) || 0) / 7) * 30))}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Approximate Monthly Conversion Card (For Daily) */}
                        {salaryFrequency === 'DAILY' && (
                            <div className="bg-amber-50/50 border border-amber-200 rounded-xl p-4 space-y-3">
                                <div className="flex justify-between items-center">
                                    <span className="text-sm font-bold text-gray-800 flex items-center gap-2">
                                        <span className="text-amber-600 text-base">☀️</span> Daily Salary Conversion (30 Days Basis)
                                    </span>
                                    <span className="text-xs font-semibold text-amber-800 bg-amber-100/90 px-3 py-0.5 rounded-full border border-amber-200 flex items-center gap-1 shadow-2xs">
                                        ✓ Auto Calculated
                                    </span>
                                </div>

                                <div className="grid grid-cols-2 divide-x divide-amber-200/70 text-center py-2.5 bg-white/80 rounded-xl border border-amber-100 shadow-2xs">
                                    <div className="px-2">
                                        <span className="text-xs text-gray-600 block font-medium mb-1">Per Day Salary</span>
                                        <span className="text-2xl font-extrabold text-amber-700 tabular-nums">
                                            {formatCurrencyWithDecimals(parseFloat(formData.ctc) || 0)}
                                        </span>
                                    </div>
                                    <div className="px-2">
                                        <span className="text-xs text-gray-600 block font-medium mb-1">Approximate Monthly Salary</span>
                                        <span className="text-2xl font-extrabold text-amber-900 tabular-nums">
                                            {formatCurrency((parseFloat(formData.ctc) || 0) * 30)}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Approximate Conversion Card (For Hourly) */}
                        {salaryFrequency === 'HOURLY' && (
                            <div className="bg-blue-50/50 border border-blue-200 rounded-xl p-4 space-y-3">
                                <div className="flex justify-between items-center">
                                    <span className="text-sm font-bold text-gray-800 flex items-center gap-2">
                                        <span className="text-blue-600 text-base">⏱️</span> Hourly Rate Conversion
                                    </span>
                                    <span className="text-xs font-semibold text-blue-800 bg-blue-100/90 px-3 py-0.5 rounded-full border border-blue-200 flex items-center gap-1 shadow-2xs">
                                        ✓ Auto Calculated
                                    </span>
                                </div>

                                <div className="grid grid-cols-2 divide-x divide-blue-200/70 text-center py-2.5 bg-white/80 rounded-xl border border-blue-100 shadow-2xs">
                                    <div className="px-2">
                                        <span className="text-xs text-gray-600 block font-medium mb-1">Per Hour Rate</span>
                                        <span className="text-2xl font-extrabold text-blue-700 tabular-nums">
                                            {formatCurrencyWithDecimals(parseFloat(formData.ctc) || 0)}
                                        </span>
                                    </div>
                                    <div className="px-2">
                                        <span className="text-xs text-gray-600 block font-medium mb-1">
                                            Daily Equivalent{fullDayHours > 0 ? ` (${fullDayHours} hrs/day)` : ''}
                                        </span>
                                        <span className="text-2xl font-extrabold text-blue-900 tabular-nums">
                                            {fullDayHours > 0
                                                ? formatCurrencyWithDecimals((parseFloat(formData.ctc) || 0) * fullDayHours)
                                                : '-'}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Enable Salary Components Division Toggle */}
                        <div className="p-3.5 bg-white border border-gray-200 rounded-xl">
                            <div className="flex items-center justify-between">
                                <label className="flex items-center gap-2.5 cursor-pointer font-bold text-sm text-gray-800">
                                    <input
                                        type="checkbox"
                                        checked={hasComponentsDivision}
                                        onChange={(e) => {
                                            const checked = e.target.checked;
                                            setHasComponentsDivision(checked);
                                            setFormData(prev => ({ ...prev, pr_has_components_division: checked ? 1 : 0 }));
                                        }}
                                        disabled={readOnly}
                                        className="w-4 h-4 text-purple-600 border-gray-300 rounded focus:ring-purple-500"
                                    />
                                    <span>Enable Salary Components Division</span>
                                </label>
                                <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${hasComponentsDivision ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-gray-100 text-gray-600 border border-gray-200'}`}>
                                    {hasComponentsDivision ? 'Components Active' : 'Flat Wage'}
                                </span>
                            </div>
                        </div>

                        {/* Advanced Settings */}
                        <div className="border rounded-lg p-4 bg-white shadow-2xs">
                            <button
                                type="button"
                                onClick={() => setShowAdvanced(!showAdvanced)}
                                className="w-full flex justify-between items-center font-semibold text-gray-700 mb-4 cursor-pointer"
                            >
                                <span>Advanced Settings</span>
                                <span>{showAdvanced ? 'Hide' : 'Show'} ^</span>
                            </button>

                            {showAdvanced && (
                                <div className="space-y-4">
                                    {hasComponentsDivision && (
                                        <>
                                            {/* Component Percentages */}
                                            <div>
                                                <div className="flex justify-between items-center mb-4">
                                                    <label className="text-sm font-bold text-gray-800">
                                                        Customize Components
                                                    </label>
                                                </div>

                                                <div className="grid grid-cols-12 gap-4 mb-4 pb-2 border-b border-gray-100 text-xs font-semibold text-gray-500 uppercase tracking-wider">
                                                    <div className="col-span-5">Component</div>
                                                    <div className="col-span-3 text-center">Percentage</div>
                                                    <div className="col-span-4 text-right">Amount</div>
                                                </div>

                                                <div className="flex items-center gap-3 mb-6">
                                                    <span className="text-xs font-semibold text-gray-500 uppercase">Input Mode:</span>
                                                    <div className="flex bg-gray-100 p-0.5 rounded-lg border border-gray-200">
                                                        <button
                                                            type="button"
                                                            onClick={() => setInputMode('PERCENTAGE')}
                                                            className={`px-3 py-1.5 text-xs font-bold rounded-md transition-all cursor-pointer ${inputMode === 'PERCENTAGE' ? 'bg-indigo-600 text-white shadow-sm' : 'text-gray-600 hover:bg-gray-200'}`}
                                                        >
                                                            Percentage
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => setInputMode('AMOUNT')}
                                                            className={`px-3 py-1.5 text-xs font-bold rounded-md transition-all cursor-pointer ${inputMode === 'AMOUNT' ? 'bg-indigo-600 text-white shadow-sm' : 'text-gray-600 hover:bg-gray-200'}`}
                                                        >
                                                            Amount
                                                        </button>
                                                    </div>
                                                </div>

                                                <div className="space-y-3">
                                                    {/* Basic Salary */}
                                                    <div className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors">
                                                        <div className="col-span-5 flex flex-col">
                                                            <span className="text-sm text-gray-800 font-semibold">Basic Salary</span>
                                                            <span className="text-[11px] text-gray-500 font-medium">(40% - 50% of CTC)</span>
                                                        </div>
                                                        <div className="col-span-3">
                                                            <div className="relative">
                                                                <input
                                                                    type="number"
                                                                    min="0"
                                                                    max="100"
                                                                    step="any"
                                                                    name="pr_basic_percent"
                                                                    value={formData.pr_basic_percent}
                                                                    onChange={handleChange}
                                                                    disabled={inputMode === 'AMOUNT' || readOnly}
                                                                    className={`w-full pr-7 px-2 py-1.5 border border-gray-200 rounded text-center text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'AMOUNT' ? 'bg-gray-50 text-gray-400' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                />
                                                                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">%</span>
                                                            </div>
                                                        </div>
                                                        <div className="col-span-4 relative">
                                                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">₹</span>
                                                            <input
                                                                type="number"
                                                                name="pr_basic_percent"
                                                                value={Math.round(salaryBreakdown.components.basic)}
                                                                onChange={handleAmountChange}
                                                                disabled={inputMode === 'PERCENTAGE' || readOnly}
                                                                className={`w-full pl-7 pr-2 py-1.5 border border-gray-200 rounded text-right text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'PERCENTAGE' ? 'bg-transparent border-transparent text-gray-800' : 'bg-white text-gray-800 shadow-sm'}`}
                                                            />
                                                        </div>
                                                    </div>
                                                    {/* HRA */}
                                                    <div className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors">
                                                        <div className="col-span-5 flex flex-col">
                                                            <span className="text-sm text-gray-800 font-semibold">HRA</span>
                                                            <span className="text-[11px] text-gray-500 font-medium">(40% - 50% of Basic Salary)</span>
                                                        </div>
                                                        <div className="col-span-3">
                                                            <div className="relative">
                                                                <input
                                                                    type="number"
                                                                    min="0"
                                                                    max="100"
                                                                    step="any"
                                                                    name="pr_hra_percent"
                                                                    value={formData.pr_hra_percent}
                                                                    onChange={handleChange}
                                                                    disabled={inputMode === 'AMOUNT' || readOnly}
                                                                    className={`w-full pr-7 px-2 py-1.5 border border-gray-200 rounded text-center text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'AMOUNT' ? 'bg-gray-50 text-gray-400' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                />
                                                                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">%</span>
                                                            </div>
                                                        </div>
                                                        <div className="col-span-4 relative">
                                                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">₹</span>
                                                            <input
                                                                type="number"
                                                                name="pr_hra_percent"
                                                                value={Math.round(salaryBreakdown.components.hra)}
                                                                onChange={handleAmountChange}
                                                                disabled={inputMode === 'PERCENTAGE' || readOnly}
                                                                className={`w-full pl-7 pr-2 py-1.5 border border-gray-200 rounded text-right text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'PERCENTAGE' ? 'bg-transparent border-transparent text-gray-800' : 'bg-white text-gray-800 shadow-sm'}`}
                                                            />
                                                        </div>
                                                    </div>
                                                    {/* Conveyance - LTA */}
                                                    <div className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors">
                                                        <div className="col-span-5 flex flex-col">
                                                            <span className="text-sm text-gray-800 font-semibold">Conveyance - LTA</span>
                                                            <span className="text-[11px] text-gray-500 font-medium">(5% of Basic, Max ₹1,600/month & ₹19,200/year)</span>
                                                        </div>
                                                        <div className="col-span-3">
                                                            <div className="relative">
                                                                <input
                                                                    type="number"
                                                                    min="0"
                                                                    max="100"
                                                                    step="any"
                                                                    name="pr_conveyance_percent"
                                                                    value={formData.pr_conveyance_percent ?? 5}
                                                                    onChange={handleChange}
                                                                    disabled={inputMode === 'AMOUNT' || readOnly}
                                                                    className={`w-full pr-7 px-2 py-1.5 border border-gray-200 rounded text-center text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'AMOUNT' ? 'bg-gray-50 text-gray-400' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                />
                                                                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">%</span>
                                                            </div>
                                                        </div>
                                                        <div className="col-span-4 relative">
                                                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">₹</span>
                                                            <input
                                                                type="number"
                                                                name="pr_conveyance_percent"
                                                                max="1600"
                                                                value={Math.round(salaryBreakdown.components.conveyance)}
                                                                onChange={handleAmountChange}
                                                                disabled={inputMode === 'PERCENTAGE' || readOnly}
                                                                className={`w-full pl-7 pr-2 py-1.5 border border-gray-200 rounded text-right text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'PERCENTAGE' ? 'bg-transparent border-transparent text-gray-800' : 'bg-white text-gray-800 shadow-sm'} ${Math.round(salaryBreakdown.components.conveyance) >= 1600 ? 'border-amber-400 text-amber-700 font-bold' : ''}`}
                                                            />
                                                        </div>
                                                    </div>

                                                    {/* Medical / Other Allowance */}
                                                    <div className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors">
                                                        <div className="col-span-5 flex flex-col">
                                                            <span className="text-sm text-gray-800 font-semibold">Medical / Other Allowance</span>
                                                            <span className="text-[11px] text-gray-500 font-medium">(5% of Basic Salary)</span>
                                                        </div>
                                                        <div className="col-span-3">
                                                            <div className="relative">
                                                                <input
                                                                    type="number"
                                                                    min="0"
                                                                    max="100"
                                                                    step="any"
                                                                    name="pr_medical_percent"
                                                                    value={formData.pr_medical_percent ?? 5}
                                                                    onChange={handleChange}
                                                                    disabled={inputMode === 'AMOUNT' || readOnly}
                                                                    className={`w-full pr-7 px-2 py-1.5 border border-gray-200 rounded text-center text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'AMOUNT' ? 'bg-gray-50 text-gray-400' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                />
                                                                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">%</span>
                                                            </div>
                                                        </div>
                                                        <div className="col-span-4 relative">
                                                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">₹</span>
                                                            <input
                                                                type="number"
                                                                name="pr_medical_percent"
                                                                value={Math.round(salaryBreakdown.components.medical ?? salaryBreakdown.components.lta)}
                                                                onChange={handleAmountChange}
                                                                disabled={inputMode === 'PERCENTAGE' || readOnly}
                                                                className={`w-full pl-7 pr-2 py-1.5 border border-gray-200 rounded text-right text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'PERCENTAGE' ? 'bg-transparent border-transparent text-gray-800' : 'bg-white text-gray-800 shadow-sm'}`}
                                                            />
                                                        </div>
                                                    </div>

                                                    {/* Special Allowance (Auto-calculated) */}
                                                    <div className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors">
                                                        <div className="col-span-5 flex flex-col">
                                                            <span className="text-sm text-indigo-900 font-bold flex items-center gap-1.5">
                                                                Special Allowance
                                                                <span className="text-[10px] px-1.5 py-0.5 bg-indigo-100 text-indigo-700 rounded-full font-bold">Auto</span>
                                                            </span>
                                                            <span className="text-[11px] text-indigo-600 font-medium">CTC - (Basic + HRA + Conveyance + Medical)</span>
                                                        </div>
                                                        <div className="col-span-3">
                                                            <div className="relative">
                                                                <input
                                                                    type="text"
                                                                    readOnly
                                                                    disabled
                                                                    value={salaryBreakdown.grossSalaryMonthly > 0 ? (Math.round((salaryBreakdown.components.specialAllowance / salaryBreakdown.grossSalaryMonthly) * 100 * 100) % 100 === 0 ? Math.round((salaryBreakdown.components.specialAllowance / salaryBreakdown.grossSalaryMonthly) * 100) : parseFloat(((salaryBreakdown.components.specialAllowance / salaryBreakdown.grossSalaryMonthly) * 100).toFixed(2))) : 0}
                                                                    className="w-full pr-7 px-2 py-1.5 border border-dashed border-indigo-200 rounded text-center text-sm font-bold bg-indigo-50/50 text-indigo-700 cursor-not-allowed shadow-2xs"
                                                                    title="Automatically calculated: Gross CTC minus (Basic + HRA + Conveyance + Medical)"
                                                                />
                                                                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">%</span>
                                                            </div>
                                                        </div>
                                                        <div className="col-span-4 relative">
                                                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-indigo-500 text-sm font-bold">₹</span>
                                                            <input
                                                                type="number"
                                                                readOnly
                                                                disabled
                                                                value={Math.round(salaryBreakdown.components.specialAllowance)}
                                                                className="w-full pl-7 pr-2 py-1.5 border border-dashed border-indigo-200 rounded text-right text-sm font-bold bg-indigo-50/50 text-indigo-700 cursor-not-allowed shadow-2xs"
                                                                title="Automatically calculated: Gross CTC minus (Basic + HRA + Conveyance + Medical)"
                                                            />
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Deduction Calculation Basis (EPF & ESI) */}
                                            <div className="pt-2 border-t border-gray-100">
                                                <label className="block text-sm font-medium text-gray-700 mb-2">Deduction Calculation Basis (EPF & ESI)</label>
                                                <div className="flex gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => setFormData(prev => ({
                                                            ...prev,
                                                            pr_deduction_basis: 'TOTAL_SALARY',
                                                            pr_pf_include_attendance: 0,
                                                            pr_esi_include_attendance: 0
                                                        }))}
                                                        disabled={readOnly}
                                                        className={`px-4 py-2 rounded-lg font-medium transition-colors cursor-pointer ${formData.pr_deduction_basis === 'TOTAL_SALARY' ? 'bg-purple-600 text-white shadow-sm' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                                                    >
                                                        Total Salary (Gross Based)
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setFormData(prev => ({
                                                            ...prev,
                                                            pr_deduction_basis: 'NET_SALARY',
                                                            pr_pf_include_attendance: 1,
                                                            pr_esi_include_attendance: 1
                                                        }))}
                                                        disabled={readOnly}
                                                        className={`px-4 py-2 rounded-lg font-medium transition-colors cursor-pointer ${formData.pr_deduction_basis === 'NET_SALARY' ? 'bg-purple-600 text-white shadow-sm' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                                                    >
                                                        Net Salary (Leave / Attendance Based)
                                                    </button>
                                                </div>
                                                <p className="text-xs text-gray-500 mt-2 mb-4">
                                                    {formData.pr_deduction_basis === 'TOTAL_SALARY'
                                                        ? 'Total Salary Based: EPF & ESI are deducted as fixed amounts from the full monthly salary, even if leave is taken.'
                                                        : 'Net Salary Based: EPF & ESI are calculated and deducted from the actual earned salary after deducting leave (e.g. from ₹22,000 for days worked).'}
                                                </p>
                                            </div>

                                            {/* EPF / ESI Settings */}
                                            <div className="space-y-3">
                                                <label className="flex items-center space-x-2">
                                                    <input
                                                        type="checkbox"
                                                        checked={epfApplicable}
                                                        onChange={(e) => {
                                                            const checked = e.target.checked;
                                                            setEpfApplicable(checked);
                                                            if (!checked) {
                                                                setFormData(prev => ({ ...prev, pr_pf_amount: 0, pr_pf_percent: 0 }));
                                                            } else {
                                                                setFormData(prev => ({
                                                                    ...prev,
                                                                    pr_pf_percent: 12,
                                                                    pr_pf_amount: 1800,
                                                                    pr_pf_include_attendance: prev.pr_deduction_basis === 'TOTAL_SALARY' ? 0 : 1
                                                                }));
                                                            }
                                                        }}
                                                        disabled={readOnly}
                                                        className="w-4 h-4 text-purple-600 border-gray-300 rounded focus:ring-purple-500"
                                                    />
                                                    <span className="text-sm font-medium text-gray-700">EPF Applicable</span>
                                                </label>

                                                {epfApplicable && (
                                                    <div className="ml-6 space-y-2">
                                                        {formData.pr_deduction_basis !== 'TOTAL_SALARY' && (
                                                            <label className="flex items-center space-x-2">
                                                                <input
                                                                    type="checkbox"
                                                                    checked={formData.pr_pf_include_attendance !== 0}
                                                                    onChange={(e) => {
                                                                        const checked = e.target.checked;
                                                                        setFormData(prev => ({
                                                                            ...prev,
                                                                            pr_pf_include_attendance: checked ? 1 : 0
                                                                        }));
                                                                    }}
                                                                    disabled={readOnly}
                                                                    className="w-4 h-4 text-purple-600 border-gray-300 rounded focus:ring-purple-500"
                                                                />
                                                                <span className="text-sm font-medium text-gray-700">Include Attendance</span>
                                                            </label>
                                                        )}

                                                        <div className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors mt-2">
                                                            <div className="col-span-5 text-sm text-gray-700 font-medium">EPF Contribution</div>
                                                            <div className="col-span-3 relative">
                                                                <input
                                                                    type="number"
                                                                    min="0"
                                                                    max="100"
                                                                    step="0.01"
                                                                    name="pr_pf_percent"
                                                                    value={formData.pr_pf_percent !== undefined && formData.pr_pf_percent !== null ? formData.pr_pf_percent : 12}
                                                                    onChange={handleChange}
                                                                    onBlur={handlePfPercentBlur}
                                                                    disabled={inputMode === 'AMOUNT' || readOnly}
                                                                    className={`w-full px-2 py-1.5 border border-gray-200 rounded text-center text-sm font-semibold transition-all focus:ring-2 focus:ring-purple-500 ${inputMode === 'AMOUNT' ? 'bg-gray-50 text-gray-400' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                />
                                                                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">%</span>
                                                            </div>
                                                            <div className="col-span-4 relative">
                                                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">₹</span>
                                                                <input
                                                                    type="number"
                                                                    name="pr_pf_amount"
                                                                    value={inputMode === 'PERCENTAGE' ? Math.min(1800, Math.round(salaryBreakdown.deductions.epfEmployee)) : formData.pr_pf_amount}
                                                                    onChange={handleChange}
                                                                    onBlur={handlePfAmountBlur}
                                                                    disabled={inputMode === 'PERCENTAGE' || readOnly}
                                                                    max="1800"
                                                                    className={`w-full pl-7 pr-2 py-1.5 border border-gray-200 rounded text-right text-sm font-semibold transition-all focus:ring-2 focus:ring-purple-500 ${inputMode === 'PERCENTAGE' ? 'bg-transparent border-transparent text-gray-800' : 'bg-white text-gray-800 shadow-sm'} ${(inputMode === 'PERCENTAGE' ? Math.round(salaryBreakdown.deductions.epfEmployee) : Number(formData.pr_pf_amount)) >= 1800 ? 'border-amber-400 text-amber-700' : ''}`}
                                                                />
                                                            </div>
                                                        </div>

                                                        {(inputMode === 'PERCENTAGE' ? Math.round(salaryBreakdown.deductions.epfEmployee) : Number(formData.pr_pf_amount)) >= 1800 && (
                                                            <div className="text-xs text-amber-800 font-medium bg-amber-50 p-2 rounded-lg border border-amber-200 flex items-center gap-1.5 max-w-sm shadow-xs">
                                                                <svg className="w-4 h-4 text-amber-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                                                                </svg>
                                                                <span>Note: Statutory EPF contribution cannot exceed ₹1,800/month.</span>
                                                            </div>
                                                        )}

                                                        {formData.pr_deduction_basis === 'TOTAL_SALARY' ? (
                                                            <div className="text-xs text-purple-600 font-medium bg-purple-50 p-2 rounded-lg border border-purple-100 max-w-sm">
                                                                EPF will be deducted as a full flat monthly amount from Gross Salary, ignoring attendance.
                                                            </div>
                                                        ) : formData.pr_pf_include_attendance !== 0 ? (
                                                            <div className="text-xs text-purple-600 font-medium bg-purple-50 p-2 rounded-lg border border-purple-100 max-w-sm">
                                                                EPF will be pro-rated based on attendance (present days).
                                                            </div>
                                                        ) : (
                                                            <div className="text-xs text-purple-600 font-medium bg-purple-50 p-2 rounded-lg border border-purple-100 max-w-sm">
                                                                EPF will be deducted as a full flat monthly amount, ignoring attendance.
                                                            </div>
                                                        )}
                                                    </div>
                                                )}

                                                {(() => {
                                                    const companyEsiLimit = parseFloat(String(currentCompany?.pr_esi_limit ?? '')) || 0;
                                                    const isEsiEligible = companyEsiLimit > 0 && salaryBreakdown.grossSalaryMonthly <= companyEsiLimit;
                                                    if (!isEsiEligible) {
                                                        return (
                                                            <div className="text-xs text-amber-700 bg-amber-50 p-2 rounded-lg border border-amber-200 max-w-md flex items-start gap-1.5">
                                                                <span className="font-semibold">Note:</span>
                                                                <span>
                                                                    {companyEsiLimit <= 0
                                                                        ? 'ESI is not applicable because ESI Limit Amount is not configured in Company Settings.'
                                                                        : `ESI is not applicable because Monthly Gross Salary (₹${Math.round(salaryBreakdown.grossSalaryMonthly).toLocaleString('en-IN')}) exceeds the company ESI limit (₹${companyEsiLimit.toLocaleString('en-IN')}).`}
                                                                </span>
                                                            </div>
                                                        );
                                                    }
                                                    return (
                                                    <>
                                                        <label className="flex items-center space-x-2">
                                                            <input
                                                                type="checkbox"
                                                                checked={esiApplicable}
                                                                onChange={(e) => {
                                                                    const checked = e.target.checked;
                                                                    setEsiApplicable(checked);
                                                                    if (checked) {
                                                                        setFormData(prev => ({
                                                                            ...prev,
                                                                            pr_esi_include_attendance: prev.pr_deduction_basis === 'TOTAL_SALARY' ? 0 : 1
                                                                        }));
                                                                    }
                                                                }}
                                                                disabled={readOnly}
                                                                className="w-4 h-4 text-purple-600 border-gray-300 rounded focus:ring-purple-500"
                                                            />
                                                            <span className="text-sm font-medium text-gray-700">ESI Applicable</span>
                                                        </label>

                                                        {esiApplicable && (
                                                    <div className="ml-6 space-y-2">
                                                        {formData.pr_deduction_basis !== 'TOTAL_SALARY' && (
                                                            <label className="flex items-center space-x-2">
                                                                <input
                                                                    type="checkbox"
                                                                    checked={formData.pr_esi_include_attendance !== 0}
                                                                    onChange={(e) => {
                                                                        const checked = e.target.checked;
                                                                        setFormData(prev => ({
                                                                            ...prev,
                                                                            pr_esi_include_attendance: checked ? 1 : 0
                                                                        }));
                                                                    }}
                                                                    disabled={readOnly}
                                                                    className="w-4 h-4 text-purple-600 border-gray-300 rounded focus:ring-purple-500"
                                                                />
                                                                <span className="text-sm font-medium text-gray-700">Include Attendance</span>
                                                            </label>
                                                        )}

                                                        <div className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors mt-2">
                                                            <div className="col-span-5 text-sm text-gray-700 font-medium">ESI Contribution</div>
                                                            <div className="col-span-3 relative">
                                                                <input
                                                                    type="number"
                                                                    min="0"
                                                                    max="100"
                                                                    step="0.01"
                                                                    name="pr_esi_percent"
                                                                    value={formData.pr_esi_percent}
                                                                    onChange={handleChange}
                                                                    disabled={inputMode === 'AMOUNT' || readOnly}
                                                                    className={`w-full px-2 py-1.5 border border-gray-200 rounded text-center text-sm font-semibold transition-all focus:ring-2 focus:ring-purple-500 ${inputMode === 'AMOUNT' ? 'bg-gray-50 text-gray-400' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                />
                                                                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">%</span>
                                                            </div>
                                                            <div className="col-span-4 relative">
                                                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">₹</span>
                                                                <input
                                                                    type="number"
                                                                    value={Math.round(salaryBreakdown.deductions.esiEmployee)}
                                                                    disabled={true}
                                                                    className="w-full pl-7 pr-2 py-1.5 border border-gray-200 rounded text-right text-sm font-semibold transition-all bg-transparent border-transparent text-gray-800"
                                                                />
                                                            </div>
                                                        </div>

                                                        {formData.pr_deduction_basis === 'TOTAL_SALARY' ? (
                                                            <div className="text-xs text-purple-600 font-medium bg-purple-50 p-2 rounded-lg border border-purple-100 max-w-sm">
                                                                ESI will be calculated on the full monthly Gross Salary, ignoring attendance.
                                                            </div>
                                                        ) : formData.pr_esi_include_attendance !== 0 ? (
                                                            <div className="text-xs text-purple-600 font-medium bg-purple-50 p-2 rounded-lg border border-purple-100 max-w-sm">
                                                                ESI will be calculated on pro-rated Gross Salary based on attendance.
                                                            </div>
                                                        ) : (
                                                            <div className="text-xs text-purple-600 font-medium bg-purple-50 p-2 rounded-lg border border-purple-100 max-w-sm">
                                                                ESI will be calculated on the full monthly Gross Salary, ignoring attendance.
                                                            </div>
                                                        )}
                                                    </div>
                                                )}
                                                    </>
                                                    );
                                                })()}
                                            </div>

                                            {/* Professional Tax */}
                                            <div>
                                                <label className="block text-sm font-medium text-gray-700 mb-2">
                                                    Professional Tax (Monthly)
                                                </label>
                                                <input
                                                    type="number"
                                                    name="pr_professional_tax"
                                                    value={formData.pr_professional_tax}
                                                    onChange={handleChange}
                                                    onFocus={handleFocusZero}
                                                    onBlur={handleBlurZero}
                                                    disabled={readOnly}
                                                    step="0.01"
                                                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 text-gray-700"
                                                />
                                            </div>

                                            {/* TDS */}
                                            <div>
                                                <label className="block text-sm font-medium text-gray-700 mb-2">
                                                    TDS (Monthly)
                                                </label>
                                                <input
                                                    type="number"
                                                    name="pr_tds"
                                                    value={formData.pr_tds}
                                                    onChange={handleChange}
                                                    onFocus={handleFocusZero}
                                                    onBlur={handleBlurZero}
                                                    disabled={readOnly}
                                                    step="0.01"
                                                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 text-gray-700"
                                                />
                                            </div>
                                        </>
                                    )}

                                    {/* Effective Dates */}
                                    <div className="grid grid-cols-2 gap-4 max-w-xl">
                                        <div>
                                            <label className="block text-sm font-medium text-gray-700 mb-2">
                                                Effective From
                                            </label>
                                            <input
                                                type="date"
                                                name="pr_effective_from"
                                                min="1900-01-01"
                                                max="9999-12-31"
                                                value={formData.pr_effective_from}
                                                onChange={handleChange}
                                                disabled={readOnly}
                                                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 text-gray-700"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-sm font-medium text-gray-700 mb-2">
                                                Effective To
                                            </label>
                                            <input
                                                type="date"
                                                name="pr_effective_to"
                                                min="1900-01-01"
                                                max="9999-12-31"
                                                value={formData.pr_effective_to}
                                                onChange={handleChange}
                                                disabled={readOnly}
                                                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 text-gray-700"
                                            />
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Optional Standalone Save Button */}
                        {showSaveButton && (hasPermission('SALARY_STRUCTURE', 'create') || hasPermission('SALARY_STRUCTURE', 'edit') || hasPermission('EMPLOYEE', 'edit')) && (
                            <button
                                type="button"
                                onClick={handleSave}
                                disabled={loading || readOnly}
                                className="w-full px-6 py-3 bg-linear-to-r from-purple-600 to-blue-600 text-white rounded-lg font-semibold hover:from-purple-700 hover:to-blue-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                            >
                                {loading ? 'Saving...' : saveButtonText}
                            </button>
                        )}
                    </div>

                    {/* Right Panel - Calculation Results */}
                    <div className="bg-gray-50 rounded-lg p-6">
                        <h2 className="text-xl font-bold text-gray-800 mb-4">
                            Salary Breakdown
                        </h2>

                        {/* Net Salary Overview */}
                        <div className="bg-green-50 border border-green-200 rounded-lg p-4 mb-6">
                            <div className="flex justify-between items-center mb-2">
                                <span className="text-sm text-gray-600">Net Annual Equivalent</span>
                                <span className="text-lg font-bold text-green-600">
                                    {formatCurrency(salaryBreakdown.netAnnual)}
                                </span>
                            </div>
                            <div className="flex justify-between items-center">
                                <span className="text-sm text-gray-600">
                                    Net {salaryFrequency === 'MONTHLY' ? 'Monthly' : salaryFrequency.charAt(0) + salaryFrequency.slice(1).toLowerCase()} Salary
                                </span>
                                <span className="text-lg font-bold text-green-600">
                                    {formatFreqCurrency(salaryBreakdown.netMonthly)}
                                </span>
                            </div>
                        </div>

                        {/* Earnings */}
                        <div className="mb-6">
                            <div className="flex justify-between items-center mb-3">
                                <h3 className="font-semibold text-gray-700">Earnings</h3>
                                {salaryFrequency !== 'MONTHLY' && (
                                    <span className="text-xs text-purple-700 font-semibold bg-purple-50 px-2 py-0.5 rounded border border-purple-100">Rate in {salaryFrequency.toLowerCase()}</span>
                                )}
                            </div>
                            <div className="space-y-2">
                                {hasComponentsDivision ? (
                                    <>
                                        <div className="flex justify-between">
                                            <span className="text-sm text-gray-600">Basic Salary</span>
                                            <span className="text-sm font-medium text-black">{formatFreqCurrency(salaryBreakdown.grossSalaryMonthly * formData.pr_basic_percent / 100)}</span>
                                        </div>
                                        <div className="flex justify-between">
                                            <span className="text-sm text-gray-600">HRA</span>
                                            <span className="text-sm font-medium text-black">{formatFreqCurrency((salaryBreakdown.grossSalaryMonthly * formData.pr_basic_percent / 100) * formData.pr_hra_percent / 100)}</span>
                                        </div>
                                        <div className="flex justify-between">
                                            <span className="text-sm text-gray-600">Conveyance / Travel Allowance</span>
                                            <span className="text-sm font-medium text-black">{formatFreqCurrency(Math.min(1600, (salaryBreakdown.grossSalaryMonthly * formData.pr_basic_percent / 100) * (formData.pr_conveyance_percent ?? 5) / 100))}</span>
                                        </div>
                                        <div className="flex justify-between">
                                            <span className="text-sm text-gray-600">Medical / Other Allowance</span>
                                            <span className="text-sm font-medium text-black">{formatFreqCurrency((salaryBreakdown.grossSalaryMonthly * formData.pr_basic_percent / 100) * (formData.pr_medical_percent ?? 5) / 100)}</span>
                                        </div>
                                        <div className="flex justify-between">
                                            <span className="text-sm text-gray-600">Special Allowance</span>
                                            <span className="text-sm font-medium text-black">{formatFreqCurrency(salaryBreakdown.components.specialAllowance)}</span>
                                        </div>
                                    </>
                                ) : (
                                    <div className="flex justify-between text-sm py-1">
                                        <span className="text-gray-600">Consolidated Wage</span>
                                        <span className="font-semibold text-black">{formatFreqCurrency(salaryBreakdown.grossSalaryMonthly)}</span>
                                    </div>
                                )}
                                <div className="flex justify-between pt-2 border-t border-gray-300">
                                    <span className="font-semibold text-gray-700">Gross Salary</span>
                                    <span className="font-semibold text-black">{formatFreqCurrency(salaryBreakdown.grossSalaryMonthly)}</span>
                                </div>
                            </div>
                        </div>

                        {/* Deductions */}
                        <div className="mb-6">
                            <h3 className="font-semibold text-gray-700 mb-3">Deductions</h3>
                            <div className="space-y-2">
                                {!hasComponentsDivision ? (
                                    <div className="flex justify-between text-sm py-1">
                                        <span className="text-gray-500">Statutory Deductions</span>
                                        <span className="font-semibold text-gray-700">₹0</span>
                                    </div>
                                ) : (
                                    <>
                                        {epfApplicable && (
                                            <>
                                                <div className="flex justify-between text-sm">
                                                    <span className="text-gray-600">EPF (Employee)</span>
                                                    <span className="text-red-600">-{formatFreqCurrency(salaryBreakdown.deductions.epfEmployee)}</span>
                                                </div>
                                                <div className="flex justify-between text-sm">
                                                    <span className="text-gray-600">EPF (Employer)</span>
                                                    <span className="text-green-600">+{formatFreqCurrency(salaryBreakdown.deductions.epfEmployer)}</span>
                                                </div>
                                            </>
                                        )}
                                        {esiApplicable && (parseFloat(String(currentCompany?.pr_esi_limit ?? '')) || 0) > 0 && salaryBreakdown.grossSalaryMonthly <= (parseFloat(String(currentCompany?.pr_esi_limit ?? '')) || 0) && (
                                            <>
                                                <div className="flex justify-between text-sm">
                                                    <span className="text-gray-600">ESI (Employee)</span>
                                                    <span className="text-red-600">-{formatFreqCurrency(salaryBreakdown.deductions.esiEmployee)}</span>
                                                </div>
                                                <div className="flex justify-between text-sm">
                                                    <span className="text-gray-600">ESI (Employer)</span>
                                                    <span className="text-green-600">+{formatFreqCurrency(salaryBreakdown.deductions.esiEmployer)}</span>
                                                </div>
                                            </>
                                        )}
                                        {formData.pr_professional_tax > 0 && (
                                            <div className="flex justify-between text-sm">
                                                <span className="text-gray-600">Professional Tax</span>
                                                <span className="text-red-600">-{formatFreqCurrency(salaryBreakdown.deductions.professionalTax)}</span>
                                            </div>
                                        )}
                                        {salaryBreakdown.deductions.incomeTax > 0 && (
                                            <div className="flex justify-between text-sm">
                                                <span className="text-gray-600">Income Tax</span>
                                                <span className="text-red-600">-{formatFreqCurrency(salaryBreakdown.deductions.incomeTax)}</span>
                                            </div>
                                        )}
                                    </>
                                )}
                                <div className="flex justify-between pt-2 border-t border-gray-300">
                                    <span className="font-semibold text-gray-700">Total Deductions</span>
                                    <span className={`font-semibold ${hasComponentsDivision ? 'text-red-600' : 'text-gray-500'}`}>
                                        -{formatFreqCurrency(salaryBreakdown.totalDeductions)}
                                    </span>
                                </div>
                            </div>
                        </div>

                        {/* Cost to Company Breakup */}
                        <div>
                            <h3 className="font-semibold text-gray-700 mb-3">Cost to Company Breakup</h3>
                            <div className="space-y-2">
                                <div className="flex justify-between text-sm">
                                    <span className="text-gray-600">Gross Salary</span>
                                    <span className="font-medium text-black">{formatCurrency(salaryBreakdown.grossSalary)}</span>
                                </div>
                                {epfApplicable && (
                                    <div className="flex justify-between text-sm">
                                        <span className="text-gray-600">Employer EPF Contribution</span>
                                        <span className="font-medium text-black">{formatCurrency(salaryBreakdown.deductions.epfEmployer)}</span>
                                    </div>
                                )}
                                {esiApplicable && salaryBreakdown.grossSalaryMonthly <= (currentCompany?.pr_esi_limit ?? 21000) && (
                                    <div className="flex justify-between text-sm">
                                        <span className="text-gray-600">Employer ESI Contribution</span>
                                        <span className="font-medium text-black">{formatCurrency(salaryBreakdown.deductions.esiEmployer)}</span>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Tax Info Card */}
                        <div className="mt-8 bg-blue-50/50 border border-blue-100 rounded-lg p-4">
                            <h4 className="flex items-center gap-2 text-blue-800 font-semibold text-sm mb-2">
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                                </svg>
                                Tax Logic (Budget 2025-26)
                            </h4>
                            <ul className="text-xs text-blue-700 space-y-1.5 list-disc list-inside">
                                <li>Standard Deduction of {formatCurrency(75000)} applied.</li>
                                {formData.pr_tax_regime === 'NEW' ? (
                                    <>
                                        <li>Slabs: 0-4L: Nil, 4-8L: 5%, 8-12L: 10%, 12-16L: 15%...</li>
                                        <li>Full tax rebate if net income is below 12 Lakhs.</li>
                                    </>
                                ) : (
                                    <>
                                        <li>Old Tax Regime slab used (0-2.5L: Nil, 2.5-5L: 5%...).</li>
                                        <li>Rebate available under section 87A up to 12,500.</li>
                                    </>
                                )}
                            </ul>
                        </div>
                    </div>
                </div>
            )}

            {/* History Section */}
            {showHistory && !isDriverEmployee && (
                <div className="mt-12 pt-8 pb-12 border-t border-gray-100">
                    {/* Header matching exact UI design */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
                        <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-xl bg-purple-50 flex items-center justify-center text-purple-600 border border-purple-100/80 shadow-xs shrink-0">
                                <Layers className="w-5 h-5" />
                            </div>
                            <div>
                                <h2 className="text-xl font-bold text-gray-900 leading-tight">Salary History</h2>
                                <p className="text-xs sm:text-sm text-gray-500 mt-0.5">Track employee salary structure changes and CTC history.</p>
                            </div>
                        </div>
                        {/* <button
                            type="button"
                            onClick={handleAddNewStructure}
                            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer shrink-0"
                        >
                            <Plus className="w-4 h-4" /> Add Salary Structure
                        </button> */}
                    </div>

                    {historyLoading ? (
                        <div className="py-12 text-center text-gray-500 italic">Loading history...</div>
                    ) : history.length === 0 ? (
                        <div className="py-12 text-center text-gray-500 border border-dashed rounded-2xl border-gray-200">
                            No previous salary structures found.
                        </div>
                    ) : (
                        <div className="overflow-x-auto rounded-2xl border border-gray-100 bg-white shadow-xs">
                            <table className="w-full text-sm">
                                <thead className="bg-slate-50/70 border-b border-gray-100 text-gray-700">
                                    <tr>
                                        <th className="px-5 py-3.5 text-left font-bold text-xs sm:text-sm">Effective From</th>
                                        <th className="px-5 py-3.5 text-left font-bold text-xs sm:text-sm">Regime</th>
                                        <th className="px-5 py-3.5 text-left font-bold text-xs sm:text-sm">Salary Type</th>
                                        <th className="px-5 py-3.5 text-right font-bold text-xs sm:text-sm">Monthly CTC</th>
                                        <th className="px-5 py-3.5 text-right font-bold text-xs sm:text-sm">Yearly CTC</th>
                                        <th className="px-5 py-3.5 text-center font-bold text-xs sm:text-sm">Status</th>
                                        <th className="px-5 py-3.5 text-right font-bold text-xs sm:text-sm">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-50 bg-white">
                                    {history.map((record, index) => {
                                        const monthlyCtc = Number(record.pr_ctc_monthly) || (Number(record.pr_ctc_annual) ? Number(record.pr_ctc_annual) / 12 : 0);
                                        const yearlyCtc = Number(record.pr_ctc_annual) || (monthlyCtc ? monthlyCtc * 12 : Number(record.pr_total_ctc) || 0);
                                        const regime = record.pr_tax_regime ? String(record.pr_tax_regime).toUpperCase() : 'NEW';

                                        return (
                                            <tr key={`salary-record-${record.pr_salary_structure_id ?? index}-${index}`} className="hover:bg-purple-50/20 transition-colors group">
                                                {/* Effective From */}
                                                <td className="px-5 py-4 whitespace-nowrap">
                                                    <div className="flex items-center gap-2 text-gray-900 font-semibold text-xs sm:text-sm">
                                                        <Calendar className="w-4 h-4 text-gray-400 shrink-0" />
                                                        <span>{formatEffectiveDate(record.pr_effective_from)}</span>
                                                    </div>
                                                    {record.pr_effective_to && (
                                                        <div className="text-[10px] text-gray-400 pl-6 mt-0.5">
                                                            Until: {formatEffectiveDate(record.pr_effective_to)}
                                                        </div>
                                                    )}
                                                </td>

                                                {/* Regime */}
                                                <td className="px-5 py-4 whitespace-nowrap">
                                                    <span className={`px-3 py-1 rounded-lg text-xs font-bold tracking-wide ${regime === 'NEW'
                                                        ? 'bg-purple-50 text-purple-600 border border-purple-200/80'
                                                        : 'bg-amber-50 text-amber-700 border border-amber-200/80'
                                                        }`}>
                                                        {regime}
                                                    </span>
                                                </td>

                                                {/* Salary Type */}
                                                <td className="px-5 py-4 whitespace-nowrap">
                                                    {getSalaryTypeBadge(record)}
                                                </td>

                                                {/* Monthly CTC */}
                                                <td className="px-5 py-4 text-right whitespace-nowrap font-semibold text-gray-900 text-xs sm:text-sm">
                                                    {'₹' + Math.round(monthlyCtc).toLocaleString('en-IN')}
                                                </td>

                                                {/* Yearly CTC */}
                                                <td className="px-5 py-4 text-right whitespace-nowrap font-semibold text-gray-900 text-xs sm:text-sm">
                                                    {'₹' + Math.round(yearlyCtc).toLocaleString('en-IN')}
                                                </td>

                                                {/* Status */}
                                                <td className="px-5 py-4 text-center whitespace-nowrap">
                                                    {record.pr_is_active ? (
                                                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-green-50 text-green-700 border border-green-200">
                                                            <span className="w-1.5 h-1.5 rounded-full bg-green-500"></span> ACTIVE
                                                        </span>
                                                    ) : (
                                                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-gray-100 text-gray-600 border border-gray-200">
                                                            <span className="w-1.5 h-1.5 rounded-full bg-gray-400"></span> INACTIVE
                                                        </span>
                                                    )}
                                                </td>

                                                {/* Actions */}
                                                <td className="px-5 py-4 text-right whitespace-nowrap">
                                                    <div className="flex items-center justify-end gap-2">
                                                        <button
                                                            type="button"
                                                            onClick={() => loadHistoricalRecord(record)}
                                                            className="p-2 border border-purple-200 text-purple-600 hover:bg-purple-50 rounded-xl transition-colors cursor-pointer"
                                                            title="Edit / Load Structure"
                                                        >
                                                            <Edit2 className="w-4 h-4" />
                                                        </button>
                                                        {(hasPermission('SALARY_STRUCTURE', 'delete') || hasPermission('EMPLOYEE', 'delete')) && (
                                                            <button
                                                                type="button"
                                                                onClick={() => handleDeleteRecord(record.pr_salary_structure_id)}
                                                                className="p-2 border border-red-200 text-red-500 hover:bg-red-50 rounded-xl transition-colors cursor-pointer"
                                                                title="Deactivate / Delete"
                                                            >
                                                                <Trash2 className="w-4 h-4" />
                                                            </button>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
});

SalaryStructureForm.displayName = 'SalaryStructureForm';
export default SalaryStructureForm;
