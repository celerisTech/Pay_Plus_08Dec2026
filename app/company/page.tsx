"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { clearApiCache } from "@/lib/apiCache";
import {
    capitalizeWords,
    getFormatter,
    getValidator,
    validatePAN,
    validateGST,
    validateEmail,
    validatePhone,
    validatePincode,
    validateIFSC,
    validateAccountNumber,

    
    validateUPI,
    validatePastDate,
    validateAlphabetic
} from "@/lib/validations";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { setActiveCompany } from "@/app/utils/companyHelper";
import { useModal } from "@/components/ModalProvider";
import SalaryPreparationScheduleCard, {
    DEFAULT_SALARY_PREP_VALUES,
    extractSalaryPrepValues,
    validateSalaryPrepValues,
} from "@/components/SalaryPreparationScheduleCard";
import CompanyAttendanceSettingsCard, {
    DEFAULT_COMPANY_ATTENDANCE_SETTINGS,
    extractCompanyAttendanceSettings,
} from "@/components/CompanyAttendanceSettingsCard";
import { Building2, Globe, Mail, Phone, Landmark, ShieldCheck, X, Camera, Pencil, CalendarClock, Clock3 } from "lucide-react";
import { BANK_EXPORT_FORMAT_OPTIONS, BankExportFormatKey, DEFAULT_BANK_EXPORT_FORMATS, parseExportFormats } from "@/lib/export-formats";
import { CompanySalaryComponentsCard } from "@/components/CompanySalaryComponentsCard";
import {
    CompanySalaryComponentsConfig,
    createDefaultCompanySalaryComponentsConfig,
    parseCompanySalaryComponentsConfig,
    validateCompanySalaryComponentsConfig,
} from "@/lib/salary-components-config";
import { COMPANY_DEVICE_ACCESS_OPTIONS, formatCompanyDeviceAccessLabel, normalizeCompanyDeviceAccess } from "@/lib/device-access";

function DisplayField({
    label,
    value,
    uppercase = false,
}: {
    label: string;
    value: string | number | null | undefined;
    uppercase?: boolean;
}) {
    const hasValue = value !== undefined && value !== null && String(value).trim() !== '';
    return (
        <div>
            <label className="block text-sm font-bold text-gray-800 mb-1">{label}</label>
            <div
                className={`w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded bg-gray-50/70 min-h-[34px] flex items-center shadow-sm ${
                    uppercase ? 'uppercase' : ''
                } ${hasValue ? 'text-gray-900' : 'text-gray-400'}`}
            >
                <span className="break-words w-full">{hasValue ? String(value) : '-'}</span>
            </div>
        </div>
    );
}

