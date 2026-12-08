"use client";

import React, { useEffect, useState, useRef } from "react";
import { useParams, useRouter } from "next/navigation";
import { capitalizeWords } from "@/lib/validations";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { fetchWithCache, getCachedData, clearApiCache, subscribeApiCache } from "@/lib/apiCache";
import { EmployeeBottomActionBar } from "@/components/EmployeeBottomActionBar";
import { getEmployeeDisplayName } from "@/lib/utils/employeeFilter";
import {
  User,
  Building2,
  Briefcase,
  Calendar,
  CreditCard,
  FileText,
  GraduationCap,
  MapPin,
  Clock,
  ShieldCheck,
  Edit,
  Phone,
  Mail,
  ChevronLeft,
  AlertCircle,
  ExternalLink,
  History,
  X,
  Trash2,
  Camera,
  ScanFace
} from "lucide-react";

/* Reusable Display Box Field (Identical to Company Details view fields) */
function DisplayField({ label, value, uppercase = false }: { label: string; value: string | number | null | undefined; uppercase?: boolean }) {
  return (
    <div>
      <label className="block text-xs font-bold text-gray-800 mb-1">{label}</label>
      <div className={`w-full px-3 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-gray-50/80 font-semibold min-h-[34px] flex items-center shadow-sm ${uppercase ? 'uppercase' : ''}`}>
        {value !== undefined && value !== null && value !== '' ? String(value) : "-"}
      </div>
    </div>
  );
}

