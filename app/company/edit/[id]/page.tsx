'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { getFormatter, getValidator, capitalizeWords, validateEmail, validatePhone, validatePincode, validatePAN, validateGST, validateAlphabetic, validatePastDate, validateIFSC, validateAccountNumber, validateUPI } from '@/lib/validations';
import { Camera, Upload, X, Building2, MapPin, Phone, Mail, Globe, Landmark, ShieldCheck } from 'lucide-react';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from '@/app/utils/authHelper';
import SalaryPreparationScheduleCard, {
    DEFAULT_SALARY_PREP_VALUES,
    extractSalaryPrepValues,
} from '@/components/SalaryPreparationScheduleCard';
import CompanyAttendanceSettingsCard, {
    DEFAULT_COMPANY_ATTENDANCE_SETTINGS,
    extractCompanyAttendanceSettings,
} from '@/components/CompanyAttendanceSettingsCard';
import { BANK_EXPORT_FORMAT_OPTIONS, BankExportFormatKey, DEFAULT_BANK_EXPORT_FORMATS, parseExportFormats } from '@/lib/export-formats';
import { COMPANY_DEVICE_ACCESS_OPTIONS, normalizeCompanyDeviceAccess } from '@/lib/device-access';

export default function EditCompanyPage() {
    const router = useRouter();
    const params = useParams();
    const id = params?.id as string;
    const { showAlert } = useModal();
    const { hasPermission } = usePermissions();
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);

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
        pr_esi_limit: '',
        pr_esi_employer_percent: '',
        pr_incorporation_date: '',
        pr_working_days_per_month: '',
        pr_salary_calculation_basis: '',
        pr_net_payable_rounding: 'none',
        ...DEFAULT_SALARY_PREP_VALUES,
        pr_full_day_hours: '',
        bankDetails: {
            pr_bank_name: '',
            pr_branch_name: '',
            pr_account_number: '',
            pr_ifsc_code: '',
            pr_upi_number: '',
            pr_branch_code: '',
            pr_to_designation: '',
            pr_to_bank_name: '',
            pr_to_branch_name: '',
        },
        pr_logo_url: '',
        pr_payslip_format: '',
        pr_export_formats: [...DEFAULT_BANK_EXPORT_FORMATS] as BankExportFormatKey[],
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

    useEffect(() => {
        if (id) {
            fetchCompany();
        }
    }, [id]);

    const fetchCompany = async () => {
        try {
            setLoading(true);
            const response = await authenticatedFetch(`/api/company/${id}`);
            const result = await response.json();

            if (result.success && result.data) {
                const company = result.data;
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
                    pr_esi_limit: company.pr_esi_limit != null ? String(company.pr_esi_limit) : '',
                    pr_esi_employer_percent: company.pr_esi_employer_percent != null ? String(company.pr_esi_employer_percent) : '',
                    pr_incorporation_date: company.pr_incorporation_date ? company.pr_incorporation_date.split('T')[0] : '',
                    pr_working_days_per_month: company.pr_working_days_per_month != null && Number(company.pr_working_days_per_month) > 0 ? String(company.pr_working_days_per_month) : '',
                    pr_salary_calculation_basis: company.pr_salary_calculation_basis || '',
                    pr_net_payable_rounding: company.pr_net_payable_rounding || 'none',
                    ...extractSalaryPrepValues(company),
                    pr_full_day_hours: company.pr_full_day_hours != null && Number(company.pr_full_day_hours) > 0 ? String(company.pr_full_day_hours) : '',
                    bankDetails: {
                        pr_bank_name: capitalizeWords(company.bankDetails?.pr_bank_name || ''),
                        pr_branch_name: capitalizeWords(company.bankDetails?.pr_branch_name || ''),
                        pr_account_number: company.bankDetails?.pr_account_number || '',
                        pr_ifsc_code: company.bankDetails?.pr_ifsc_code || '',
                        pr_upi_number: company.bankDetails?.pr_upi_number || '',
                        pr_branch_code: company.bankDetails?.pr_branch_code || '',
                        pr_to_designation: capitalizeWords(company.bankDetails?.pr_to_designation || ''),
                        pr_to_bank_name: capitalizeWords(company.bankDetails?.pr_to_bank_name || ''),
                        pr_to_branch_name: capitalizeWords(company.bankDetails?.pr_to_branch_name || ''),
                    },
                    pr_logo_url: company.pr_logo_url || '',
                    pr_payslip_format: company.pr_payslip_format != null ? String(company.pr_payslip_format) : '',
                    pr_export_formats: parseExportFormats(company.pr_export_formats) ?? [...DEFAULT_BANK_EXPORT_FORMATS],
                    pr_device_access: normalizeCompanyDeviceAccess(company.pr_device_access),
                    ...extractCompanyAttendanceSettings(company),
                });

                if (company.pr_logo_url) {
                    setLogoPreview(company.pr_logo_url);
                }

                window.dispatchEvent(new CustomEvent('update-title', { detail: `Edit Company: ${company.pr_company_name}` }));
            } else {
                await showAlert('Error: ' + (result.message || 'Company not found'), 'error');
                router.push('/company');
            }
        } catch (error) {
            console.error('Error fetching company:', error);
            await showAlert('Failed to load company details', 'error');
            router.push('/company');
        } finally {
            setSaving(false);
        }
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { name, value } = e.target;

        if (name.startsWith('bank_')) {
            const field = name.replace('bank_', '');
            let formattedValue = value;
            const formatter = getFormatter(field);
            if (formatter) {
                formattedValue = formatter(value);
            }
            setFormData(prev => ({
                ...prev,
                bankDetails: {
                    ...prev.bankDetails,
                    [field]: formattedValue
                }
            }));

            const validator = getValidator(field);
            if (validator) {
                const result = validator(formattedValue);
                setErrors(prev => ({
                    ...prev,
                    [field]: result.isValid ? '' : result.message
                }));
            }
            return;
        }

        if (name === 'pr_working_days_per_month') {
            const numValue = parseInt(value);
            if (value === '' || (numValue >= 1 && numValue <= 31)) {
                setFormData({ ...formData, [name]: value });
            }
        } else {
            let formattedValue = value;
            const formatter = getFormatter(name);
            if (formatter) {
                formattedValue = formatter(value);
            }
            setFormData({
                ...formData,
                [name]: formattedValue,
                ...(name === 'pr_salary_calculation_basis' && formattedValue !== 'working_days' ? { pr_working_days_per_month: '' } : {})
            });

            if (name === 'pr_salary_calculation_basis' && formattedValue !== 'working_days') {
                setErrors(prev => ({
                    ...prev,
                    pr_salary_calculation_basis: '',
                    pr_working_days_per_month: ''
                }));
            }

            const validator = getValidator(name);
            if (validator) {
                const result = validator(formattedValue);
                setErrors(prev => ({
                    ...prev,
                    [name]: result.isValid ? '' : result.message
                }));
            }
        }
    };

    const validateForm = (): { isValid: boolean, errors: { [key: string]: string } } => {
        const newErrors: { [key: string]: string } = {};

        if (!formData.pr_company_code.trim()) newErrors.pr_company_code = 'Company code is required';
        if (!formData.pr_company_name.trim()) newErrors.pr_company_name = 'Company name is required';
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
        } else {
            const fdh = Number(formData.pr_full_day_hours);
            if (!Number.isFinite(fdh) || fdh <= 0 || fdh > 24) {
                newErrors.pr_full_day_hours = 'Full Day Hours must be greater than 0 and at most 24';
            }
        }
        if (!formData.pr_phone.trim()) newErrors.pr_phone = 'Phone is required';

        if (formData.pr_email) {
            const emailResult = validateEmail(formData.pr_email);
            if (!emailResult.isValid) newErrors.pr_email = emailResult.message;
        }

        if (formData.pr_phone) {
            const phoneResult = validatePhone(formData.pr_phone);
            if (!phoneResult.isValid) newErrors.pr_phone = phoneResult.message;
        }

        if (formData.pr_pincode) {
            const pincodeResult = validatePincode(formData.pr_pincode);
            if (!pincodeResult.isValid) newErrors.pr_pincode = pincodeResult.message;
        }

        if (formData.pr_pan_number) {
            const panResult = validatePAN(formData.pr_pan_number);
            if (!panResult.isValid) newErrors.pr_pan_number = panResult.message;
        }

        if (formData.pr_gst_number) {
            const gstResult = validateGST(formData.pr_gst_number);
            if (!gstResult.isValid) newErrors.pr_gst_number = gstResult.message;
        }

        if (formData.bankDetails.pr_account_number) {
            const res = validateAccountNumber(formData.bankDetails.pr_account_number);
            if (!res.isValid) newErrors.pr_account_number = res.message;
        }
        if (formData.bankDetails.pr_ifsc_code) {
            const res = validateIFSC(formData.bankDetails.pr_ifsc_code);
            if (!res.isValid) newErrors.pr_ifsc_code = res.message;
        }
        if (formData.bankDetails.pr_upi_number) {
            const res = validateUPI(formData.bankDetails.pr_upi_number);
            if (!res.isValid) newErrors.pr_upi_number = res.message;
        }

        const cityRes = validateAlphabetic(formData.pr_city, 'City');
        if (!cityRes.isValid) newErrors.pr_city = cityRes.message;

        const distRes = validateAlphabetic(formData.pr_district, 'District');
        if (!distRes.isValid) newErrors.pr_district = distRes.message;

        const stateRes = validateAlphabetic(formData.pr_state, 'State');
        if (!stateRes.isValid) newErrors.pr_state = stateRes.message;

        const countryRes = validateAlphabetic(formData.pr_country, 'Country');
        if (!countryRes.isValid) newErrors.pr_country = countryRes.message;

        if (formData.pr_incorporation_date) {
            const dateRes = validatePastDate(formData.pr_incorporation_date, 'Incorporation Date');
            if (!dateRes.isValid) newErrors.pr_incorporation_date = dateRes.message;
        }

        setErrors(newErrors);
        return { isValid: Object.keys(newErrors).length === 0, errors: newErrors };
    };

    const handleLogoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) {
            if (file.size > 2 * 1024 * 1024) {
                showAlert('File size exceeds 2MB limit', 'error');
                return;
            }

            const reader = new FileReader();
            reader.onloadend = () => {
                const base64String = reader.result as string;
                setLogoPreview(base64String);
                setFormData(prev => ({ ...prev, pr_logo_url: base64String }));
            };
            reader.readAsDataURL(file);
        }
    };

    const startCamera = async () => {
        try {
            if (navigator?.mediaDevices?.enumerateDevices) {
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

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        const validation = validateForm();
        if (!validation.isValid) {
            const errorMessages = Object.values(validation.errors).join('\n• ');
            await showAlert(`Please fix the following errors before submitting:\n\n• ${errorMessages}`, 'error');
            return;
        }

        setSaving(true);

        try {
            const response = await authenticatedFetch(`/api/company/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(formData),
            });

            const result = await response.json();

            if (result.success) {
                if (formData.pr_logo_url) {
                    try {
                        localStorage.setItem('company_logo', formData.pr_logo_url);
                    } catch {}
                }
                const savedBiz = localStorage.getItem('selectedBusiness');
                if (savedBiz) {
                    try {
                        const parsed = JSON.parse(savedBiz);
                        if (Number(parsed.id || parsed.pr_company_id) === Number(id)) {
                            const updatedBiz = {
                                ...parsed,
                                pr_company_name: formData.pr_company_name,
                                pr_company_code: formData.pr_company_code,
                                pr_logo_url: formData.pr_logo_url
                            };
                            localStorage.setItem('selectedBusiness', JSON.stringify(updatedBiz));
                            localStorage.setItem('sidebar-company-info', JSON.stringify(updatedBiz));
                            window.dispatchEvent(new CustomEvent('company-switched', { detail: updatedBiz }));
                        }
                    } catch { }
                }
                window.dispatchEvent(new Event('storage'));
                await showAlert('Company updated successfully!', 'success');
                router.push('/company');
            } else {
                await showAlert('Error: ' + result.message, 'error');
            }
        } catch (error) {
            await showAlert('Failed to update company', 'error');
            console.error(error);
        } finally {
            setSaving(false);
        }
    };

    if (loading) {
        return (
            <div className="fixed inset-0 z-40 flex flex-col items-center justify-center bg-white/80" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
                <div className="w-8 h-8 border-3 border-gray-200 border-t-gray-800 rounded-full animate-spin"></div>
                <p className="mt-2 text-xs font-medium text-gray-600 animate-pulse">Loading company details...</p>
            </div>
        );
    }

    if (!hasPermission('COMPANY', 'edit')) {
        return (
            <div className="min-h-full p-3 flex items-center justify-center bg-white" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
                <div className="max-w-md w-full text-center">
                    <div className="bg-white p-4 rounded border border-gray-300 shadow-sm">
                        <div className="w-10 h-10 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-2">
                            <svg className="w-6 h-6 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
                        </div>
                        <h2 className="text-lg font-bold text-gray-900 mb-1">Access Denied</h2>
                        <p className="text-xs text-gray-600 mb-3">You do not have permission to edit companies.</p>
                        <button onClick={() => router.push('/company')} className="px-3.5 py-1.5 bg-gray-800 hover:bg-gray-900 text-white text-xs font-semibold rounded shadow transition-colors">
                            Go Back
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="p-4 sm:p-5 max-w-7xl mx-auto pb-28 bg-white [&_*]:![font-family:'Times_New_Roman',Times,serif]" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
            <form onSubmit={handleSubmit} noValidate>
                {/* Top Title & Header Actions Bar */}
                <div className="flex flex-row justify-between items-center mb-5 gap-2">
                    <h1 className="text-xl sm:text-2xl font-extrabold text-gray-900 tracking-tight">Edit Company</h1>
                    <div className="flex items-center gap-2">
                        <span className="px-2.5 py-1 rounded text-xs font-bold uppercase tracking-wider bg-amber-100 text-amber-900 border border-amber-300">
                            ● Editing Profile
                        </span>
                    </div>
                </div>

                {/* Main Company Header Card / Logo Section */}
                <div className="bg-white border border-gray-300 shadow-sm overflow-hidden mb-8 rounded-lg">
                    <div className="p-3 sm:p-4 flex items-center gap-4">
                        <div className="h-14 w-14 border border-gray-300 rounded-lg flex items-center justify-center p-1 bg-gray-50 flex-shrink-0 relative group">
                            {logoPreview ? (
                                <img src={logoPreview} alt="Logo Preview" className="max-h-full max-w-full object-contain" />
                            ) : (
                                <Building2 className="w-7 h-7 text-gray-400" />
                            )}
                            {logoPreview && (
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
                                    {formData.pr_company_name || 'Company Name'}
                                </h2>
                                {formData.pr_company_code && (
                                    <span className="px-2 py-0.5 bg-gray-100 border border-gray-300 text-gray-800 text-xs font-bold rounded">
                                        CODE: {formData.pr_company_code.toUpperCase()}
                                    </span>
                                )}
                            </div>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => document.getElementById('logo-upload')?.click()}
                                    className="px-3 py-1 bg-white border border-gray-300 text-gray-800 rounded text-xs font-semibold shadow-sm hover:bg-gray-50 transition-colors"
                                >
                                    Change Logo
                                </button>
                                <button
                                    type="button"
                                    onClick={startCamera}
                                    className="px-3 py-1 bg-white border border-gray-300 text-gray-800 rounded text-xs font-semibold shadow-sm hover:bg-gray-50 transition-colors"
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
                        </div>
                    </div>
                </div>

                {/* Section Cards */}
                <div>
                    {/* SECTION 1: BASIC INFORMATION & ADDRESS */}
                    <div className="bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg">
                        <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                            <Building2 className="w-4 h-4 text-gray-800" />
                            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">Basic Information & Address</h3>
                        </div>
                        <div className="p-3.5">
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Company Code <span className="text-red-500">*</span></label>
                                    <input
                                        type="text"
                                        name="pr_company_code"
                                        value={formData.pr_company_code}
                                        onChange={handleChange}
                                        required
                                        placeholder="e.g., CELERIS"
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none uppercase shadow-sm ${errors.pr_company_code ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_company_code && <p className="text-red-500 text-xs mt-0.5">{errors.pr_company_code}</p>}
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Company Name <span className="text-red-500">*</span></label>
                                    <input
                                        type="text"
                                        name="pr_company_name"
                                        value={formData.pr_company_name}
                                        onChange={handleChange}
                                        required
                                        placeholder="Celeris"
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_company_name ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_company_name && <p className="text-red-500 text-xs mt-0.5">{errors.pr_company_name}</p>}
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Website</label>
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
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Incorporation Date</label>
                                    <input
                                        type="date"
                                        name="pr_incorporation_date"
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={formData.pr_incorporation_date}
                                        onChange={handleChange}
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_incorporation_date ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_incorporation_date && <p className="text-red-500 text-xs mt-0.5">{errors.pr_incorporation_date}</p>}
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Salary Calculation Basis <span className="text-red-500">*</span></label>
                                    <select
                                        name="pr_salary_calculation_basis"
                                        value={formData.pr_salary_calculation_basis}
                                        onChange={handleChange}
                                        required
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_salary_calculation_basis ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    >
                                        <option value="">-- Select Calculation Basis --</option>
                                        <option value="calendar_days">Calendar Days of the Month</option>
                                        <option value="working_days">Working Days per Month</option>
                                    </select>
                                    {errors.pr_salary_calculation_basis && <p className="text-red-500 text-xs mt-0.5">{errors.pr_salary_calculation_basis}</p>}
                                </div>
                                {formData.pr_salary_calculation_basis === 'working_days' && (
                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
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
                                        {errors.pr_working_days_per_month && <p className="text-red-500 text-xs mt-0.5">{errors.pr_working_days_per_month}</p>}
                                    </div>
                                )}
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Payslip Format</label>
                                    <select
                                        name="pr_payslip_format"
                                        value={formData.pr_payslip_format}
                                        onChange={handleChange}
                                        className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                    >
                                        <option value="">-- Select Payslip Format (Optional) --</option>
                                        <option value="1">Format 1 (Standard Half-Page)</option>
                                        <option value="2">Format 2 (Alternative Full-Page)</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Net Payable Rounding</label>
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
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Full Day Hours <span className="text-red-500">*</span></label>
                                    <input
                                        type="number"
                                        name="pr_full_day_hours"
                                        value={formData.pr_full_day_hours}
                                        onChange={handleChange}
                                        min="0.5"
                                        max="24"
                                        step="0.5"
                                        required
                                        placeholder="8"
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_full_day_hours ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_full_day_hours && <p className="text-red-500 text-xs mt-0.5">{errors.pr_full_day_hours}</p>}
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Address Line 1</label>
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
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Address Line 2</label>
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
                                    <label className="block text-xs font-bold text-gray-800 mb-1">City</label>
                                    <input
                                        type="text"
                                        name="pr_city"
                                        value={formData.pr_city}
                                        onChange={handleChange}
                                        placeholder="City"
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_city ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_city && <p className="text-red-500 text-xs mt-0.5">{errors.pr_city}</p>}
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">District</label>
                                    <input
                                        type="text"
                                        name="pr_district"
                                        value={formData.pr_district}
                                        onChange={handleChange}
                                        placeholder="District"
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_district ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_district && <p className="text-red-500 text-xs mt-0.5">{errors.pr_district}</p>}
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">State</label>
                                    <input
                                        type="text"
                                        name="pr_state"
                                        value={formData.pr_state}
                                        onChange={handleChange}
                                        placeholder="State"
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_state ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_state && <p className="text-red-500 text-xs mt-0.5">{errors.pr_state}</p>}
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Country / Pincode</label>
                                    <div className="flex gap-2">
                                        <input
                                            type="text"
                                            name="pr_country"
                                            value={formData.pr_country}
                                            onChange={handleChange}
                                            placeholder="Country"
                                            className={`w-1/2 px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_country ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                        <input
                                            type="text"
                                            name="pr_pincode"
                                            value={formData.pr_pincode}
                                            onChange={handleChange}
                                            maxLength={6}
                                            placeholder="Pincode"
                                            className={`w-1/2 px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_pincode ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                        />
                                    </div>
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">User Device Access</label>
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

                    {/* SALARY PREPARATION SCHEDULE (Next to Basic Information & Address) */}
                    <SalaryPreparationScheduleCard
                        values={formData}
                        errors={errors}
                        onChange={(patch) => setFormData(prev => ({ ...prev, ...patch }))}
                    />

                    {/* ATTENDANCE SETTINGS */}
                    <CompanyAttendanceSettingsCard
                        values={formData}
                        onChange={(patch) => setFormData(prev => ({ ...prev, ...patch }))}
                    />

                    {/* SECTION 2: TAX & COMPLIANCE DETAILS */}
                    <div className="mt-8 bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg">
                        <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                            <ShieldCheck className="w-4 h-4 text-gray-800" />
                            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">Tax & Compliance Details</h3>
                        </div>
                        <div className="p-3.5">
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Phone Number <span className="text-red-500">*</span></label>
                                    <input
                                        type="tel"
                                        name="pr_phone"
                                        value={formData.pr_phone}
                                        onChange={(e) => {
                                            const val = e.target.value.replace(/\D/g, '').slice(0, 10);
                                            handleChange({ target: { name: 'pr_phone', value: val } } as any);
                                        }}
                                        required
                                        maxLength={10}
                                        placeholder="1234567890"
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_phone ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_phone && <p className="text-red-500 text-xs mt-0.5">{errors.pr_phone}</p>}
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Email Address</label>
                                    <input
                                        type="email"
                                        name="pr_email"
                                        value={formData.pr_email}
                                        onChange={handleChange}
                                        placeholder="name@company.com"
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_email ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_email && <p className="text-red-500 text-xs mt-0.5">{errors.pr_email}</p>}
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">PAN Number</label>
                                    <input
                                        type="text"
                                        name="pr_pan_number"
                                        value={formData.pr_pan_number}
                                        onChange={handleChange}
                                        maxLength={10}
                                        placeholder="AAAAA9999A"
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none uppercase shadow-sm ${errors.pr_pan_number ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_pan_number && <p className="text-red-500 text-xs mt-0.5">{errors.pr_pan_number}</p>}
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">TAN Number</label>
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
                                    <label className="block text-xs font-bold text-gray-800 mb-1">GST Number</label>
                                    <input
                                        type="text"
                                        name="pr_gst_number"
                                        value={formData.pr_gst_number}
                                        onChange={handleChange}
                                        maxLength={15}
                                        placeholder="22AAAAA0000A1Z5"
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none uppercase shadow-sm ${errors.pr_gst_number ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_gst_number && <p className="text-red-500 text-xs mt-0.5">{errors.pr_gst_number}</p>}
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">PF Number</label>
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
                                    <label className="block text-xs font-bold text-gray-800 mb-1">ESI Number</label>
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
                                    <label className="block text-xs font-bold text-gray-800 mb-1">ESI Limit Amount (₹)</label>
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
                                    <label className="block text-xs font-bold text-gray-800 mb-1">ESI Employer Contribution (%)</label>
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

                    {/* SECTION 3: BANKING INFORMATION */}
                    <div className="mt-8 bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg">
                        <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                            <Landmark className="w-4 h-4 text-gray-800" />
                            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">Banking Information</h3>
                        </div>
                        <div className="p-3.5">
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Bank Name</label>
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
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Branch Name</label>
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
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Account Number</label>
                                    <input
                                        type="text"
                                        name="bank_pr_account_number"
                                        value={formData.bankDetails.pr_account_number}
                                        onChange={handleChange}
                                        placeholder="Account Number"
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_account_number ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_account_number && <p className="text-red-500 text-xs mt-0.5">{errors.pr_account_number}</p>}
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">IFSC Code</label>
                                    <input
                                        type="text"
                                        name="bank_pr_ifsc_code"
                                        value={formData.bankDetails.pr_ifsc_code}
                                        onChange={handleChange}
                                        placeholder="SBIN0001234"
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none uppercase shadow-sm ${errors.pr_ifsc_code ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_ifsc_code && <p className="text-red-500 text-xs mt-0.5">{errors.pr_ifsc_code}</p>}
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">UPI Number</label>
                                    <input
                                        type="text"
                                        name="bank_pr_upi_number"
                                        value={formData.bankDetails.pr_upi_number}
                                        onChange={handleChange}
                                        placeholder="9876543210@upi"
                                        className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${errors.pr_upi_number ? 'border-red-500 bg-red-50/30' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_upi_number && <p className="text-red-500 text-xs mt-0.5">{errors.pr_upi_number}</p>}
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Branch Code</label>
                                    <input
                                        type="text"
                                        name="bank_pr_branch_code"
                                        value={formData.bankDetails.pr_branch_code || ''}
                                        onChange={handleChange}
                                        placeholder="Branch Code"
                                        className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Recipient Designation</label>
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
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Recipient Bank Name</label>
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
                                    <label className="block text-xs font-bold text-gray-800 mb-1">Recipient Branch Name</label>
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
                                <label className="block text-xs font-bold text-gray-800 mb-2">Format (Bank &amp; Report Exports)</label>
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
                        </div>
                    </div>
                </div>

                {/* BOTTOM SAVE & CANCEL ACTION BAR */}
                <div className="mt-6 pt-4 border-t border-gray-200 flex justify-end items-center gap-2">
                    <button
                        type="button"
                        onClick={() => router.push('/company')}
                        className="px-4 py-1.5 bg-white border border-gray-300 text-gray-800 hover:bg-gray-50 text-xs font-semibold rounded shadow-sm transition-colors text-center"
                    >
                        Cancel
                    </button>
                    <button
                        type="submit"
                        disabled={saving}
                        className="px-5 py-1.5 bg-gray-800 hover:bg-gray-900 text-white text-xs font-semibold rounded shadow transition-colors disabled:opacity-50 flex items-center justify-center gap-1.5"
                    >
                        {saving ? 'Updating...' : 'Save Changes'}
                    </button>
                </div>
            </form>

            {/* Camera Modal */}
            {showCamera && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
                    <div className="bg-white rounded shadow-xl w-full max-w-md overflow-hidden border border-gray-300">
                        <div className="p-2.5 border-b border-gray-300 flex justify-between items-center bg-gray-100">
                            <h3 className="text-xs font-bold text-gray-800 uppercase tracking-wider">Capture Company Logo</h3>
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
                                className="flex-1 bg-gray-800 hover:bg-gray-900 text-white py-1.5 text-xs font-semibold rounded shadow transition-colors flex items-center justify-center gap-1.5"
                            >
                                <Camera size={14} />
                                Capture Photo
                            </button>
                            <button
                                type="button"
                                onClick={stopCamera}
                                className="px-3 py-1.5 border border-gray-300 bg-white text-gray-800 text-xs font-semibold rounded shadow-sm hover:bg-gray-50 transition-colors"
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