export default function CompanyPage() {
    const router = useRouter();
    const { hasPermission } = usePermissions();
    const { showAlert, showConfirm } = useModal();

    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [companiesList, setCompaniesList] = useState<any[]>([]);
    const [activeCompanyId, setActiveCompanyId] = useState<number | null>(null);
    const [companyData, setCompanyData] = useState<any>(null);
    const [isEditing, setIsEditing] = useState(false);

    const [formData, setFormData] = useState({
        pr_company_code: '',
        pr_company_name: '',
        pr_email: '',
        pr_phone: '',
        pr_website: '',
        pr_address_line1: '',
        pr_address_line2: '',
        pr_city: '',
        pr_district: '',
        pr_state: '',
        pr_country: '',
        pr_pincode: '',
        pr_pan_number: '',
        pr_tan_number: '',
        pr_gst_number: '',
        pr_pf_number: '',
        pr_esi_number: '',
        pr_esi_limit: '' as string | number,
        pr_esi_employer_percent: '' as string | number,
        pr_incorporation_date: '',
        pr_working_days_per_month: '',
        pr_salary_calculation_basis: 'calendar_days',
        pr_net_payable_rounding: 'none',
        ...DEFAULT_SALARY_PREP_VALUES,
        pr_full_day_hours: '0',
        bankDetails: {
            pr_bank_name: '',
            pr_branch_name: '',
            pr_account_number: '',
            pr_ifsc_code: '',
            pr_upi_number: '',
            pr_to_designation: '',
            pr_to_bank_name: '',
            pr_to_branch_name: '',
        },
        pr_logo_url: '',
        pr_payslip_format: '1',
        pr_export_formats: [...DEFAULT_BANK_EXPORT_FORMATS] as BankExportFormatKey[],
        pr_salary_components_config: createDefaultCompanySalaryComponentsConfig() as CompanySalaryComponentsConfig,
        pr_device_access: 'MOBILE,DESKTOP' as string,
        ...DEFAULT_COMPANY_ATTENDANCE_SETTINGS,
    });

    const [logoFile, setLogoFile] = useState<File | null>(null);
    const [logoPreview, setLogoPreview] = useState<string | null>(null);
    const [showCamera, setShowCamera] = useState(false);
    const videoRef = useRef<HTMLVideoElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
    const [errors, setErrors] = useState<{ [key: string]: string }>({});

    const formatDisplayDate = (dateStr: string) => {
        if (!dateStr) return '-';
        const dateOnly = dateStr.split('T')[0];
        const parts = dateOnly.split('-');
        if (parts.length === 3) {
            const [year, month, day] = parts;
            if (year.length === 4) {
                return `${day.padStart(2, '0')}-${month.padStart(2, '0')}-${year}`;
            }
        }
        return dateStr;
    };

    const formatCurrencyDisplay = (val: any) => {
        if (val === undefined || val === null || val === '') return '-';
        const num = typeof val === 'number' ? val : parseFloat(val);
        if (isNaN(num)) return '-';
        return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    };

    useEffect(() => {
        fetchCompanyData();

        const handleCompanySwitched = () => {
            fetchCompanyData();
        };
        window.addEventListener('company-switched', handleCompanySwitched);
        return () => {
            window.removeEventListener('company-switched', handleCompanySwitched);
        };
    }, []);

    const fetchCompanyData = async (silent: boolean = false) => {
        try {
            if (!silent) setLoading(true);
            const res = await authenticatedFetch("/api/company", { cache: "no-store" });
            const data = await res.json();

            if (data.success && data.data && data.data.length > 0) {
                const allComps = (data.availableCompanies && data.availableCompanies.length > 0)
                    ? data.availableCompanies
                    : data.data;
                setCompaniesList(allComps);

                // Determine active company from localStorage or default to first
                let activeId: number | null = null;
                let activeName: string | null = null;
                const savedBiz = localStorage.getItem("selectedBusiness");
                if (savedBiz) {
                    try {
                        const parsed = JSON.parse(savedBiz);
                        if (parsed && (parsed.id || parsed.pr_company_id)) activeId = Number(parsed.id || parsed.pr_company_id);
                        if (parsed && (parsed.name || parsed.pr_company_name)) activeName = parsed.name || parsed.pr_company_name;
                    } catch {}
                }

                const matchedCompany = data.data.find((c: any) => 
                    (activeId && Number(c.pr_company_id) === activeId) ||
                    (activeName && c.pr_company_name?.toLowerCase() === activeName.toLowerCase())
                ) || data.data[0];
                activeId = matchedCompany.pr_company_id;

                localStorage.setItem("selectedBusiness", JSON.stringify({
                    id: matchedCompany.pr_company_id,
                    name: matchedCompany.pr_company_name,
                    code: matchedCompany.pr_company_code,
                    db_name: localStorage.getItem('selectedDbName') || ''
                }));
                localStorage.setItem("businessName", matchedCompany.pr_company_name);
                localStorage.setItem("sidebar-company-info", JSON.stringify(matchedCompany));

                setActiveCompanyId(activeId);
                setCompanyData(matchedCompany);
                populateFormData(matchedCompany);
                setIsEditing(false);
            } else {
                setCompaniesList([]);
                setCompanyData(null);
                setIsEditing(true);
            }
        } catch (error) {
            console.error("Error fetching company:", error);
        } finally {
            if (!silent) setLoading(false);
        }
    };

    const populateFormData = (company: any) => {
        setFormData({
            pr_company_code: company.pr_company_code || '',
            pr_company_name: capitalizeWords(company.pr_company_name || ''),
            pr_email: company.pr_email || '',
            pr_phone: company.pr_phone || '',
            pr_website: company.pr_website || '',
            pr_address_line1: capitalizeWords(company.pr_address_line1 || ''),
            pr_address_line2: capitalizeWords(company.pr_address_line2 || ''),
            pr_city: capitalizeWords(company.pr_city || ''),
            pr_district: capitalizeWords(company.pr_district || ''),
            pr_state: capitalizeWords(company.pr_state || ''),
            pr_country: capitalizeWords(company.pr_country || ''),
            pr_pincode: company.pr_pincode || '',
            pr_pan_number: company.pr_pan_number || '',
            pr_tan_number: company.pr_tan_number || '',
            pr_gst_number: company.pr_gst_number || '',
            pr_pf_number: company.pr_pf_number || '',
            pr_esi_number: company.pr_esi_number || '',
            pr_esi_limit: company.pr_esi_limit ?? '',
            pr_esi_employer_percent: company.pr_esi_employer_percent ?? '',
            pr_incorporation_date: company.pr_incorporation_date ? company.pr_incorporation_date.split('T')[0] : '',
            pr_working_days_per_month: company.pr_working_days_per_month != null && Number(company.pr_working_days_per_month) > 0 ? String(company.pr_working_days_per_month) : '',
            pr_salary_calculation_basis: company.pr_salary_calculation_basis || 'calendar_days',
            pr_net_payable_rounding: company.pr_net_payable_rounding || 'none',
            ...extractSalaryPrepValues(company),
            pr_full_day_hours: (() => {
                if (!company.pr_full_day_hours) return '0';
                const num = parseFloat(String(company.pr_full_day_hours));
                return isNaN(num) ? '0' : String(num);
            })(),
            bankDetails: {
                pr_bank_name: capitalizeWords(company.bankDetails?.pr_bank_name || ''),
                pr_branch_name: capitalizeWords(company.bankDetails?.pr_branch_name || ''),
                pr_account_number: company.bankDetails?.pr_account_number || '',
                pr_ifsc_code: company.bankDetails?.pr_ifsc_code || '',
                pr_upi_number: company.bankDetails?.pr_upi_number || '',
                pr_to_designation: capitalizeWords(company.bankDetails?.pr_to_designation || ''),
                pr_to_bank_name: capitalizeWords(company.bankDetails?.pr_to_bank_name || ''),
                pr_to_branch_name: capitalizeWords(company.bankDetails?.pr_to_branch_name || ''),
            },
            pr_logo_url: company.pr_logo_url || '',
            pr_payslip_format: String(company.pr_payslip_format ?? 1),
            pr_export_formats: parseExportFormats(company.pr_export_formats) ?? [...DEFAULT_BANK_EXPORT_FORMATS],
            pr_salary_components_config: parseCompanySalaryComponentsConfig(company.pr_salary_components_config) ?? createDefaultCompanySalaryComponentsConfig(),
            pr_device_access: normalizeCompanyDeviceAccess(company.pr_device_access),
            ...extractCompanyAttendanceSettings(company),
        });
        if (company.pr_logo_url) {
            setLogoPreview(company.pr_logo_url);
        }
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { name, value } = e.target;
        let formattedValue = value;

        if (name.startsWith('bank_')) {
            const field = name.replace('bank_', '');
            let bankFormattedValue = value;
            const bankFormatter = getFormatter(field);
            if (bankFormatter) {
                bankFormattedValue = bankFormatter(value);
            }
            setFormData(prev => ({
                ...prev,
                bankDetails: {
                    ...prev.bankDetails,
                    [field]: bankFormattedValue
                }
            }));

            const validator = getValidator(field);
            if (validator) {
                const result = validator(bankFormattedValue);
                setErrors(prev => ({ ...prev, [field]: result.isValid ? '' : result.message }));
            }
            return;
        }

        const formatter = getFormatter(name);
        if (formatter) {
            formattedValue = formatter(value);
        }

        setFormData(prev => ({
            ...prev,
            [name]: formattedValue,
            ...(name === 'pr_salary_calculation_basis' && formattedValue !== 'working_days' ? { pr_working_days_per_month: '' } : {})
        }));

        const validator = getValidator(name);
        if (validator) {
            const result = validator(formattedValue);
            setErrors(prev => ({ ...prev, [name]: result.isValid ? '' : result.message }));
        } else if (name === 'pr_working_days_per_month') {
            const wd = Number(formattedValue);
            if (formattedValue && (!Number.isInteger(wd) || wd < 1 || wd > 31)) {
                setErrors(prev => ({ ...prev, pr_working_days_per_month: 'Working Days per Month must be a whole number between 1 and 31' }));
            } else {
                setErrors(prev => ({ ...prev, pr_working_days_per_month: '' }));
            }
        } else if (name === 'pr_full_day_hours') {
            let cleanVal = value;
            if (/^0\d+/.test(cleanVal)) {
                cleanVal = cleanVal.replace(/^0+/, '') || '0';
            }
            formattedValue = cleanVal;
            const fdh = Number(formattedValue);
            if (formattedValue && (isNaN(fdh) || fdh <= 0 || fdh > 24)) {
                setErrors(prev => ({ ...prev, pr_full_day_hours: 'Full Day Hours must be greater than 0 and at most 24' }));
            } else {
                setErrors(prev => ({ ...prev, pr_full_day_hours: '' }));
            }
        } else if (name === 'pr_salary_calculation_basis') {
            setErrors(prev => ({
                ...prev,
                ...(String(formattedValue).trim() ? { pr_salary_calculation_basis: '' } : {}),
                ...(formattedValue !== 'working_days' ? { pr_working_days_per_month: '' } : {})
            }));
        } else if (name === 'pr_company_code' || name === 'pr_company_name') {
            if (String(formattedValue).trim()) {
                setErrors(prev => ({ ...prev, [name]: '' }));
            }
        }
    };


    const handleLogoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) {
            if (file.size > 2 * 1024 * 1024) {
                showAlert('Logo file size must be less than 2MB', 'error');
                return;
            }
            setLogoFile(file);
            const reader = new FileReader();
            reader.onloadend = () => {
                const base64String = reader.result as string;
                setLogoPreview(base64String);
                setFormData(prev => ({ ...prev, pr_logo_url: base64String }));
            };
            reader.readAsDataURL(file);
        }
    };

    useEffect(() => {
        if (showCamera && cameraStream && videoRef.current) {
            videoRef.current.srcObject = cameraStream;
            videoRef.current.play().catch(err => console.error("Error playing camera stream:", err));
        }
    }, [showCamera, cameraStream]);

    const startCamera = async () => {
        if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
            showAlert("Camera is not supported on this device. Please use 'Upload Logo'.", "info", "Notice", "");
            return;
        }

        try {
            // Check if any camera hardware is connected first to avoid Next.js dev overlay errors
            if (navigator.mediaDevices.enumerateDevices) {
                const devices = await navigator.mediaDevices.enumerateDevices();
                const hasCamera = devices.some(d => d.kind === 'videoinput');
                if (!hasCamera) {
                    showAlert("No camera/webcam found on this device.\n\nPlease click 'Upload Logo' to select a logo from your computer.", "info", "Notice", "");
                    return;
                }
            }

            let stream: MediaStream;
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }
                });
            } catch (fallbackErr) {
                stream = await navigator.mediaDevices.getUserMedia({ video: true });
            }

            setCameraStream(stream);
            setShowCamera(true);
        } catch (err: any) {
            console.warn("Camera access note:", err);
            const errName = err?.name || '';
            if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
                showAlert("No camera/webcam found on this device.\n\nPlease click 'Upload Logo' to select a logo from your computer.", "info", "Notice", "");
            } else if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
                showAlert("Camera permission was not granted. Please enable camera access in Windows Settings or use 'Upload Logo'.", "info", "Notice", "");
            } else if (errName === 'NotReadableError' || errName === 'TrackStartError') {
                showAlert("Camera is currently in use by another application. Please close other camera apps or use 'Upload Logo'.", "info", "Notice", "");
            } else {
                showAlert("Camera is currently not available. Please use 'Upload Logo' to select a logo file.", "info", "Notice", "");
            }
        }
    };

    const stopCamera = () => {
        if (cameraStream) {
            cameraStream.getTracks().forEach(track => track.stop());
            setCameraStream(null);
        }
        setShowCamera(false);
    };

    const capturePhoto = () => {
        if (videoRef.current && canvasRef.current) {
            const video = videoRef.current;
            const canvas = canvasRef.current;
            const context = canvas.getContext('2d');

            if (context) {
                const size = Math.min(video.videoWidth, video.videoHeight);
                canvas.width = size;
                canvas.height = size;

                const startX = (video.videoWidth - size) / 2;
                const startY = (video.videoHeight - size) / 2;

                context.drawImage(video, startX, startY, size, size, 0, 0, size, size);

                const base64String = canvas.toDataURL('image/webp', 0.8);
                setLogoPreview(base64String);
                setFormData(prev => ({ ...prev, pr_logo_url: base64String }));
                stopCamera();
            }
        }
    };

    const validateForm = () => {
        const newErrors: { [key: string]: string } = {};

        if (!formData.pr_company_code.trim()) newErrors.pr_company_code = 'Company Code is required';
        if (!formData.pr_company_name.trim()) newErrors.pr_company_name = 'Company Name is required';
        if (!String(formData.pr_salary_calculation_basis || '').trim()) {
            newErrors.pr_salary_calculation_basis = 'Salary Calculation Basis is required';
        }
        if (formData.pr_salary_calculation_basis === 'working_days') {
            if (!String(formData.pr_working_days_per_month || '').trim()) {
                newErrors.pr_working_days_per_month = 'Working Days per Month is required';
            } else {
                const wd = Number(formData.pr_working_days_per_month);
                if (!Number.isInteger(wd) || wd < 1 || wd > 31) {
                    newErrors.pr_working_days_per_month = 'Working Days per Month must be a whole number between 1 and 31';
                }
            }
        }
        if (!String(formData.pr_full_day_hours || '').trim()) {
            newErrors.pr_full_day_hours = 'Full Day Hours is required';
        } else if (isNaN(Number(formData.pr_full_day_hours)) || Number(formData.pr_full_day_hours) <= 0 || Number(formData.pr_full_day_hours) > 24) {
            newErrors.pr_full_day_hours = 'Full Day Hours must be greater than 0 and at most 24';
        }
        if (!formData.pr_phone.trim()) newErrors.pr_phone = 'Phone Number is required';
        Object.assign(newErrors, validateSalaryPrepValues(formData));
        const salaryCfgCheck = validateCompanySalaryComponentsConfig(formData.pr_salary_components_config);
        if (!salaryCfgCheck.valid) {
            newErrors.pr_salary_components_config = salaryCfgCheck.errors[0];
        }

        if (formData.pr_email) {
            const emailErr = validateEmail(formData.pr_email);
            if (!emailErr.isValid) newErrors.pr_email = emailErr.message;
        }

        if (formData.pr_phone) {
            const phoneErr = validatePhone(formData.pr_phone);
            if (!phoneErr.isValid) newErrors.pr_phone = phoneErr.message;
        }

        if (formData.pr_pincode) {
            const pincodeErr = validatePincode(formData.pr_pincode);
            if (!pincodeErr.isValid) newErrors.pr_pincode = pincodeErr.message;
        }

        if (formData.pr_pan_number) {
            const panErr = validatePAN(formData.pr_pan_number);
            if (!panErr.isValid) newErrors.pr_pan_number = panErr.message;
        }

        if (formData.pr_gst_number) {
            const gstErr = validateGST(formData.pr_gst_number);
            if (!gstErr.isValid) newErrors.pr_gst_number = gstErr.message;
        }

        if (formData.pr_incorporation_date) {
            const dateErr = validatePastDate(formData.pr_incorporation_date, 'Incorporation Date');
            if (!dateErr.isValid) newErrors.pr_incorporation_date = dateErr.message;
        }

        if (formData.bankDetails.pr_ifsc_code) {
            const ifscErr = validateIFSC(formData.bankDetails.pr_ifsc_code);
            if (!ifscErr.isValid) newErrors.pr_ifsc_code = ifscErr.message;
        }

        if (formData.bankDetails.pr_account_number) {
            const accErr = validateAccountNumber(formData.bankDetails.pr_account_number);
            if (!accErr.isValid) newErrors.pr_account_number = accErr.message;
        }

        if (formData.bankDetails.pr_upi_number) {
            const upiErr = validateUPI(formData.bankDetails.pr_upi_number);
            if (!upiErr.isValid) newErrors.pr_upi_number = upiErr.message;
        }

        if (formData.pr_city) {
            const cityRes = validateAlphabetic(formData.pr_city, 'City');
            if (!cityRes.isValid) newErrors.pr_city = cityRes.message;
        }

        if (formData.pr_district) {
            const distRes = validateAlphabetic(formData.pr_district, 'District');
            if (!distRes.isValid) newErrors.pr_district = distRes.message;
        }

        if (formData.pr_state) {
            const stateRes = validateAlphabetic(formData.pr_state, 'State');
            if (!stateRes.isValid) newErrors.pr_state = stateRes.message;
        }

        if (formData.pr_country) {
            const countryRes = validateAlphabetic(formData.pr_country, 'Country');
            if (!countryRes.isValid) newErrors.pr_country = countryRes.message;
        }

        setErrors(newErrors);
        return { isValid: Object.keys(newErrors).length === 0, errors: newErrors };
    };

    const canSaveCompany = companyData ? hasPermission('COMPANY', 'edit') : hasPermission('COMPANY', 'create');

    const hasSalaryComponentDivisionChanged = (
        prevCfg: CompanySalaryComponentsConfig,
        nextCfg: CompanySalaryComponentsConfig
    ): boolean => {
        const prevComps = (prevCfg?.components || {}) as Record<string, any>;
        const nextComps = (nextCfg?.components || {}) as Record<string, any>;
        const allKeys = new Set([...Object.keys(prevComps), ...Object.keys(nextComps)]);
        for (const k of allKeys) {
            const a = prevComps[k];
            const b = nextComps[k];
            if (!a || !b) return true;
            if (
                Boolean(a.enabled) !== Boolean(b.enabled) ||
                a.calcType !== b.calcType ||
                Number(a.value ?? 0) !== Number(b.value ?? 0) ||
                String(a.label ?? '') !== String(b.label ?? '')
            ) {
                return true;
            }
        }
        return false;
    };

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!canSaveCompany) {
            await showAlert('Permission denied: You do not have permission to save company details.', 'error');
            return;
        }

        const validation = validateForm();
        if (!validation.isValid) {
            const errorMessages = Object.values(validation.errors).join('\n• ');
            await showAlert(`Please fix the following errors before submitting:\n\n• ${errorMessages}`, 'error');
            return;
        }

        const isUpdate = Boolean(companyData && companyData.pr_company_id);
        if (isUpdate) {
            const originalSalaryCfg =
                parseCompanySalaryComponentsConfig(companyData.pr_salary_components_config) ??
                createDefaultCompanySalaryComponentsConfig();
            if (hasSalaryComponentDivisionChanged(originalSalaryCfg, formData.pr_salary_components_config)) {
                const firstConfirm = await showConfirm(
                    'You have modified the Salary Component Division.\n\nAfter saving, you must go to Salary Structure (Salary Type) and update the salary components for all employees so the new division applies.\n\nDo you want to proceed?',
                    'Salary Component Division Changed (1/2)',
                    'Continue',
                    'Cancel'
                );
                if (!firstConfirm) {
                    setFormData(prev => ({
                        ...prev,
                        pr_salary_components_config: originalSalaryCfg,
                    }));
                    return;
                }

                const secondConfirm = await showConfirm(
                    'Final Confirmation: Please confirm again that you will update Salary Structure (Salary Type) for all employees after saving this Salary Component Division change.',
                    'Confirm Salary Component Changes (2/2)',
                    'Confirm & Save',
                    'Cancel'
                );
                if (!secondConfirm) {
                    setFormData(prev => ({
                        ...prev,
                        pr_salary_components_config: originalSalaryCfg,
                    }));
                    return;
                }
            }
        }

        setSaving(true);

        try {
            const endpoint = isUpdate ? `/api/company/${companyData.pr_company_id}` : '/api/company';
            const method = isUpdate ? 'PUT' : 'POST';

            const response = await authenticatedFetch(endpoint, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(formData),
            });

            const result = await response.json();
            setSaving(false);

            if (result.success) {
                clearApiCache();
                if (formData.pr_logo_url) {
                    try {
                        localStorage.setItem('company_logo', formData.pr_logo_url);
                    } catch {}
                }
                // If updated active company or created a new company
                const targetCompanyId = isUpdate ? companyData?.pr_company_id : result.companyId;
                if (targetCompanyId) {
                    const bizPayload = {
                        id: targetCompanyId,
                        name: formData.pr_company_name,
                        code: formData.pr_company_code,
                        pr_logo_url: formData.pr_logo_url || ''
                    };
                    localStorage.setItem("selectedBusiness", JSON.stringify(bizPayload));
                    localStorage.setItem("businessName", formData.pr_company_name);
                    window.dispatchEvent(new CustomEvent("company-switched", { detail: bizPayload }));
                }
                window.dispatchEvent(new Event('storage'));

                // Refresh company data silently in background without flashing full-page spinner
                await fetchCompanyData(true);
                setLogoFile(null);
                setIsEditing(false);

                await showAlert(isUpdate ? 'Company updated successfully!' : 'Company created successfully!', 'success');
            } else {
                await showAlert('Error: ' + result.message, 'error');
            }
        } catch (error) {
            setSaving(false);
            await showAlert('Failed to save company details', 'error');
            console.error(error);
        } finally {
            setSaving(false);
        }
    };

    if (loading) {
        return (
            <div className="fixed inset-0 z-40 flex flex-col items-center justify-center bg-white/80" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
                <div className="w-8 h-8 border-3 border-gray-200 border-t-gray-800 rounded-full animate-spin"></div>
                <p className="mt-2 text-sm font-medium text-gray-600 animate-pulse">Loading company details...</p>
            </div>
        );
    }

    if (!hasPermission('COMPANY', 'view')) {
        return (
            <div className="min-h-full p-3 flex items-center justify-center bg-white" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
                <div className="max-w-md w-full text-center">
                    <div className="bg-white p-4 rounded border border-gray-300 shadow-sm">
                        <div className="w-10 h-10 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-2">
                            <svg className="w-6 h-6 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                            </svg>
                        </div>
                        <h2 className="text-lg font-bold text-gray-900 mb-1">Access Denied</h2>
                        <p className="text-sm text-gray-600">You don't have permission to view Company Details.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="p-4 sm:p-5 max-w-auto mx-auto pb-28 bg-white [&_*]:![font-family:'Times_New_Roman',Times,serif]" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
            <form onSubmit={handleSave}>
                {/* Top Title & Header Actions Bar */}
                <div className="flex flex-row justify-between items-center mb-5 gap-2">
                    <div className="flex items-center gap-3">
                        <h1 className="text-xl sm:text-2xl font-extrabold text-gray-900 tracking-tight">
                            {!companyData
                                ? 'Create New Company'
                                : isEditing
                                ? `Edit Company: ${companyData.pr_company_name}`
                                : `Company Details: ${companyData.pr_company_name}`}
                        </h1>
                    </div>
                    <div className="flex items-center gap-2">
                        <span className={`px-2.5 py-1 rounded text-sm font-bold uppercase tracking-wider ${companyData?.pr_is_active !== false ? 'bg-emerald-100 text-emerald-900 border border-emerald-300' : 'bg-red-100 text-red-900 border border-red-300'}`}>
                            {companyData?.pr_is_active !== false ? '● Active' : '● Inactive'}
                        </span>
                        {!isEditing && companyData && hasPermission('COMPANY', 'edit') && (
                            <button
                                key="edit-company-btn"
                                type="button"
                                onClick={() => {
                                    populateFormData(companyData);
                                    setLogoFile(null);
                                    setLogoPreview(companyData.pr_logo_url || null);
                                    setErrors({});
                                    setIsEditing(true);
                                }}
                                className="px-4 py-1.5 bg-gray-800 hover:bg-gray-900 text-white text-sm font-semibold rounded shadow transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                            >
                                <Pencil className="w-3.5 h-3.5" />
                                Edit
                            </button>
                        )}
                        {isEditing && canSaveCompany && (
                            <>
                                {companyData && (
                                    <button
                                        key="cancel-company-btn"
                                        type="button"
                                        onClick={() => {
                                            populateFormData(companyData);
                                            setLogoFile(null);
                                            setLogoPreview(companyData.pr_logo_url || null);
                                            setErrors({});
                                            setIsEditing(false);
                                        }}
                                        className="px-4 py-1.5 bg-white border border-gray-300 hover:bg-gray-50 text-gray-800 text-sm font-semibold rounded shadow-sm transition-colors cursor-pointer"
                                    >
                                        Cancel
                                    </button>
                                )}
                                <button
                                    key="save-company-btn"
                                    type="submit"
                                    disabled={saving}
                                    className="px-5 py-1.5 bg-gray-800 hover:bg-gray-900 text-white text-sm font-semibold rounded shadow transition-colors disabled:opacity-50 flex items-center justify-center gap-1.5 cursor-pointer"
                                >
                                    {saving ? 'Saving...' : 'Save Company'}
                                </button>
                            </>
                        )}
                    </div>
                </div>

                {/* Main Company Header Card / Logo Section */}
                <div className="bg-white border border-gray-300 shadow-sm overflow-hidden mb-6 rounded-lg">
                    <div className="p-3 sm:p-4 flex items-center gap-4">
                        <div className="h-14 w-14 border border-gray-300 rounded-lg flex items-center justify-center p-1 bg-gray-50 flex-shrink-0 relative group">
                            {logoPreview ? (
                                <img src={logoPreview} alt="Logo Preview" className="max-h-full max-w-full object-contain" />
                            ) : (
                                <Building2 className="w-7 h-7 text-gray-400" />
                            )}
                            {isEditing && logoPreview && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setLogoPreview(null);
                                        setFormData(prev => ({ ...prev, pr_logo_url: '' }));
                                    }}
                                    className="absolute -top-1 -right-1 bg-red-100 text-red-700 rounded-full p-0.5 border border-red-300 shadow hover:bg-red-200 transition-colors"
                                >
                                    <X size={10} />
                                </button>
                            )}
                        </div>
                        <div className="flex-1 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 flex-wrap">
                                <h2 className="text-lg sm:text-xl font-bold text-gray-900">
                                    {isEditing ? (formData.pr_company_name || 'Company Name') : companyData?.pr_company_name}
                                </h2>
                                {(isEditing ? formData.pr_company_code : companyData?.pr_company_code) && (
                                    <span className="px-2 py-0.5 bg-gray-100 border border-gray-300 text-gray-800 text-sm font-bold rounded">
                                        CODE: {(isEditing ? formData.pr_company_code : companyData?.pr_company_code).toUpperCase()}
                                    </span>
                                )}
                            </div>

                            {isEditing ? (
                                <div className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        onClick={() => document.getElementById('logo-upload')?.click()}
                                        className="px-3 py-1 bg-white border border-gray-300 text-gray-800 rounded text-sm font-semibold shadow-sm hover:bg-gray-50 transition-colors"
                                    >
                                        Upload Logo
                                    </button>
                                    <button
                                        type="button"
                                        onClick={startCamera}
                                        className="px-3 py-1 bg-white border border-gray-300 text-gray-800 rounded text-sm font-semibold shadow-sm hover:bg-gray-50 transition-colors"
                                    >
                                        Take Photo
                                    </button>
                                    <input
                                        id="logo-upload"
                                        type="file"
                                        accept="image/*"
                                        onChange={handleLogoChange}
                                        className="hidden"
                                    />
                                </div>
                            ) : (
                                <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm sm:text-sm text-gray-700 font-medium">
                                    {companyData?.pr_email && (
                                        <div className="flex items-center gap-1.5">
                                            <Mail className="w-4 h-4 text-gray-500" />
                                            <span>{companyData.pr_email}</span>
                                        </div>
                                    )}
                                    {companyData?.pr_phone && (
                                        <div className="flex items-center gap-1.5">
                                            <Phone className="w-4 h-4 text-gray-500" />
                                            <span>{companyData.pr_phone}</span>
                                        </div>
                                    )}
                                    {companyData?.pr_website && (
                                        <div className="flex items-center gap-1.5">
                                            <Globe className="w-4 h-4 text-gray-500" />
                                            <a href={companyData.pr_website} target="_blank" rel="noopener noreferrer" className="text-gray-900 hover:underline">
                                                {companyData.pr_website}
                                            </a>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* Section Cards */}
                <div>

                    {/* SECTION 1: BASIC INFORMATION & ADDRESS */}
                    {isEditing && (
                        <div className="bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg">
                            <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                                <Building2 className="w-4 h-4 text-gray-800" />
                                <h3 className="text-sm sm:text-sm font-bold uppercase tracking-wider text-gray-800">Basic Information & Address</h3>
                            </div>
                            <div className="p-3.5">

                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Company Code <span className="text-red-500">*</span></label>
                                        <input
                                            type="text"
                                            name="pr_company_code"
                                            value={formData.pr_company_code}
                                            onChange={handleChange}
                                            required
                                            placeholder="e.g., ABC"
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none uppercase shadow-sm ${errors.pr_company_code ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_company_code && <p className="text-red-500 text-sm mt-0.5">{errors.pr_company_code}</p>}
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Company Name <span className="text-red-500">*</span></label>
                                        <input
                                            type="text"
                                            name="pr_company_name"
                                            value={formData.pr_company_name}
                                            onChange={handleChange}
                                            required
                                            placeholder="e.g., ABC Tech"
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_company_name ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_company_name && <p className="text-red-500 text-sm mt-0.5">{errors.pr_company_name}</p>}
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Website</label>
                                        <input
                                            type="url"
                                            name="pr_website"
                                            value={formData.pr_website}
                                            onChange={handleChange}
                                            placeholder="https://company.com"
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Incorporation Date</label>
                                        <input
                                            type="date"
                                            name="pr_incorporation_date"
                                            min="1900-01-01"
                                            max="9999-12-31"
                                            value={formData.pr_incorporation_date}
                                            onChange={handleChange}
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_incorporation_date ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_incorporation_date && <p className="text-red-500 text-sm mt-0.5">{errors.pr_incorporation_date}</p>}
                                    </div>

                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Salary Calculation Basis <span className="text-red-500">*</span></label>
                                        <select
                                            name="pr_salary_calculation_basis"
                                            value={formData.pr_salary_calculation_basis}
                                            onChange={handleChange}
                                            required
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_salary_calculation_basis ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        >
                                            <option value="calendar_days">Calendar Days of the Month</option>
                                            <option value="working_days">Working Days per Month</option>
                                        </select>
                                        {errors.pr_salary_calculation_basis && <p className="text-red-500 text-sm mt-0.5">{errors.pr_salary_calculation_basis}</p>}
                                    </div>
                                    {formData.pr_salary_calculation_basis === 'working_days' && (
                                        <div>
                                            <label className="block text-sm font-bold text-gray-800 mb-1">
                                                Working Days/Month <span className="text-red-500">*</span>
                                            </label>
                                            <input
                                                type="number"
                                                name="pr_working_days_per_month"
                                                value={formData.pr_working_days_per_month}
                                                onChange={handleChange}
                                                min="1"
                                                max="31"
                                                required
                                                placeholder="26"
                                                className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_working_days_per_month ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                            />
                                            {errors.pr_working_days_per_month && <p className="text-red-500 text-sm mt-0.5">{errors.pr_working_days_per_month}</p>}
                                        </div>
                                    )}
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Payslip Format</label>
                                        <select
                                            name="pr_payslip_format"
                                            value={formData.pr_payslip_format}
                                            onChange={handleChange}
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        >
                                            <option value="1">Format 1 (Standard Half-Page)</option>
                                            <option value="2">Format 2 (Alternative Full-Page)</option>
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Net Payable Rounding</label>
                                        <select
                                            name="pr_net_payable_rounding"
                                            value={formData.pr_net_payable_rounding}
                                            onChange={handleChange}
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        >
                                            <option value="none">None (Exact With Paise)</option>
                                            <option value="ceil">Round Up (Ceil)</option>
                                            <option value="floor">Round Down (Floor)</option>
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Full Day Hours <span className="text-red-500">*</span></label>
                                        <input
                                            type="number"
                                            name="pr_full_day_hours"
                                            value={formData.pr_full_day_hours}
                                            onChange={handleChange}
                                            onFocus={(e) => {
                                                if (e.target.value === '0' || e.target.value === '0.00') {
                                                    e.target.select();
                                                }
                                            }}
                                            onBlur={(e) => {
                                                if (!e.target.value || e.target.value.trim() === '') {
                                                    setFormData(prev => ({ ...prev, pr_full_day_hours: '0' }));
                                                }
                                            }}
                                            min="0.5"
                                            max="24"
                                            step="0.5"
                                            required
                                            placeholder="0"
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_full_day_hours ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_full_day_hours && <p className="text-red-500 text-sm mt-0.5">{errors.pr_full_day_hours}</p>}
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Address Line 1</label>
                                        <input
                                            type="text"
                                            name="pr_address_line1"
                                            value={formData.pr_address_line1}
                                            onChange={handleChange}
                                            placeholder="Building, street"
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Address Line 2</label>
                                        <input
                                            type="text"
                                            name="pr_address_line2"
                                            value={formData.pr_address_line2}
                                            onChange={handleChange}
                                            placeholder="Area, sub-locality"
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">City</label>
                                        <input
                                            type="text"
                                            name="pr_city"
                                            value={formData.pr_city}
                                            onChange={handleChange}
                                            placeholder="City"
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_city ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_city && <p className="text-red-500 text-sm mt-0.5">{errors.pr_city}</p>}
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">District</label>
                                        <input
                                            type="text"
                                            name="pr_district"
                                            value={formData.pr_district}
                                            onChange={handleChange}
                                            placeholder="District"
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_district ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_district && <p className="text-red-500 text-sm mt-0.5">{errors.pr_district}</p>}
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">State</label>
                                        <input
                                            type="text"
                                            name="pr_state"
                                            value={formData.pr_state}
                                            onChange={handleChange}
                                            placeholder="State"
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_state ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_state && <p className="text-red-500 text-sm mt-0.5">{errors.pr_state}</p>}
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                        <div>
                                            <label className="block text-sm font-bold text-gray-800 mb-1">Country</label>
                                            <input
                                                type="text"
                                                name="pr_country"
                                                value={formData.pr_country}
                                                onChange={handleChange}
                                                placeholder="Country"
                                                className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_country ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                            />
                                            {errors.pr_country && <p className="text-red-500 text-sm mt-0.5">{errors.pr_country}</p>}
                                        </div>
                                        <div>
                                            <label className="block text-sm font-bold text-gray-800 mb-1">Pincode</label>
                                            <input
                                                type="text"
                                                name="pr_pincode"
                                                value={formData.pr_pincode}
                                                onChange={handleChange}
                                                maxLength={6}
                                                placeholder="Pincode"
                                                className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_pincode ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                            />
                                            {errors.pr_pincode && <p className="text-red-500 text-sm mt-0.5">{errors.pr_pincode}</p>}
                                        </div>
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">User Device Access</label>
                                        <select
                                            name="pr_device_access"
                                            value={formData.pr_device_access}
                                            onChange={handleChange}
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        >
                                            {COMPANY_DEVICE_ACCESS_OPTIONS.map((opt) => (
                                                <option key={opt.value} value={opt.value}>{opt.label}</option>
                                            ))}
                                        </select>
                                    </div>
                                </div>

                            </div>
                        </div>
                    )}

                    {/* SALARY PREPARATION SCHEDULE (Next to Basic Information & Address) */}
                    {isEditing && (
                        <SalaryPreparationScheduleCard
                            values={formData}
                            errors={errors}
                            onChange={(patch) => setFormData(prev => ({ ...prev, ...patch }))}
                        />
                    )}

                    {/* ATTENDANCE SETTINGS */}
                    {isEditing && (
                        <CompanyAttendanceSettingsCard
                            values={formData}
                            onChange={(patch) => setFormData(prev => ({ ...prev, ...patch }))}
                        />
                    )}

                    {/* SECTION 2: TAX & COMPLIANCE DETAILS */}
                    {isEditing && (
                        <div className="mt-8 bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg">
                            <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                                <ShieldCheck className="w-4 h-4 text-gray-800" />
                                <h3 className="text-sm sm:text-sm font-bold uppercase tracking-wider text-gray-800">Tax & Compliance Details</h3>
                            </div>
                            <div className="p-3.5">

                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Phone Number <span className="text-red-500">*</span></label>
                                        <input
                                            type="tel"
                                            name="pr_phone"
                                            value={formData.pr_phone}
                                            onChange={handleChange}
                                            required
                                            maxLength={10}
                                            placeholder="10-digit phone"
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_phone ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_phone && <p className="text-red-500 text-sm mt-0.5">{errors.pr_phone}</p>}
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Email Address</label>
                                        <input
                                            type="email"
                                            name="pr_email"
                                            value={formData.pr_email}
                                            onChange={handleChange}
                                            placeholder="name@company.com"
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_email ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_email && <p className="text-red-500 text-sm mt-0.5">{errors.pr_email}</p>}
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">PAN Number</label>
                                        <input
                                            type="text"
                                            name="pr_pan_number"
                                            value={formData.pr_pan_number}
                                            onChange={handleChange}
                                            maxLength={10}
                                            placeholder="AAAAA9999A"
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none uppercase shadow-sm ${errors.pr_pan_number ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_pan_number && <p className="text-red-500 text-sm mt-0.5">{errors.pr_pan_number}</p>}
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">TAN Number</label>
                                        <input
                                            type="text"
                                            name="pr_tan_number"
                                            value={formData.pr_tan_number}
                                            onChange={handleChange}
                                            maxLength={10}
                                            placeholder="CHEN12345A"
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none uppercase shadow-sm"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">GST Number</label>
                                        <input
                                            type="text"
                                            name="pr_gst_number"
                                            value={formData.pr_gst_number}
                                            onChange={handleChange}
                                            maxLength={15}
                                            placeholder="22AAAAA0000A1Z5"
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none uppercase shadow-sm ${errors.pr_gst_number ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_gst_number && <p className="text-red-500 text-sm mt-0.5">{errors.pr_gst_number}</p>}
                                    </div>

                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">PF Number</label>
                                        <input
                                            type="text"
                                            name="pr_pf_number"
                                            value={formData.pr_pf_number}
                                            onChange={handleChange}
                                            maxLength={22}
                                            placeholder="MHBAN1234567000"
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">ESI Number</label>
                                        <input
                                            type="text"
                                            name="pr_esi_number"
                                            value={formData.pr_esi_number}
                                            onChange={handleChange}
                                            maxLength={17}
                                            placeholder="31000123450001001"
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">ESI Limit Amount (₹)</label>
                                        <input
                                            type="number"
                                            step="0.01"
                                            name="pr_esi_limit"
                                            value={formData.pr_esi_limit}
                                            onChange={handleChange}
                                            placeholder="21000.00"
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">ESI Employer Contribution (%)</label>
                                        <input
                                            type="number"
                                            step="0.01"
                                            name="pr_esi_employer_percent"
                                            value={formData.pr_esi_employer_percent}
                                            onChange={handleChange}
                                            placeholder="3.25"
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        />
                                    </div>
                                </div>

                            </div>
                        </div>
                    )}

                    {/* SECTION 3: BANKING INFORMATION */}
                    {isEditing && (
                        <div className="mt-8 bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg">
                            <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                                <Landmark className="w-4 h-4 text-gray-800" />
                                <h3 className="text-sm sm:text-sm font-bold uppercase tracking-wider text-gray-800">Banking Information</h3>
                            </div>
                            <div className="p-3.5">

                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Bank Name</label>
                                        <input
                                            type="text"
                                            name="bank_pr_bank_name"
                                            value={formData.bankDetails.pr_bank_name}
                                            onChange={handleChange}
                                            placeholder="Bank Name"
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Branch Name</label>
                                        <input
                                            type="text"
                                            name="bank_pr_branch_name"
                                            value={formData.bankDetails.pr_branch_name}
                                            onChange={handleChange}
                                            placeholder="Branch Name"
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Account Number</label>
                                        <input
                                            type="text"
                                            name="bank_pr_account_number"
                                            value={formData.bankDetails.pr_account_number}
                                            onChange={handleChange}
                                            placeholder="Account Number"
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_account_number ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_account_number && <p className="text-red-500 text-sm mt-0.5">{errors.pr_account_number}</p>}
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">IFSC Code</label>
                                        <input
                                            type="text"
                                            name="bank_pr_ifsc_code"
                                            value={formData.bankDetails.pr_ifsc_code}
                                            onChange={handleChange}
                                            placeholder="SBIN0001234"
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none uppercase shadow-sm ${errors.pr_ifsc_code ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_ifsc_code && <p className="text-red-500 text-sm mt-0.5">{errors.pr_ifsc_code}</p>}
                                    </div>

                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">UPI Number</label>
                                        <input
                                            type="text"
                                            name="bank_pr_upi_number"
                                            value={formData.bankDetails.pr_upi_number}
                                            onChange={handleChange}
                                            placeholder="9876543210@upi"
                                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_upi_number ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_upi_number && <p className="text-red-500 text-sm mt-0.5">{errors.pr_upi_number}</p>}
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Recipient Designation</label>
                                        <input
                                            type="text"
                                            name="bank_pr_to_designation"
                                            value={formData.bankDetails.pr_to_designation}
                                            onChange={handleChange}
                                            placeholder="Managing Director"
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Recipient Bank Name</label>
                                        <input
                                            type="text"
                                            name="bank_pr_to_bank_name"
                                            value={formData.bankDetails.pr_to_bank_name}
                                            onChange={handleChange}
                                            placeholder="Recipient's Bank"
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-800 mb-1">Recipient Branch Name</label>
                                        <input
                                            type="text"
                                            name="bank_pr_to_branch_name"
                                            value={formData.bankDetails.pr_to_branch_name}
                                            onChange={handleChange}
                                            placeholder="Recipient's Branch"
                                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        />
                                    </div>
                                </div>

                                <div className="mt-4 pt-3.5 border-t border-gray-200">
                                    <label className="block text-sm font-bold text-gray-800 mb-2">Format (Bank &amp; Report Exports)</label>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                                        {BANK_EXPORT_FORMAT_OPTIONS.map((opt) => {
                                            const checked = formData.pr_export_formats.includes(opt.key);
                                            return (
                                                <label
                                                    key={opt.key}
                                                    className={`flex items-center gap-2.5 px-3 py-2 rounded border text-sm font-medium cursor-pointer transition-colors ${
                                                        checked
                                                            ? 'bg-blue-50/70 border-blue-300 text-blue-900'
                                                            : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'
                                                    }`}
                                                >
                                                    <input
                                                        type="checkbox"
                                                        checked={checked}
                                                        onChange={(e) => {
                                                            const isChecked = e.target.checked;
                                                            setFormData((prev) => ({
                                                                ...prev,
                                                                pr_export_formats: isChecked
                                                                    ? Array.from(new Set([...prev.pr_export_formats, opt.key]))
                                                                    : prev.pr_export_formats.filter((k) => k !== opt.key),
                                                            }));
                                                        }}
                                                        className="w-4 h-4 accent-blue-600 rounded cursor-pointer"
                                                    />
                                                    <span>{opt.label}</span>
                                                </label>
                                            );
                                        })}
                                    </div>
                                </div>

                                <CompanySalaryComponentsCard
                                    config={formData.pr_salary_components_config}
                                    onChange={(nextCfg) =>
                                        setFormData((prev) => ({
                                            ...prev,
                                            pr_salary_components_config: nextCfg,
                                        }))
                                    }
                                />

                            </div>
                        </div>
                    )}


                    {!isEditing && companyData && (
                        <div>
                            {/* SECTION 1: BASIC INFORMATION & ADDRESS */}
                            <div className="bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg">
                                <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                                    <Building2 className="w-4 h-4 text-gray-800" />
                                    <h3 className="text-sm font-bold uppercase tracking-wider text-gray-800">Basic Information & Address</h3>
                                </div>
                                <div className="p-3.5">
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                                        <DisplayField label="Company Code" value={companyData.pr_company_code} uppercase />
                                        <DisplayField label="Company Name" value={capitalizeWords(companyData.pr_company_name || '')} />
                                        <DisplayField label="Website" value={companyData.pr_website} />
                                        <DisplayField label="Incorporation Date" value={formatDisplayDate(companyData.pr_incorporation_date)} />
                                        <DisplayField
                                            label="Salary Calculation Basis"
                                            value={companyData.pr_salary_calculation_basis === 'working_days' ? 'Working Days per Month' : 'Calendar Days of the Month'}
                                        />
                                        {companyData.pr_salary_calculation_basis === 'working_days' && (
                                            <DisplayField
                                                label="Working Days/Month"
                                                value={companyData.pr_working_days_per_month ? `${companyData.pr_working_days_per_month} Days` : '-'}
                                            />
                                        )}
                                        <DisplayField
                                            label="Payslip Format"
                                            value={String(companyData.pr_payslip_format ?? 1) === '2' ? 'Format 2 (Alternative Full-Page)' : 'Format 1 (Standard Half-Page)'}
                                        />
                                        <DisplayField
                                            label="Net Payable Rounding"
                                            value={
                                                companyData.pr_net_payable_rounding === 'ceil'
                                                    ? 'Round Up (Ceil)'
                                                    : companyData.pr_net_payable_rounding === 'floor'
                                                    ? 'Round Down (Floor)'
                                                    : 'None (Exact With Paise)'
                                            }
                                        />
                                        <DisplayField
                                            label="Full Day Hours"
                                            value={companyData.pr_full_day_hours ? `${parseFloat(String(companyData.pr_full_day_hours))} Hours` : '-'}
                                        />
                                        <DisplayField label="Address Line 1" value={capitalizeWords(companyData.pr_address_line1 || '')} />
                                        <DisplayField label="Address Line 2" value={capitalizeWords(companyData.pr_address_line2 || '')} />
                                        <DisplayField label="City" value={capitalizeWords(companyData.pr_city || '')} />
                                        <DisplayField label="District" value={capitalizeWords(companyData.pr_district || '')} />
                                        <DisplayField label="State" value={capitalizeWords(companyData.pr_state || '')} />
                                        <div className="grid grid-cols-2 gap-2">
                                            <DisplayField label="Country" value={capitalizeWords(companyData.pr_country || '')} />
                                            <DisplayField label="Pincode" value={companyData.pr_pincode} />
                                        </div>
                                        <DisplayField label="User Device Access" value={formatCompanyDeviceAccessLabel(companyData.pr_device_access)} />
                                    </div>
                                </div>
                            </div>

                            {/* SECTION 2: SALARY PREPARATION SCHEDULE */}
                            <div className="mt-8 bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg">
                                <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                                    <CalendarClock className="w-4 h-4 text-gray-800" />
                                    <h3 className="text-sm font-bold uppercase tracking-wider text-gray-800">Salary Preparation Schedule</h3>
                                </div>
                                <div className="p-3.5">
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
                                        <DisplayField
                                            label="Monthly Prep Date"
                                            value={companyData.pr_salary_prep_day ? `Day ${companyData.pr_salary_prep_day}` : '-'}
                                        />
                                        <DisplayField
                                            label="Monthly Salary Type"
                                            value={companyData.pr_salary_prep_month_type === 'previous' ? 'Previous Month' : 'Current Month'}
                                        />
                                        <DisplayField
                                            label="Weekly Prep Day"
                                            value={companyData.pr_salary_prep_week_day || '-'}
                                        />
                                        <DisplayField
                                            label="Daily Prep Cycle"
                                            value={
                                                companyData.pr_daily_prep_cycle === 'Weekly'
                                                    ? `Weekly (${companyData.pr_salary_prep_week_day || '-'})`
                                                    : `Monthly (Day ${companyData.pr_salary_prep_day || '-'}, ${companyData.pr_salary_prep_month_type === 'previous' ? 'Prev' : 'Curr'})`
                                            }
                                        />
                                        <DisplayField
                                            label="Hourly Prep Cycle"
                                            value={
                                                companyData.pr_hourly_prep_cycle === 'Weekly'
                                                    ? `Weekly (${companyData.pr_salary_prep_week_day || '-'})`
                                                    : `Monthly (Day ${companyData.pr_salary_prep_day || '-'}, ${companyData.pr_salary_prep_month_type === 'previous' ? 'Prev' : 'Curr'})`
                                            }
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* ATTENDANCE SETTINGS */}
                            <div className="mt-8 bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg">
                                <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                                    <Clock3 className="w-4 h-4 text-gray-800" />
                                    <h3 className="text-sm font-bold uppercase tracking-wider text-gray-800">Attendance Settings</h3>
                                </div>
                                <div className="p-3.5">
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                                        <DisplayField
                                            label="Enable 24-Hour Continuous Duty"
                                            value={Number(companyData.pr_enable_24h_duty_split || 0) === 1 ? 'ON (Enabled)' : 'OFF (Disabled)'}
                                        />
                                        <DisplayField
                                            label="Manual Attendance Protection"
                                            value={Number(companyData.pr_protect_manual_attendance_sync || 0) === 1 ? 'ON (Enabled)' : 'OFF (Disabled)'}
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* SECTION 3: TAX & COMPLIANCE DETAILS */}
                            <div className="mt-8 bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg">
                                <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                                    <ShieldCheck className="w-4 h-4 text-gray-800" />
                                    <h3 className="text-sm font-bold uppercase tracking-wider text-gray-800">Tax & Compliance Details</h3>
                                </div>
                                <div className="p-3.5">
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                                        <DisplayField label="Phone Number" value={companyData.pr_phone} />
                                        <DisplayField label="Email Address" value={companyData.pr_email} />
                                        <DisplayField label="PAN Number" value={companyData.pr_pan_number} uppercase />
                                        <DisplayField label="TAN Number" value={companyData.pr_tan_number} uppercase />
                                        <DisplayField label="GST Number" value={companyData.pr_gst_number} uppercase />
                                        <DisplayField label="PF Number" value={companyData.pr_pf_number} />
                                        <DisplayField label="ESI Number" value={companyData.pr_esi_number} />
                                        <DisplayField label="ESI Limit Amount (₹)" value={formatCurrencyDisplay(companyData.pr_esi_limit)} />
                                        <DisplayField
                                            label="ESI Employer Contribution (%)"
                                            value={
                                                companyData.pr_esi_employer_percent != null && companyData.pr_esi_employer_percent !== ''
                                                    ? `${companyData.pr_esi_employer_percent}%`
                                                    : '-'
                                            }
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* SECTION 4: BANKING INFORMATION */}
                            <div className="mt-8 bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg">
                                <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                                    <Landmark className="w-4 h-4 text-gray-800" />
                                    <h3 className="text-sm font-bold uppercase tracking-wider text-gray-800">Banking Information</h3>
                                </div>
                                <div className="p-3.5">
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                                        <DisplayField label="Bank Name" value={capitalizeWords(companyData.bankDetails?.pr_bank_name || '')} />
                                        <DisplayField label="Branch Name" value={capitalizeWords(companyData.bankDetails?.pr_branch_name || '')} />
                                        <DisplayField label="Account Number" value={companyData.bankDetails?.pr_account_number} />
                                        <DisplayField label="IFSC Code" value={companyData.bankDetails?.pr_ifsc_code} uppercase />
                                        <DisplayField label="UPI Number" value={companyData.bankDetails?.pr_upi_number} />
                                        <DisplayField label="Recipient Designation" value={capitalizeWords(companyData.bankDetails?.pr_to_designation || '')} />
                                        <DisplayField label="Recipient Bank Name" value={capitalizeWords(companyData.bankDetails?.pr_to_bank_name || '')} />
                                        <DisplayField label="Recipient Branch Name" value={capitalizeWords(companyData.bankDetails?.pr_to_branch_name || '')} />
                                    </div>

                                    <div className="mt-4 pt-3.5 border-t border-gray-200">
                                        <label className="block text-sm font-bold text-gray-800 mb-2">Format (Bank &amp; Report Exports)</label>
                                        <div className="flex flex-wrap gap-2">
                                            {(parseExportFormats(companyData.pr_export_formats) ?? DEFAULT_BANK_EXPORT_FORMATS).length > 0 ? (
                                                (parseExportFormats(companyData.pr_export_formats) ?? DEFAULT_BANK_EXPORT_FORMATS).map((key) => {
                                                    const opt = BANK_EXPORT_FORMAT_OPTIONS.find((o) => o.key === key);
                                                    return opt ? (
                                                        <span
                                                            key={key}
                                                            className="inline-flex items-center px-3 py-1.5 text-sm font-medium bg-blue-50/70 text-blue-900 border border-blue-300 rounded"
                                                        >
                                                            {opt.label}
                                                        </span>
                                                    ) : null;
                                                })
                                            ) : (
                                                <span className="text-gray-500 text-sm">None selected</span>
                                            )}
                                        </div>
                                    </div>

                                    <CompanySalaryComponentsCard
                                        config={
                                            parseCompanySalaryComponentsConfig(companyData.pr_salary_components_config) ??
                                            createDefaultCompanySalaryComponentsConfig()
                                        }
                                        readOnly
                                    />
                                </div>
                            </div>
                        </div>
                    )}
                </div>

            </form>

            {/* Camera Modal */}
            {showCamera && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
                    <div className="bg-white rounded shadow-xl w-full max-w-md overflow-hidden border border-gray-300">
                        <div className="p-2.5 border-b border-gray-300 flex justify-between items-center bg-gray-100">
                            <h3 className="text-sm font-bold text-gray-800 uppercase tracking-wider">Capture Company Logo</h3>
                            <button type="button" onClick={stopCamera} className="text-gray-500 hover:text-gray-700">
                                <X size={16} />
                            </button>
                        </div>
                        <div className="p-3">
                            <div className="relative aspect-square rounded overflow-hidden bg-black border border-gray-300">
                                <video
                                    ref={videoRef}
                                    autoPlay
                                    playsInline
                                    className="w-full h-full object-cover scale-x-[-1]"
                                />
                            </div>
                        </div>
                        <div className="p-2.5 bg-gray-50 border-t border-gray-200 flex gap-2">
                            <button
                                type="button"
                                onClick={capturePhoto}
                                className="flex-1 bg-gray-800 hover:bg-gray-900 text-white py-1.5 text-sm font-semibold rounded shadow transition-colors flex items-center justify-center gap-1.5"
                            >
                                <Camera size={14} />
                                Capture Photo
                            </button>
                            <button
                                type="button"
                                onClick={stopCamera}
                                className="px-3 py-1.5 border border-gray-300 bg-white text-gray-800 text-sm font-semibold rounded shadow-sm hover:bg-gray-50 transition-colors"
                            >
                                Cancel
                            </button>
                        </div>
                        <canvas ref={canvasRef} className="hidden" />
                    </div>
                </div>
            )}
        </div>
    );
}