export default function EmployeeDetailPage() {
  const params = useParams();
  const id = params?.id as string;
  const router = useRouter();
  const { hasPermission } = usePermissions();

  const cachedEmployee = id ? getCachedData(`/api/employee/${id}`) : null;
  const [data, setData] = useState<any>(() => cachedEmployee?.data || null);
  const [loading, setLoading] = useState<boolean>(() => !cachedEmployee?.data);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'steps' | 'scroll'>('steps');
  const [currentStep, setCurrentStep] = useState(0);
  const isClickScrolling = useRef(false);

  const [faceTemplates, setFaceTemplates] = useState<any[]>([]);
  const [isDeletingFace, setIsDeletingFace] = useState(false);
  const [showDeleteFaceModal, setShowDeleteFaceModal] = useState(false);
  const [targetDeleteTemplateId, setTargetDeleteTemplateId] = useState<string | null>(null);

  const steps = [
    'Personal Info',
    'Address',
    'Qualifications',
    'Experience',
    'Documents',
    'Bank Details',
    'Leave Entitlements',
    'Salary Details',
    'Transfer & History',
    'Add Permission',
    'Leave Application',
    'Face Templates'
  ];

  useEffect(() => {
    // 1. Center active step pill tab
    const pill = document.getElementById(`step-pill-view-${currentStep}`);
    if (pill) {
      pill.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }

    // 2. Reset scroll to top in steps wizard mode, or scroll to section in scroll mode
    if (viewMode === 'steps') {
      const mainContainer = document.getElementById('main-content') || document.querySelector('.overflow-y-auto');
      if (mainContainer) {
        mainContainer.scrollTo({ top: 0, behavior: 'smooth' });
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (isClickScrolling.current) {
      const elem = document.getElementById(`view-step-${currentStep}`);
      if (elem) {
        let parent = elem.parentElement;
        while (parent) {
          const style = window.getComputedStyle(parent);
          const isScrollable = (style.overflowY === 'auto' || style.overflowY === 'scroll') && parent.scrollHeight > parent.clientHeight;
          if (isScrollable) {
            const topOffset = 105;
            const elementTop = elem.getBoundingClientRect().top;
            const parentTop = parent.getBoundingClientRect().top;
            parent.scrollTo({
              top: parent.scrollTop + (elementTop - parentTop) - topOffset,
              behavior: 'smooth'
            });
            break;
          }
          parent = parent.parentElement;
        }

        const yOffset = -105;
        const y = elem.getBoundingClientRect().top + window.pageYOffset + yOffset;
        window.scrollTo({ top: y, behavior: 'smooth' });
      }
      setTimeout(() => {
        isClickScrolling.current = false;
      }, 600);
    }
  }, [currentStep, viewMode]);

  // Scroll spy: Update active step pill when scrolling manually
  useEffect(() => {
    if (viewMode !== 'scroll') return;

    const handleScroll = () => {
      if (isClickScrolling.current) return;
      const sectionIds = ['view-step-0', 'view-step-1', 'view-step-2', 'view-step-3', 'view-step-4', 'view-step-5', 'view-step-6', 'view-step-7', 'view-step-8', 'view-step-9', 'view-step-10', 'view-step-11', 'view-step-12'];

      for (let i = sectionIds.length - 1; i >= 0; i--) {
        const elem = document.getElementById(sectionIds[i]);
        if (elem) {
          const elemTop = elem.getBoundingClientRect().top;
          if (elemTop <= 160) {
            setCurrentStep(i);
            break;
          }
        }
      }
    };

    const container = document.querySelector('.overflow-y-auto') || window;
    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => container.removeEventListener('scroll', handleScroll);
  }, [viewMode]);

  const fetchFaceTemplates = (empId: string) => {
    authenticatedFetch(`/api/face-templates?employee_id=${empId}`)
      .then((res) => res.json())
      .then((res) => {
        if (res.data) {
          setFaceTemplates(res.data);
        }
      })
      .catch((err) => console.error("Error fetching face templates:", err));
  };

  useEffect(() => {
    if (!id) return;
    const url = `/api/employee/${id}`;
    let active = true;

    const applyEmployeeResponse = (res: any) => {
      if (!active || !res?.data) return;
      setData(res.data);
      if (res.data.faceTemplates) {
        setFaceTemplates(res.data.faceTemplates);
      } else {
        fetchFaceTemplates(id);
      }
      setLoading(false);
    };

    const cached = getCachedData(url);
    if (cached?.data) {
      applyEmployeeResponse(cached);
    }

    fetchWithCache(url, true)
      .then((res) => {
        applyEmployeeResponse(res);
        if (active) setLoading(false);
      })
      .catch((err) => {
        console.error("Error fetching employee details:", err);
        if (active) setLoading(false);
      });

    const unsub = subscribeApiCache(url, (event) => {
      if (!active) return;
      if (event.type === 'update' && event.url === url) {
        applyEmployeeResponse(event.data);
      } else if (event.type === 'invalidate') {
        fetchWithCache(url, true).then(applyEmployeeResponse).catch(() => {});
      }
    });

    const handleFocus = () => {
      if (!document.hidden) {
        fetchWithCache(url, true).then(applyEmployeeResponse).catch(() => {});
      }
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);

    return () => {
      active = false;
      unsub();
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
    };
  }, [id]);

  const handleDeleteFaceTemplates = async (singleTemplateId?: string) => {
    setIsDeletingFace(true);
    try {
      const empIdOrPrId = data?.employee?.pr_employee_id || id;
      const url = singleTemplateId
        ? `/api/face-templates?template_id=${encodeURIComponent(singleTemplateId)}`
        : `/api/face-templates?employee_id=${encodeURIComponent(empIdOrPrId)}`;

      const res = await authenticatedFetch(url, { method: 'DELETE' });
      const result = await res.json();

      if (res.ok && result.success) {
        clearApiCache('/api/employee');
        if (singleTemplateId) {
          setFaceTemplates(prev => prev.filter(t => t.template_id !== singleTemplateId));
        } else {
          setFaceTemplates([]);
        }
      } else {
        alert(result.message || "Failed to delete face templates");
      }
    } catch (err: any) {
      console.error("Error deleting face templates:", err);
      alert("Error deleting face templates");
    } finally {
      setIsDeletingFace(false);
      setShowDeleteFaceModal(false);
      setTargetDeleteTemplateId(null);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen w-full bg-white">
        <div className="w-8 h-8 border-3 border-gray-200 border-t-gray-800 rounded-full animate-spin"></div>
        <p className="mt-2 text-xs font-medium text-gray-600 animate-pulse">Loading employee profile...</p>
      </div>
    );
  }

  if (!data || !data.employee) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-white p-6">
        <div className="bg-white rounded border border-gray-300 shadow-sm p-6 max-w-md text-center">
          <AlertCircle className="w-10 h-10 text-red-600 mx-auto mb-2" />
          <h2 className="text-lg font-bold text-gray-900 mb-1">Employee Not Found</h2>
          <p className="text-xs text-gray-600 mb-4">No employee data found for the specified ID.</p>
          <button
            onClick={() => router.push('/import?module=employee')}
            className="px-3.5 py-1.5 bg-gray-800 text-white rounded text-xs font-semibold hover:bg-gray-900 transition-colors inline-flex items-center gap-1"
          >
            <ChevronLeft size={15} /> Back to Employee List
          </button>
        </div>
      </div>
    );
  }

  const {
    employee,
    address = [],
    qualifications = [],
    experiences = [],
    documents = [],
    bankDetails,
    leaveEntitlements = [],
    leaveHistory = [],
    permissionHistory = [],
    salaryStructure = null
  } = data;

  const effectiveSalary = salaryStructure || employee;

  const formatDate = (dateStr: string | null | undefined) => {
    if (!dateStr) return "-";
    const cleanDate = dateStr.split("T")[0];
    const parts = cleanDate.split("-");
    if (parts.length === 3) {
      const [y, m, d] = parts;
      return `${d}-${m}-${y}`;
    }
    return dateStr;
  };

  const handleViewDocument = (filePath: string) => {
    if (!filePath) return;
    if (filePath.startsWith("data:")) {
      const parts = filePath.split(";base64,");
      const contentType = parts[0].split(":")[1];
      const raw = window.atob(parts[1]);
      const rawLength = raw.length;
      const uInt8Array = new Uint8Array(rawLength);

      for (let i = 0; i < rawLength; ++i) {
        uInt8Array[i] = raw.charCodeAt(i);
      }

      const blob = new Blob([uInt8Array], { type: contentType });
      const blobUrl = URL.createObjectURL(blob);
      window.open(blobUrl, "_blank");
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    } else {
      window.open(filePath.startsWith("http") ? filePath : `/${filePath}`, "_blank");
    }
  };

  if (!hasPermission('EMPLOYEE', 'view')) {
    return (
      <div className="min-h-full p-6 flex items-center justify-center bg-white">
        <div className="max-w-md w-full bg-white p-6 rounded border border-gray-300 shadow-sm text-center">
          <h2 className="text-lg font-bold text-gray-900 mb-1">Access Denied</h2>
          <p className="text-sm text-gray-600">You don&apos;t have permission to view Employee Details.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full p-3 sm:p-4 pb-24 bg-white min-h-full">
      {/* Top Title & Header Actions Bar */}
      <div className="sticky top-0 z-40 bg-white/95 backdrop-blur-md py-2 px-1 mb-4 flex flex-row justify-between items-center border-b border-gray-200 gap-2">
        <h1 className="text-xl sm:text-2xl font-extrabold text-gray-900 tracking-tight flex items-center gap-2">
          <button
            onClick={() => router.push('/import?module=employee')}
            className="p-1 rounded text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors"
            title="Back to List"
          >
            <ChevronLeft size={20} />
          </button>
          Employee Details
        </h1>
        <div className="flex items-center gap-2">
          {/* Display View Toggle */}
          <div className="flex items-center bg-gray-100 p-0.5 rounded border border-gray-300 mr-1">
            <button
              type="button"
              onClick={() => setViewMode('steps')}
              className={`px-2.5 py-1 text-xs font-bold rounded transition-all ${viewMode === 'steps'
                ? 'bg-purple-600 text-white shadow-sm'
                : 'text-gray-600 hover:text-gray-900'
                }`}
            >
              Steps Wizard
            </button>
            <button
              type="button"
              onClick={() => setViewMode('scroll')}
              className={`px-2.5 py-1 text-xs font-bold rounded transition-all ${viewMode === 'scroll'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'text-gray-600 hover:text-gray-900'
                }`}
            >
              Full Page Scroll
            </button>
          </div>
          <span
            className={`px-2.5 py-1 rounded text-xs font-bold uppercase tracking-wider ${employee.pr_employment_status === "ACTIVE" || (!employee.pr_employment_status && employee.pr_is_active === 1)
              ? "bg-emerald-100 text-emerald-900 border border-emerald-300"
              : employee.pr_employment_status === "TERMINATED"
                ? "bg-red-100 text-red-900 border border-red-300"
                : employee.pr_employment_status === "RELIEVED"
                  ? "bg-amber-100 text-amber-900 border border-amber-300"
                  : "bg-gray-100 text-gray-800 border border-gray-300"
              }`}
          >
            ● {employee.pr_employment_status || (employee.pr_is_active === 1 ? "ACTIVE" : "INACTIVE")}
          </span>
          {hasPermission('EMPLOYEE', 'edit') && (
            <button
              type="button"
              onClick={() => router.push(`/employee/edit/${id}`)}
              onMouseEnter={() => {
                router.prefetch(`/employee/edit/${id}`);
              }}
              className="px-3.5 py-1.5 bg-gray-800 hover:bg-gray-900 text-white text-xs sm:text-sm font-semibold rounded shadow transition-colors flex items-center gap-1.5"
            >
              <Edit size={15} /> Edit Employee
            </button>
          )}
        </div>
      </div>

      {/* Header Banner Card */}
      <div className="bg-white border border-gray-300 shadow-sm rounded-lg p-3.5 mb-5 flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div
            onClick={() => employee.pr_photo && setPreviewImage(employee.pr_photo)}
            className={`w-16 h-16 rounded-lg bg-white border border-gray-300 p-0.5 flex items-center justify-center font-bold text-gray-800 overflow-hidden text-base flex-shrink-0 shadow-sm ${employee.pr_photo ? 'cursor-pointer hover:opacity-90 hover:scale-105 transition-all' : ''
              }`}
            title={employee.pr_photo ? "Click to view full photo preview" : ""}
          >
            {employee.pr_photo ? (
              <img
                src={employee.pr_photo}
                alt={`${employee.pr_first_name} ${employee.pr_last_name}`}
                className="w-full h-full object-contain rounded"
              />
            ) : (
              <img
                src="/default-avatar.png"
                alt="Default Avatar"
                className="w-full h-full object-contain"
              />
            )}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base sm:text-lg font-bold text-gray-900">
                {employee.pr_first_name} {employee.pr_middle_name ? `${employee.pr_middle_name} ` : ''}{employee.pr_last_name}
              </h2>
              <span className="px-2 py-0.5 bg-gray-100 border border-gray-300 text-gray-800 text-xs font-bold rounded">
                ID: {employee.pr_employee_id}
              </span>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-600 font-medium mt-1">
              {employee.pr_email && (
                <div className="flex items-center gap-1">
                  <Mail className="w-3.5 h-3.5 text-gray-500" />
                  <span>{employee.pr_email}</span>
                </div>
              )}
              {employee.pr_phone && (
                <div className="flex items-center gap-1">
                  <Phone className="w-3.5 h-3.5 text-gray-500" />
                  <span>{employee.pr_phone}</span>
                </div>
              )}
              {employee.pr_department_name && (
                <div className="flex items-center gap-1">
                  <Building2 className="w-3.5 h-3.5 text-gray-500" />
                  <span>{employee.pr_department_name}</span>
                </div>
              )}
              {employee.pr_subcategory_name && (
                <div className="flex items-center gap-1">
                  <Building2 className="w-3.5 h-3.5 text-gray-500" />
                  <span>{employee.pr_subcategory_name}</span>
                </div>
              )}
              {employee.pr_designation_name && (
                <div className="flex items-center gap-1">
                  <Briefcase className="w-3.5 h-3.5 text-gray-500" />
                  <span>{employee.pr_designation_name}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Sticky Slim Stepper Bar */}
      <div className="bg-white border border-gray-300 shadow-sm rounded-lg p-2.5 mb-5 sticky top-[48px] z-30 flex items-center justify-between gap-3">
        {/* 12 Spacious Step Pills Bar */}
        <div className="flex items-center gap-2.5 overflow-x-auto pb-0.5 pt-0.5 no-scrollbar scroll-smooth flex-1">
          {steps.map((step, index) => (
            <button
              key={index}
              id={`step-pill-view-${index}`}
              type="button"
              onClick={() => {
                isClickScrolling.current = true;
                setCurrentStep(index);
              }}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-full transition-all flex-shrink-0 text-xs font-bold border shadow-2xs ${index === currentStep
                ? 'bg-purple-600 text-white border-purple-600 shadow-sm ring-2 ring-purple-200'
                : index < currentStep
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100 font-bold'
                  : 'bg-gray-50 text-gray-700 border-gray-300 hover:bg-gray-100'
                }`}
            >
              <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${index === currentStep
                ? 'bg-white text-purple-700'
                : index < currentStep
                  ? 'bg-emerald-600 text-white'
                  : 'bg-gray-200 text-gray-700'
                }`}>
                {index < currentStep ? '✓' : index + 1}
              </span>
              <span className="whitespace-nowrap uppercase tracking-tight text-[11px]">
                {step}
              </span>
            </button>
          ))}
        </div>

        {viewMode === 'steps' && (
          <div className="flex items-center gap-1.5 flex-shrink-0 border-l border-gray-200 pl-3">
            <button
              type="button"
              disabled={currentStep === 0}
              onClick={() => {
                isClickScrolling.current = true;
                setCurrentStep(prev => Math.max(0, prev - 1));
              }}
              className="px-2.5 py-1 bg-white border border-gray-300 hover:bg-gray-50 disabled:opacity-40 text-gray-800 rounded text-xs font-bold transition-all flex items-center gap-1"
            >
              ← Prev
            </button>
            <span className="text-xs font-bold text-gray-700 bg-purple-50 px-2 py-1 rounded border border-purple-200 whitespace-nowrap">
              {currentStep + 1}/{steps.length}
            </span>
            <button
              type="button"
              disabled={currentStep === steps.length - 1}
              onClick={() => {
                isClickScrolling.current = true;
                setCurrentStep(prev => Math.min(steps.length - 1, prev + 1));
              }}
              className="px-2.5 py-1 bg-purple-600 hover:bg-purple-700 text-white disabled:opacity-40 rounded text-xs font-bold transition-all flex items-center gap-1 shadow-xs"
            >
              Next →
            </button>
          </div>
        )}
      </div>

      {/* ALL SECTIONS WITH DYNAMIC VIEW MODE */}
      <div className={`space-y-6 ${viewMode === 'scroll' ? 'pb-[500px]' : 'pb-4'}`}>

        {/* SECTION 1: Personal Info */}
        <div id="view-step-0" className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 0 ? 'hidden' : ''}`}>
          <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
            <User className="w-4 h-4 text-gray-800" />
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">1. Personal Information</h3>
          </div>
          <div className="p-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
              <DisplayField label="Employee ID" value={employee.pr_employee_id} />
              <DisplayField label="First Name" value={employee.pr_first_name} />
              <DisplayField label="Middle Name" value={employee.pr_middle_name} />
              <DisplayField label="Last Name" value={employee.pr_last_name} />
              <DisplayField label="Gender" value={employee.pr_gender} />
              <DisplayField label="Date of Birth" value={formatDate(employee.pr_dob)} />
              <DisplayField label="Blood Group" value={employee.pr_blood_group} />
              <DisplayField label="Email Address" value={employee.pr_email} />
              <DisplayField label="PAN Number" value={employee.pr_pan_number} uppercase />
              <DisplayField label="Phone Number" value={employee.pr_phone} />
              <DisplayField label="Emergency Contact" value={employee.pr_emergency_contact} />
              <DisplayField label="Department" value={employee.pr_department_name} />
              <DisplayField label="Sub Department" value={employee.pr_subcategory_name} />
              <DisplayField label="Designation" value={employee.pr_designation_name} />
              <DisplayField label="Reporting To" value={employee.pr_reporting_to_name || (employee.pr_reporting_to ? `ID: ${employee.pr_reporting_to}` : '-')} />
              <DisplayField label="Employee Type" value={employee.pr_employee_type} />
              <DisplayField label="Salary Type" value={effectiveSalary?.pr_salary_type || employee.pr_salary_type || '-'} />
              <DisplayField label="Date of Joining" value={formatDate(employee.pr_date_of_joining)} />
              <DisplayField label="Shift Name" value={employee.pr_shift_name} />
              <DisplayField label="OT" value={(employee.pr_ot_applicable || 'NO').toUpperCase() === 'YES' ? 'Yes' : 'No'} />
              <DisplayField label="Employment Status" value={employee.pr_employment_status === 'INACTIVE' ? 'RELIEVED' : (employee.pr_employment_status || (employee.pr_is_active === 1 ? 'ACTIVE' : 'RELIEVED'))} uppercase />
              {['INACTIVE', 'TERMINATED', 'RELIEVED'].includes(employee.pr_employment_status) && (
                <DisplayField
                  label={employee.pr_employment_status === 'TERMINATED' ? "Termination Date" : "Relieving Date"}
                  value={formatDate(employee.pr_date_of_releaving)}
                />
              )}
              {employee.pr_reason_for_leaving && (
                <DisplayField
                  label={employee.pr_employment_status === 'TERMINATED' ? "Termination Reason" : "Reason for Leaving"}
                  value={employee.pr_reason_for_leaving}
                />
              )}
            </div>
          </div>
        </div>

        {/* SECTION 2: Address */}
        <div id="view-step-1" className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 1 ? 'hidden' : ''}`}>
          <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
            <MapPin className="w-4 h-4 text-gray-800" />
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">2. Address Information</h3>
          </div>
          <div className="p-3.5">
            {address.length === 0 ? (
              <div className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
                <div className="text-xs font-bold uppercase tracking-wider text-gray-800 mb-3 flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-gray-400"></span>
                  PERMANENT ADDRESS
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                  <DisplayField label="Address Type" value="PERMANENT" uppercase />
                  <DisplayField label="Address Line 1" value="-" />
                  <DisplayField label="Address Line 2" value="-" />
                  <DisplayField label="City" value="-" />
                  <DisplayField label="District" value="-" />
                  <DisplayField label="State" value="-" />
                  <DisplayField label="Country" value="-" />
                  <DisplayField label="Pincode" value="-" />
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {address.map((addr: any, index: number) => (
                  <div key={addr.pr_address_id || index} className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
                    <div className="text-xs font-bold uppercase tracking-wider text-gray-800 mb-3 flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-gray-800"></span>
                      {addr.pr_address_type || 'Address'} Details
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                      <DisplayField label="Address Type" value={addr.pr_address_type} uppercase />
                      <DisplayField label="Address Line 1" value={capitalizeWords(addr.pr_address_line1 || '')} />
                      <DisplayField label="Address Line 2" value={capitalizeWords(addr.pr_address_line2 || '')} />
                      <DisplayField label="City" value={capitalizeWords(addr.pr_city || '')} />
                      <DisplayField label="District" value={capitalizeWords(addr.pr_district || '')} />
                      <DisplayField label="State" value={capitalizeWords(addr.pr_state || '')} />
                      <DisplayField label="Country" value={capitalizeWords(addr.pr_country || '')} />
                      <DisplayField label="Pincode" value={addr.pr_pincode} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* SECTION 3: Qualifications */}
        <div id="view-step-2" className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 2 ? 'hidden' : ''}`}>
          <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
            <GraduationCap className="w-4 h-4 text-gray-800" />
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">3. Educational Qualifications</h3>
          </div>
          <div className="p-3.5">
            {qualifications.length === 0 ? (
              <div className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                  <DisplayField label="Qualification Level" value="-" />
                  <DisplayField label="Degree Name" value="-" />
                  <DisplayField label="Specialization" value="-" />
                  <DisplayField label="Institution Name" value="-" />
                  <DisplayField label="Year of Passing" value="-" />
                  <DisplayField label="Percentage / Score" value="-" />
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {qualifications.map((q: any, index: number) => (
                  <div key={q.pr_qualification_id || index} className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
                    <div className="text-xs font-bold uppercase tracking-wider text-gray-800 mb-3 flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-gray-800"></span>
                      Qualification {index + 1}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                      <DisplayField label="Qualification Level" value={q.pr_qualification_level} />
                      <DisplayField label="Degree Name" value={q.pr_degree_name} />
                      <DisplayField label="Specialization" value={q.pr_specialization} />
                      <DisplayField label="Institution Name" value={q.pr_institution_name} />
                      <DisplayField label="Year of Passing" value={q.pr_year_of_passing} />
                      <DisplayField label="Percentage / Score" value={q.pr_percentage ? `${q.pr_percentage}%` : '-'} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* SECTION 4: Experience */}
        <div id="view-step-3" className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 3 ? 'hidden' : ''}`}>
          <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
            <Clock className="w-4 h-4 text-gray-800" />
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">4. Work Experience</h3>
          </div>
          <div className="p-3.5">
            {experiences.length === 0 ? (
              <div className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                  <DisplayField label="Company Name" value="-" />
                  <DisplayField label="Department" value="-" />
                  <DisplayField label="Designation" value="-" />
                  <DisplayField label="Joining Date" value="-" />
                  <DisplayField label="Exit Date" value="-" />
                  <DisplayField label="Last Drawn Salary" value="-" />
                  <DisplayField label="Experience (Years)" value="-" />
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {experiences.map((e: any, index: number) => (
                  <div key={e.pr_experience_id || index} className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
                    <div className="text-xs font-bold uppercase tracking-wider text-gray-800 mb-3 flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-gray-800"></span>
                      Experience {index + 1}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                      <DisplayField label="Company Name" value={e.pr_company_name} />
                      <DisplayField label="Department" value={e.pr_department} />
                      <DisplayField label="Designation" value={e.pr_designation} />
                      <DisplayField label="Joining Date" value={formatDate(e.pr_joining_date)} />
                      <DisplayField label="Exit Date" value={formatDate(e.pr_exit_date)} />
                      <DisplayField label="Last Drawn Salary" value={e.pr_last_drawn_salary ? `₹.${e.pr_last_drawn_salary}` : '-'} />
                      <DisplayField label="Experience (Years)" value={e.pr_experience_years ? `${e.pr_experience_years} Years` : '-'} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* SECTION 5: Documents */}
        <div id="view-step-4" className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 4 ? 'hidden' : ''}`}>
          <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
            <FileText className="w-4 h-4 text-gray-800" />
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">5. Uploaded Documents</h3>
          </div>
          <div className="p-3.5">
            {documents.length === 0 ? (
              <div className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
                <div className="text-xs font-bold uppercase tracking-wider text-gray-800 mb-3 flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-gray-400"></span>
                  Document 1
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                  <DisplayField label="Document Type" value="-" uppercase />
                  <DisplayField label="Document Number" value="-" />
                  <div>
                    <label className="block text-xs font-bold text-gray-800 mb-1">Document Attachment</label>
                    <div className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded text-gray-500 bg-gray-50/80 font-semibold min-h-[34px] flex items-center shadow-sm italic">
                      No File Uploaded
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {documents.map((d: any, index: number) => (
                  <div key={d.pr_document_id || index} className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
                    <div className="text-xs font-bold uppercase tracking-wider text-gray-800 mb-3 flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-gray-800"></span>
                      Document {index + 1}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                      <DisplayField label="Document Type" value={d.pr_document_type} uppercase />
                      <DisplayField label="Document Number" value={d.pr_document_number || d.pr_document_no || d.pr_number} />
                      <div>
                        <label className="block text-xs font-bold text-gray-800 mb-1">Document Attachment</label>
                        <div className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-gray-50/80 font-semibold min-h-[34px] flex items-center justify-between shadow-sm">
                          <span className="truncate text-xs font-bold text-emerald-800">
                            {d.pr_file_path ? 'Document Uploaded' : 'No File Attached'}
                          </span>
                          {d.pr_file_path && (
                            <button
                              type="button"
                              onClick={() => handleViewDocument(d.pr_file_path)}
                              className="px-2.5 py-1 bg-gray-800 hover:bg-gray-900 text-white rounded text-xs font-semibold shadow-sm transition-colors flex items-center gap-1 flex-shrink-0"
                            >
                              <ExternalLink size={12} /> View File
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* SECTION 6: Bank Details */}
        <div id="view-step-5" className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 5 ? 'hidden' : ''}`}>
          <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
            <CreditCard className="w-4 h-4 text-gray-800" />
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">6. Banking Information</h3>
          </div>
          <div className="p-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5">
              <DisplayField label="Bank Name" value={bankDetails ? capitalizeWords(bankDetails.pr_bank_name || '') : '-'} />
              <DisplayField label="Branch Name" value={bankDetails ? capitalizeWords(bankDetails.pr_branch_name || '') : '-'} />
              <DisplayField label="Account Number" value={bankDetails?.pr_account_number} />
              <DisplayField label="IFSC Code" value={bankDetails?.pr_ifsc_code} uppercase />
              <DisplayField label="UPI Number" value={bankDetails?.pr_upi_number} />
              <DisplayField label="Bank Code" value={bankDetails?.pr_bank_code} />
              <DisplayField label="Account Type" value={bankDetails?.pr_bank_type} />
              <DisplayField label="ESI Number" value={bankDetails?.pr_esi_number} />
              <DisplayField label="PF Number" value={bankDetails?.pr_pf_number} />
              <DisplayField label="PF UAN Number" value={bankDetails?.pr_pf_uan_number} />
            </div>
          </div>
        </div>

        {/* SECTION 7: Leave Entitlements */}
        <div id="view-step-6" className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 6 ? 'hidden' : ''}`}>
          <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
            <Calendar className="w-4 h-4 text-gray-800" />
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">7. Leave Entitlements</h3>
          </div>
          <div className="p-3.5">
            {leaveEntitlements.length === 0 ? (
              <div className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                  <DisplayField label="Leave Name" value="-" />
                  <DisplayField label="Year" value="-" />
                  <DisplayField label="Total Allocated" value="-" />
                  <DisplayField label="Used Days" value="-" />
                  <DisplayField label="Balance Days" value="-" />
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {leaveEntitlements.map((ent: any, index: number) => (
                  <div key={ent.pr_entitlement_id || index} className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                      <DisplayField label="Leave Name" value={ent.pr_leave_name} />
                      <DisplayField label="Year" value={ent.pr_year} />
                      <DisplayField label="Total Allocated" value={ent.pr_total_allocated} />
                      <DisplayField label="Used Days" value={ent.pr_used} />
                      <DisplayField label="Balance Days" value={ent.pr_balance} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* SECTION 8: Salary & Statutory Details */}
        <div id="view-step-7" className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 7 ? 'hidden' : ''}`}>
          <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
            <CreditCard className="w-4 h-4 text-gray-800" />
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">8. Salary & Statutory Details</h3>
          </div>
          <div className="p-3.5 space-y-4">

            {/* Sub-Card 1: Salary Structure */}
            <div className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
              <div className="text-xs font-bold uppercase tracking-wider text-gray-800 mb-3 flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-gray-800"></span>
                Salary Structure & Configuration
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5">
                {(() => {
                  const freq = String(effectiveSalary?.pr_salary_type || employee?.pr_salary_type || effectiveSalary?.emp_salary_type || 'MONTHLY').toUpperCase().trim();
                  if (freq === 'HOURLY') {
                    return (
                      <DisplayField
                        label="Hourly Rate"
                        value={
                          effectiveSalary?.pr_hourly_rate !== null && effectiveSalary?.pr_hourly_rate !== undefined
                            ? `₹.${parseFloat(String(effectiveSalary.pr_hourly_rate)).toLocaleString("en-IN")}`
                            : '-'
                        }
                      />
                    );
                  }
                  if (freq === 'DAILY') {
                    return (
                      <DisplayField
                        label="Daily Rate"
                        value={
                          effectiveSalary?.pr_daily_rate !== null && effectiveSalary?.pr_daily_rate !== undefined
                            ? `₹.${parseFloat(String(effectiveSalary.pr_daily_rate)).toLocaleString("en-IN")}`
                            : '-'
                        }
                      />
                    );
                  }
                  if (freq === 'WEEKLY') {
                    return (
                      <DisplayField
                        label="Weekly Rate"
                        value={
                          effectiveSalary?.pr_weekly_rate !== null && effectiveSalary?.pr_weekly_rate !== undefined
                            ? `₹.${parseFloat(String(effectiveSalary.pr_weekly_rate)).toLocaleString("en-IN")}`
                            : '-'
                        }
                      />
                    );
                  }
                  return (
                    <DisplayField
                      label="Cost to Company (CTC)"
                      value={
                        effectiveSalary?.pr_ctc_monthly || employee?.pr_ctc_monthly
                          ? `₹.${parseFloat(String(effectiveSalary?.pr_ctc_monthly || employee?.pr_ctc_monthly)).toLocaleString("en-IN")}`
                          : (employee?.pr_base_salary ? `₹.${parseFloat(String(employee.pr_base_salary)).toLocaleString("en-IN")}` : "-")
                      }
                    />
                  );
                })()}
                {String(effectiveSalary?.pr_salary_type || employee?.pr_salary_type || effectiveSalary?.emp_salary_type || 'MONTHLY').toUpperCase().trim() !== 'MONTHLY' && (
                  <DisplayField
                    label="Monthly Equivalent (CTC)"
                    value={
                      effectiveSalary?.pr_ctc_monthly || employee?.pr_ctc_monthly
                        ? `₹.${parseFloat(String(effectiveSalary?.pr_ctc_monthly || employee?.pr_ctc_monthly)).toLocaleString("en-IN")}`
                        : '-'
                    }
                  />
                )}
                <DisplayField label="Frequency / Mode" value={effectiveSalary?.pr_salary_type || employee?.pr_salary_type || effectiveSalary?.emp_salary_type || 'MONTHLY'} />
                <DisplayField label="Effective From" value={formatDate(effectiveSalary?.pr_effective_from || effectiveSalary?.pr_salary_effective_from || employee?.pr_salary_effective_from || employee?.pr_effective_from)} />
                <DisplayField label="Effective To" value={formatDate(effectiveSalary?.pr_effective_to || employee?.pr_effective_to)} />
                <DisplayField label="Tax Regime" value={effectiveSalary?.pr_tax_regime || employee?.pr_tax_regime || 'NEW'} />
              </div>
            </div>

            {/* Sub-Card 2: Allowance & Component Breakdown */}
            <div className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
              <div className="text-xs font-bold uppercase tracking-wider text-gray-800 mb-3 flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-gray-800"></span>
                Allowance & Salary Component Breakdown
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                <DisplayField label="Basic Salary %" value={effectiveSalary?.pr_basic_percent !== undefined && effectiveSalary?.pr_basic_percent !== null ? `${effectiveSalary.pr_basic_percent}%` : '40%'} />
                <DisplayField label="HRA %" value={effectiveSalary?.pr_hra_percent !== undefined && effectiveSalary?.pr_hra_percent !== null ? `${effectiveSalary.pr_hra_percent}%` : '20%'} />
                <DisplayField label="Conveyance - LTA %" value={effectiveSalary?.pr_conveyance_percent !== undefined && effectiveSalary?.pr_conveyance_percent !== null ? `${effectiveSalary.pr_conveyance_percent}%` : '5%'} />
                <DisplayField label="Medical / Other Allowance %" value={effectiveSalary?.pr_medical_percent !== undefined && effectiveSalary?.pr_medical_percent !== null ? `${effectiveSalary.pr_medical_percent}%` : (effectiveSalary?.pr_lta_percent !== undefined && effectiveSalary?.pr_lta_percent !== null ? `${effectiveSalary.pr_lta_percent}%` : '5%')} />
                <DisplayField label="Special Allowance %" value={effectiveSalary?.pr_special_allowance_percent !== undefined && effectiveSalary?.pr_special_allowance_percent !== null ? `${effectiveSalary.pr_special_allowance_percent}%` : '0%'} />
              </div>
            </div>

            {/* Sub-Card 3: Statutory & Tax Deductions */}
            <div className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
              <div className="text-xs font-bold uppercase tracking-wider text-gray-800 mb-3 flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-gray-800"></span>
                Statutory & Tax Deductions
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                <DisplayField label="EPF Applicable" value={Boolean(Number(effectiveSalary?.pr_pf_amount) > 0 || Number(effectiveSalary?.pr_pf_percent) > 0 || effectiveSalary?.pr_epf_applicable) ? 'YES' : 'NO'} />
                <DisplayField label="EPF Include Attendance" value={Boolean(effectiveSalary?.pr_pf_include_attendance !== 0) ? 'YES' : 'NO'} />
                <DisplayField label="EPF Amount (Monthly)" value={Number(effectiveSalary?.pr_pf_amount) > 0 ? `₹.${effectiveSalary.pr_pf_amount}` : '₹.0'} />
                <DisplayField label="ESI Applicable" value={Boolean(Number(effectiveSalary?.pr_esi_percent) > 0 || effectiveSalary?.pr_esi_applicable) ? 'YES' : 'NO'} />
                <DisplayField label="ESI Include Attendance" value={Boolean(effectiveSalary?.pr_esi_include_attendance !== 0) ? 'YES' : 'NO'} />
                <DisplayField label="ESI %" value={effectiveSalary?.pr_esi_percent !== undefined && effectiveSalary?.pr_esi_percent !== null ? `${effectiveSalary.pr_esi_percent}%` : '0%'} />
                <DisplayField label="Professional Tax (Monthly)" value={effectiveSalary?.pr_professional_tax !== undefined && effectiveSalary?.pr_professional_tax !== null ? `₹.${effectiveSalary.pr_professional_tax}` : '₹.0'} />
              </div>
            </div>

            {/* Sub-Card 4: Custom Total Hours Salary */}
            <div className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
              <div className="text-xs font-bold uppercase tracking-wider text-gray-800 mb-3 flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-gray-800"></span>
                Total Hours & Half-Day Salary Calculation
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                <DisplayField label="Custom Total Hours Salary" value={employee.pr_enable_custom_hours_salary ? 'YES' : 'NO'} />
                {!!employee.pr_enable_custom_hours_salary && (
                  <>
                    <DisplayField label="Min Work Hours (Threshold)" value={employee.pr_custom_min_work_hours ? `${employee.pr_custom_min_work_hours} Hours` : '1 Hour (Default)'} />
                    <DisplayField label="Incremental Step Interval" value={employee.pr_custom_work_interval_minutes ? `Every ${employee.pr_custom_work_interval_minutes} Mins` : 'Exact Minutes'} />
                    <DisplayField label="Half Day Threshold" value="Auto (50% of Shift / Full Day Hours)" />
                  </>
                )}
              </div>
            </div>

          </div>
        </div>

        {/* SECTION 9: Transfer & History */}
        <div id="view-step-8" className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 8 ? 'hidden' : ''}`}>
          <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
            <History className="w-4 h-4 text-gray-800" />
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">9. Transfer & Job History</h3>
          </div>
          <div className="p-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
              <DisplayField label="Current Department" value={employee.pr_department_name} />
              <DisplayField label="Current Designation" value={employee.pr_designation_name} />
              <DisplayField label="Date of Joining" value={formatDate(employee.pr_date_of_joining)} />
              <DisplayField label="Employment Status" value={employee.pr_employment_status === 'INACTIVE' ? 'RELIEVED' : (employee.pr_employment_status || (employee.pr_is_active === 1 ? 'ACTIVE' : 'RELIEVED'))} uppercase />
              {['INACTIVE', 'TERMINATED', 'RELIEVED'].includes(employee.pr_employment_status) && (
                <DisplayField
                  label={employee.pr_employment_status === 'TERMINATED' ? "Termination Date" : "Relieving Date"}
                  value={formatDate(employee.pr_date_of_releaving)}
                />
              )}
            </div>
          </div>
        </div>

        {/* SECTION 10: Add Permission */}
        <div id="view-step-9" className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 9 ? 'hidden' : ''}`}>
          <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-gray-800" />
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">10. Permission History</h3>
          </div>
          <div className="p-3.5">
            {permissionHistory.length === 0 ? (
              <div className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                  <DisplayField label="Permission Date" value="-" />
                  <DisplayField label="Time Range" value="-" />
                  <DisplayField label="Duration" value="-" />
                  <DisplayField label="Reason" value="-" />
                  <DisplayField label="Status" value="-" />
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {permissionHistory.map((p: any, index: number) => (
                  <div key={p.pr_permission_id || index} className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                      <DisplayField label="Permission Date" value={formatDate(p.pr_date)} />
                      <DisplayField label="Time Range" value={`${p.pr_from_time || '-'} to ${p.pr_to_time || '-'}`} />
                      <DisplayField label="Duration" value={p.pr_duration_minutes ? `${p.pr_duration_minutes} Mins` : '-'} />
                      <DisplayField label="Reason" value={p.pr_reason} />
                      <DisplayField label="Status" value={p.pr_status} uppercase />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* SECTION 11: Leave Application */}
        <div id="view-step-10" className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 10 ? 'hidden' : ''}`}>
          <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
            <Calendar className="w-4 h-4 text-gray-800" />
            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">11. Leave Applications History</h3>
          </div>
          <div className="p-3.5">
            {leaveHistory.length === 0 ? (
              <div className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5">
                  <DisplayField label="Leave Type" value="-" />
                  <DisplayField label="From Date" value="-" />
                  <DisplayField label="To Date" value="-" />
                  <DisplayField label="Total Days" value="-" />
                  <DisplayField label="Leave Duration" value="-" />
                  <DisplayField label="Application Status" value="-" />
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {leaveHistory.map((lh: any, index: number) => (
                  <div key={lh.pr_leave_request_id || index} className="p-3.5 bg-gray-50/50 rounded border border-gray-300 shadow-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5">
                      <DisplayField label="Leave Type" value={lh.pr_leave_name} />
                      <DisplayField label="From Date" value={formatDate(lh.pr_from_date)} />
                      <DisplayField label="To Date" value={formatDate(lh.pr_to_date)} />
                      <DisplayField label="Total Days" value={lh.pr_total_days ? `${lh.pr_total_days} Days` : '-'} />
                      <DisplayField label="Leave Duration" value={lh.pr_leave_duration || 'Full Day'} />
                      <DisplayField label="Application Status" value={lh.pr_status} uppercase />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* SECTION 12: Face Templates & Biometrics */}
        <div id="view-step-11" className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 11 ? 'hidden' : ''}`}>
          <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <ScanFace className="w-4 h-4 text-purple-700" />
              <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">12. Face Templates & Biometric Enrolment</h3>
            </div>
            {faceTemplates.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setTargetDeleteTemplateId(null);
                  setShowDeleteFaceModal(true);
                }}
                className="px-3 py-1 bg-red-600 hover:bg-red-700 text-white rounded text-xs font-bold transition-colors flex items-center gap-1 shadow-xs cursor-pointer"
              >
                <Trash2 size={13} /> Clear / Delete All Face Templates
              </button>
            )}
          </div>

          <div className="p-4 space-y-4">
            {/* Status Summary Card */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
              <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg flex items-center gap-3">
                <div className={`p-2.5 rounded-full ${faceTemplates.length > 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                  <ScanFace className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-[11px] font-bold text-gray-500 uppercase">Enrollment Status</div>
                  <div className={`text-sm font-bold ${faceTemplates.length > 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {faceTemplates.length > 0 ? '✓ Enrolled' : 'Not Enrolled'}
                  </div>
                </div>
              </div>

              <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg flex items-center gap-3">
                <div className="p-2.5 rounded-full bg-blue-100 text-blue-700">
                  <Camera className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-[11px] font-bold text-gray-500 uppercase">Captured Face Poses</div>
                  <div className="text-sm font-bold text-gray-900">
                    {faceTemplates.length} Poses Stored
                  </div>
                </div>
              </div>

              <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg flex items-center gap-3">
                <div className="p-2.5 rounded-full bg-purple-100 text-purple-700">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-[11px] font-bold text-gray-500 uppercase">Model Architecture</div>
                  <div className="text-xs font-bold text-gray-900">
                    {faceTemplates[0]?.model_version || 'ArcFace 512-d'}
                  </div>
                </div>
              </div>

              <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg flex items-center gap-3">
                <div className="p-2.5 rounded-full bg-indigo-100 text-indigo-700">
                  <Clock className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-[11px] font-bold text-gray-500 uppercase">Last Enrolled Date</div>
                  <div className="text-xs font-bold text-gray-900">
                    {faceTemplates[0]?.created_at ? formatDate(faceTemplates[0].created_at) : '-'}
                  </div>
                </div>
              </div>
            </div>

            {/* Face Poses List Table */}
            {faceTemplates.length === 0 ? (
              <div className="p-6 bg-gray-50 border border-dashed border-gray-300 rounded-lg text-center">
                <ScanFace className="w-10 h-10 text-gray-400 mx-auto mb-2" />
                <p className="text-sm font-bold text-gray-700 mb-1">No Face Templates Found</p>
                <p className="text-xs text-gray-500">This employee does not have face templates enrolled in the biometric system yet.</p>
              </div>
            ) : (
              <div className="border border-gray-300 rounded-lg overflow-hidden">
                <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex justify-between items-center">
                  <h4 className="text-xs font-bold text-gray-800 uppercase">Enrolled Face Poses ({faceTemplates.length})</h4>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-gray-50 text-gray-700 uppercase font-bold border-b border-gray-300">
                      <tr>
                        <th className="px-3.5 py-2 border-r border-gray-300">Pose Label</th>
                        <th className="px-3.5 py-2 border-r border-gray-300">Template ID</th>
                        <th className="px-3.5 py-2 border-r border-gray-300 text-center">Quality Score</th>
                        <th className="px-3.5 py-2 border-r border-gray-300">Model Version</th>
                        <th className="px-3.5 py-2 border-r border-gray-300">Captured At</th>
                        <th className="px-3.5 py-2 text-center">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200 font-medium">
                      {faceTemplates.map((ft: any, idx: number) => (
                        <tr key={ft.template_id || idx} className="hover:bg-gray-50">
                          <td className="px-3.5 py-2 border-r border-gray-300 font-bold text-gray-900 uppercase">
                            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200">
                              <Camera size={12} /> {ft.pose_label || `Pose #${idx + 1}`}
                            </span>
                          </td>
                          <td className="px-3.5 py-2 border-r border-gray-300 font-mono text-[11px] text-gray-600">
                            {ft.template_id}
                          </td>
                          <td className="px-3.5 py-2 border-r border-gray-300 text-center font-bold text-gray-800">
                            {ft.quality_score != null ? `${(ft.quality_score * (ft.quality_score <= 1 ? 100 : 1)).toFixed(1)}%` : 'Pass'}
                          </td>
                          <td className="px-3.5 py-2 border-r border-gray-300 text-gray-700">
                            {ft.model_version || 'ArcFace'}
                          </td>
                          <td className="px-3.5 py-2 border-r border-gray-300 text-gray-700">
                            {formatDate(ft.created_at)}
                          </td>
                          <td className="px-3.5 py-2 text-center">
                            <button
                              type="button"
                              onClick={() => {
                                setTargetDeleteTemplateId(ft.template_id);
                                setShowDeleteFaceModal(true);
                              }}
                              className="px-2 py-1 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded text-xs font-bold transition-colors inline-flex items-center gap-1"
                              title="Delete this single pose template"
                            >
                              <Trash2 size={12} /> Delete
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>

      </div>

      {/* Delete Face Confirmation Modal */}
      {showDeleteFaceModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-gray-300 shadow-2xl max-w-md w-full p-5 space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center gap-3 text-red-600">
              <div className="p-3 bg-red-100 rounded-full">
                <Trash2 className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-gray-900">
                  {targetDeleteTemplateId ? 'Delete Face Pose Template?' : 'Delete All Face Templates?'}
                </h3>
                <p className="text-xs text-gray-500">This action cannot be undone.</p>
              </div>
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded p-3 text-xs text-amber-800 font-medium">
              {targetDeleteTemplateId ? (
                <span>Are you sure you want to delete this face pose template for <strong>{getEmployeeDisplayName(employee)}</strong>?</span>
              ) : (
                <span>Are you sure you want to delete <strong>ALL ({faceTemplates.length}) face templates</strong> for <strong>{getEmployeeDisplayName(employee)}</strong> (ID: {employee.pr_employee_id})? Biometric face recognition for this employee will be cleared.</span>
              )}
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-gray-200">
              <button
                type="button"
                disabled={isDeletingFace}
                onClick={() => {
                  setShowDeleteFaceModal(false);
                  setTargetDeleteTemplateId(null);
                }}
                className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-800 rounded text-xs font-bold transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeletingFace}
                onClick={() => handleDeleteFaceTemplates(targetDeleteTemplateId || undefined)}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded text-xs font-bold transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
              >
                {isDeletingFace ? (
                  <>
                    <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                    Deleting...
                  </>
                ) : (
                  <>
                    <Trash2 size={14} /> Confirm & Delete
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {viewMode === 'steps' && (
        <EmployeeBottomActionBar>
          <button
            type="button"
            disabled={currentStep === 0}
            onClick={() => {
              isClickScrolling.current = true;
              setCurrentStep(prev => Math.max(0, prev - 1));
            }}
            className="px-3 sm:px-4 py-2 bg-white border border-gray-300 hover:bg-gray-50 disabled:opacity-40 text-gray-800 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-2xs cursor-pointer disabled:cursor-not-allowed shrink-0"
          >
            ← Previous Step
          </button>
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-purple-700 bg-purple-50 px-3 sm:px-3.5 py-1.5 rounded-full border border-purple-200 shadow-xs whitespace-nowrap">
              Step {currentStep + 1} of {steps.length}: {steps[currentStep]}
            </span>
          </div>
          <button
            type="button"
            disabled={currentStep === steps.length - 1}
            onClick={() => {
              isClickScrolling.current = true;
              setCurrentStep(prev => Math.min(steps.length - 1, prev + 1));
            }}
            className="px-4 sm:px-5 py-2 bg-purple-600 hover:bg-purple-700 text-white disabled:opacity-40 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm cursor-pointer disabled:cursor-not-allowed shrink-0"
          >
            Next Step →
          </button>
        </EmployeeBottomActionBar>
      )}

      {/* Full Screen Image Preview Modal */}
      {previewImage && (
        <div
          className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="relative max-w-[90vw] max-h-[90vh] bg-white rounded-lg overflow-hidden shadow-2xl p-2 border border-gray-300 flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-between items-center px-3 py-2 border-b border-gray-200 bg-gray-50 shrink-0">
              <h3 className="text-xs font-bold text-gray-800 uppercase tracking-wider">Photo Preview</h3>
              <button
                type="button"
                onClick={() => setPreviewImage(null)}
                className="p-1 rounded-full text-gray-500 hover:text-gray-900 hover:bg-gray-200 transition-colors"
                title="Close"
              >
                <X size={18} />
              </button>
            </div>
            <div className="p-3 flex items-center justify-center flex-1 overflow-auto bg-gray-100/50">
              <img
                src={previewImage}
                alt="Employee Photo Preview"
                className="max-w-full max-h-[78vh] w-auto h-auto object-contain rounded shadow-md border border-gray-200"
              />
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
