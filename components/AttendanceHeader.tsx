'use client';

import { usePathname } from 'next/navigation';

interface AttendanceHeaderProps {
  activeTab?: 'upload' | 'records' | 'manual' | 'ot' | 'biometric' | 'entire-company';
  setActiveTab?: (tab: 'upload' | 'records') => void;
}

const HEADER_CONTENT: Record<string, { title: string; subtitle: string }> = {
  upload: {
    title: 'Master Setup',
    subtitle: 'Import biometric .dat files or attendance records from CSV / Excel / PDF',
  },
  records: {
    title: 'Attendance Management',
    subtitle: 'Import biometric data and monitor employee attendance records',
  },
  manual: {
    title: 'Attendance Manual Entry',
    subtitle: 'Mark and manage employee manual and group attendance records',
  },
  ot: {
    title: 'OT Entry',
    subtitle: 'Manage employee overtime hours',
  },
  biometric: {
    title: 'Bio-metric Sync',
    subtitle: 'Connect biometric devices and sync attendance logs',
  },
  'entire-company': {
    title: 'Entire Company Attendance',
    subtitle: 'View and manage attendance records across the entire company',
  },
};

export default function AttendanceHeader({ activeTab }: AttendanceHeaderProps) {
  const pathname = usePathname();

  // Determine current section if not passed explicitly
  const currentTab = activeTab || (
    pathname === '/attendance_group_entry' || pathname === '/attendance_manual_entry' ? 'manual' :
      pathname === '/manual_ot_entry' ? 'ot' :
        pathname === '/biometric-sync' ? 'biometric' :
          pathname === '/attendance-entire-company' ? 'entire-company' :
            'records'
  );

  const { title, subtitle } = HEADER_CONTENT[currentTab] || HEADER_CONTENT.records;

  return (
    <div className="mb-5">
      {/* Page Title Header */}
      <h1 className="text-2xl md:text-2xl font-bold text-gray-900">{title}</h1>
      <p className="text-gray-600 mt-1">{subtitle}</p>
    </div>
  );
}
