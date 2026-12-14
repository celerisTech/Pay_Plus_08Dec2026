'use client';

import React from 'react';
import { format } from 'date-fns';
import { Check, X, Minus } from 'lucide-react';
import { getHalfDaySession, formatHalfDayLabel } from '@/lib/half-day-session';
import { WEEK_OFF_KEYWORDS } from '@/lib/attendance-ui-utils';

export function StatCard({
  label,
  value,
  icon,
  color,
  subValue,
  active,
  onClick,
  title,
}: {
  label: string;
  value: number | string;
  icon: React.ReactNode;
  color: 'blue' | 'green' | 'red' | 'orange' | 'indigo' | 'teal' | 'purple';
  subValue?: React.ReactNode;
  active?: boolean;
  onClick?: () => void;
  title?: string;
}) {
  const iconColorMap: Record<string, string> = {
    blue: 'bg-blue-50 text-blue-600',
    green: 'bg-emerald-50 text-emerald-600',
    red: 'bg-rose-50 text-rose-600',
    orange: 'bg-amber-50 text-amber-600',
    indigo: 'bg-indigo-50 text-indigo-600',
    purple: 'bg-purple-50 text-purple-600',
    teal: 'bg-teal-50 text-teal-600',
  };
  const borderAccentMap: Record<string, string> = {
    blue: 'border-l-blue-500',
    green: 'border-l-emerald-500',
    red: 'border-l-rose-500',
    orange: 'border-l-amber-500',
    indigo: 'border-l-indigo-500',
    purple: 'border-l-purple-500',
    teal: 'border-l-teal-500',
  };
  const activeRingMap: Record<string, string> = {
    blue: 'ring-2 ring-blue-500 bg-blue-50/40',
    green: 'ring-2 ring-emerald-500 bg-emerald-50/40',
    red: 'ring-2 ring-rose-500 bg-rose-50/40',
    orange: 'ring-2 ring-amber-500 bg-amber-50/40',
    indigo: 'ring-2 ring-indigo-500 bg-indigo-50/40',
    purple: 'ring-2 ring-purple-500 bg-purple-50/40',
    teal: 'ring-2 ring-teal-500 bg-teal-50/40',
  };

  const interactive = Boolean(onClick);
  const Tag = interactive ? 'button' : 'div';

  return (
    <Tag
      type={interactive ? 'button' : undefined}
      onClick={onClick}
      title={title}
      className={`w-full text-left bg-white p-3.5 rounded-xl border border-gray-200/90 border-l-4 ${
        borderAccentMap[color] || 'border-l-blue-400'
      } shadow-2xs flex items-center justify-between min-h-[86px] transition-all group ${
        interactive ? 'cursor-pointer hover:shadow-md hover:-translate-y-0.5' : ''
      } ${active ? activeRingMap[color] || 'ring-2 ring-blue-500' : ''}`}
    >
      <div className="min-w-0 pr-2">
        <p className="text-[11px] font-bold text-gray-500 uppercase tracking-wider truncate">
          {label}
        </p>
        <div className="flex items-center gap-1.5 mt-1 flex-wrap">
          <span className="text-2xl font-black text-gray-900 tracking-tight">{value}</span>
          {subValue}
        </div>
      </div>
      <div
        className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 transition-transform ${
          interactive ? 'group-hover:scale-110' : ''
        } ${iconColorMap[color] || 'bg-blue-50 text-blue-600'}`}
      >
        {icon}
      </div>
    </Tag>
  );
}

export function StatusBadge({
  status,
  inTime,
  outTime,
  detail,
  leaveDuration,
  shiftStart,
  shiftEnd,
}: {
  status: string;
  inTime?: string | null;
  outTime?: string | null;
  detail?: string | null;
  leaveDuration?: string | null;
  shiftStart?: string | null;
  shiftEnd?: string | null;
}) {
  const common =
    'inline-flex items-center px-3 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wide border';
  const upper = (status || '').toUpperCase();
  if (upper === 'MISSING_OUT')
    return (
      <span
        className={`${common} bg-gradient-to-r from-pink-600 via-rose-600 to-pink-700 text-white border-pink-800 shadow-xs font-black`}
      >
        Missing OUT
      </span>
    );
  if (upper === 'MISSED_OUT')
    return (
      <span
        className={`${common} bg-gradient-to-r from-pink-600 via-rose-600 to-pink-700 text-white border-pink-800 shadow-xs font-black`}
      >
        Missed OUT
      </span>
    );
  if (upper === 'MISSING_IN')
    return (
      <span
        className={`${common} bg-gradient-to-r from-pink-600 via-rose-600 to-pink-700 text-white border-pink-800 shadow-xs font-black`}
      >
        Missing IN
      </span>
    );
  if (upper === 'MISSED_IN')
    return (
      <span
        className={`${common} bg-gradient-to-r from-pink-600 via-rose-600 to-pink-700 text-white border-pink-800 shadow-xs font-black`}
      >
        Missed IN
      </span>
    );
  if (upper === 'MISSED' || upper === 'MISSED_PUNCH')
    return (
      <span
        className={`${common} bg-gradient-to-r from-pink-600 via-rose-600 to-pink-700 text-white border-pink-800 shadow-xs font-black`}
      >
        Missed
      </span>
    );
  if (upper === 'MISSING')
    return (
      <span
        className={`${common} bg-gradient-to-r from-pink-600 via-rose-600 to-pink-700 text-white border-pink-800 shadow-xs font-black`}
      >
        Missing
      </span>
    );
  if (upper === 'PRESENT' || upper === 'P')
    return (
      <span className={`${common} bg-emerald-100 text-emerald-800 border-emerald-200`}>
        Present
      </span>
    );
  if (upper === 'ABSENT' || upper === 'A')
    return <span className={`${common} bg-red-100 text-red-700 border-red-200`}>Absent</span>;
  if (upper === 'OD' || upper === 'ON_DUTY')
    return (
      <span className={`${common} bg-purple-100 text-purple-800 border-purple-300 font-bold`}>
        On Duty
      </span>
    );
  if (
    upper === 'HALF_DAY' ||
    upper === 'HD' ||
    upper.startsWith('HALF_DAY') ||
    upper.startsWith('HALF DAY') ||
    upper.startsWith('HD')
  ) {
    const label = formatHalfDayLabel(status, inTime, outTime, detail, leaveDuration, shiftStart, shiftEnd);
    return (
      <span className={`${common} bg-orange-100 text-orange-800 border-orange-200`}>{label}</span>
    );
  }
  if (upper === 'HOLIDAY' || upper === 'H')
    return (
      <span className={`${common} bg-indigo-100 text-indigo-800 border-indigo-200`}>Holiday</span>
    );
  if (['W', 'WO', 'WEEK_OFF', 'WEEKLY OFF', 'WEEK OFF', 'SATURDAY', 'SUNDAY'].includes(upper))
    return (
      <span className={`${common} bg-blue-100 text-blue-800 border-blue-300 font-bold`}>
        Week-Off
      </span>
    );
  if (upper === 'NOT_MARKED')
    return (
      <span className={`${common} bg-gray-100 text-gray-600 border-gray-200`}>Not Marked</span>
    );
  return (
    <span className={`${common} bg-amber-100 text-amber-900 border-amber-200`}>
      {status ? status.replace('_', ' ') : 'Leave'}
    </span>
  );
}

export function DayBox({
  day,
  status,
  detail,
  inTime,
  outTime,
}: {
  day: Date;
  status: string;
  detail?: string;
  inTime?: string | null;
  outTime?: string | null;
}) {
  const isHalfDay =
    (status || '').toUpperCase() === 'HALF_DAY' ||
    (status || '').toUpperCase() === 'HD' ||
    (status || '').toUpperCase() === 'HALF DAY';
  const session = isHalfDay ? getHalfDaySession(inTime, outTime, detail) : null;
  const halfDayTooltip =
    session === 'FIRST_HALF'
      ? 'Half Day (First Half Present)'
      : session === 'SECOND_HALF'
        ? 'Half Day (Second Half Present)'
        : 'Half Day Present';
  const boxTitle = isHalfDay
    ? detail && !detail.toLowerCase().includes('half day')
      ? `${halfDayTooltip} - ${detail}`
      : halfDayTooltip
    : detail || status;

  const colorMap: Record<string, string> = {
    P: 'bg-emerald-100/90 text-emerald-800 border border-emerald-200',
    PRESENT: 'bg-emerald-100/90 text-emerald-800 border border-emerald-200',
    A: 'bg-red-100/90 text-red-700 border border-red-200',
    ABSENT: 'bg-red-100/90 text-red-700 border border-red-200',
    OD: 'bg-purple-100/90 text-purple-800 border border-purple-300 font-bold',
    ON_DUTY: 'bg-purple-100/90 text-purple-800 border border-purple-300 font-bold',
    'On Duty': 'bg-purple-100/90 text-purple-800 border border-purple-300 font-bold',
    H: 'bg-fuchsia-100/90 text-fuchsia-800 border border-fuchsia-300 font-bold',
    HOLIDAY: 'bg-fuchsia-100/90 text-fuchsia-800 border border-fuchsia-300 font-bold',
    HD: 'bg-orange-100/90 text-orange-800 border border-orange-200',
    HALF_DAY: 'bg-orange-100/90 text-orange-800 border border-orange-200',
    MISSED: 'bg-pink-200/90 text-pink-900 border border-pink-300 font-black',
    MISSED_OUT: 'bg-pink-200/90 text-pink-900 border border-pink-300 font-black',
    MISSING_OUT: 'bg-pink-200/90 text-pink-900 border border-pink-300 font-black',
    MISSED_IN: 'bg-pink-200/90 text-pink-900 border border-pink-300 font-black',
    MISSING_IN: 'bg-pink-200/90 text-pink-900 border border-pink-300 font-black',
    MISSING: 'bg-pink-200/90 text-pink-900 border border-pink-300 font-black',
    W: 'bg-blue-100/90 text-blue-800 border border-blue-300 font-bold',
    WO: 'bg-blue-100/90 text-blue-800 border border-blue-300 font-bold',
    WEEK_OFF: 'bg-blue-100/90 text-blue-800 border border-blue-300 font-bold',
    'Weekly Off': 'bg-blue-100/90 text-blue-800 border border-blue-300 font-bold',
    'WEEK OFF': 'bg-blue-100/90 text-blue-800 border border-blue-300 font-bold',
    Saturday: 'bg-blue-100/90 text-blue-800 border border-blue-300 font-bold',
    Sunday: 'bg-blue-100/90 text-blue-800 border border-blue-300 font-bold',
    L: 'bg-amber-100/90 text-amber-900 border border-amber-200',
    LEAVE: 'bg-amber-100/90 text-amber-900 border border-amber-200',
    CL: 'bg-amber-100/90 text-amber-900 border border-amber-200',
    SL: 'bg-amber-100/90 text-amber-900 border border-amber-200',
    PL: 'bg-amber-100/90 text-amber-900 border border-amber-200',
    EL: 'bg-amber-100/90 text-amber-900 border border-amber-200',
  };

  const lowerDetail = (detail || '').toLowerCase();
  const isAllocatedOff =
    lowerDetail.includes('allocated off') || lowerDetail.includes('week off');
  const upperStatus = (status || '').toUpperCase();
  const isMissedStatus = [
    'MISSED',
    'MISSED_PUNCH',
    'MISSED_OUT',
    'MISSING_OUT',
    'MISSED_IN',
    'MISSING_IN',
    'MISSING',
  ].includes(upperStatus);
  const isWeekOff =
    WEEK_OFF_KEYWORDS.includes(upperStatus) ||
    upperStatus === 'WEEK_OFF' ||
    upperStatus === 'WEEK OFF' ||
    upperStatus === 'WEEKLY OFF' ||
    upperStatus === 'WO' ||
    isAllocatedOff;
  const isOnDuty = upperStatus === 'OD' || upperStatus === 'ON_DUTY' || upperStatus === 'ON DUTY';
  const formatDynamicLeaveCode = (raw: string) => {
    const cleaned = raw.trim().toUpperCase();
    if (!cleaned) return '';
    if (cleaned.length <= 3 && !cleaned.includes(' ') && !cleaned.includes('_')) return cleaned;
    const parts = cleaned.split(/[\s_]+/).filter(Boolean);
    if (parts.length >= 2) return parts.map((p) => p[0]).join('').slice(0, 3);
    return cleaned.slice(0, 2);
  };
  const currentStatus = isMissedStatus
    ? 'M'
    : upperStatus === 'NOT_MARKED'
      ? '-'
      : status === 'PRESENT'
        ? 'P'
        : status === 'ABSENT'
          ? 'A'
          : status === 'HOLIDAY'
            ? 'H'
            : status === 'HALF_DAY'
              ? 'HD'
              : isWeekOff
                ? 'WO'
                : isOnDuty
                  ? 'OD'
                  : formatDynamicLeaveCode(status || '');

  return (
    <div
      title={boxTitle}
      className={`flex flex-col items-center border-r border-gray-300 last:border-r-0 flex-1 min-w-[28px] max-w-[45px] py-1 ${
        colorMap[status] || colorMap[upperStatus] || colorMap[currentStatus] || 'bg-[#eef0f2] text-gray-500'
      }`}
    >
      <span className="text-[12px] font-bold opacity-70">{format(day, 'd')}</span>
      <span className="text-[12px] font-black uppercase">{format(day, 'EEEEEE')}</span>
      <div className="h-px w-full bg-gray-300 my-1" />
      <span className="text-[12px] font-black">{currentStatus}</span>
    </div>
  );
}

export function LegendItem({ label, color }: { label: string; color: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className={`w-3 h-3 rounded-md ${color} border border-black/5`} />
      <span className="text-[12px] font-bold text-gray-500">{label}</span>
    </div>
  );
}

export function WeekDayStatusIcon({
  status,
  detail,
}: {
  status: string;
  detail?: string;
}) {
  const upperStatus = (status || '').toUpperCase();
  const isAllocatedOff =
    (detail || '').toLowerCase().includes('allocated off') ||
    (detail || '').toLowerCase().includes('week off');
  if (
    [
      'MISSED',
      'MISSED_PUNCH',
      'MISSED_OUT',
      'MISSING_OUT',
      'MISSED_IN',
      'MISSING_IN',
      'MISSING',
    ].includes(upperStatus)
  ) {
    return (
      <div
        className="mx-auto w-7 h-7 rounded-full border-[1.5px] border-pink-600 bg-pink-100 flex items-center justify-center shadow-sm"
        title={upperStatus.replace('_', ' ')}
      >
        <span className="text-[11px] font-black text-pink-700">M</span>
      </div>
    );
  }
  if (upperStatus === 'PRESENT' || upperStatus === 'P') {
    return (
      <div
        className="mx-auto w-7 h-7 rounded-full border-[1.5px] border-green-500 flex items-center justify-center bg-white shadow-sm"
        title="Present"
      >
        <Check className="w-4 h-4 text-green-500" strokeWidth={3} />
      </div>
    );
  }
  if (upperStatus === 'ABSENT' || upperStatus === 'A') {
    return (
      <div
        className="mx-auto w-7 h-7 rounded-full border-[1.5px] border-red-500 flex items-center justify-center bg-white shadow-sm"
        title="Absent"
      >
        <X className="w-4 h-4 text-red-500" strokeWidth={3} />
      </div>
    );
  }
  if (upperStatus === 'HOLIDAY' || upperStatus === 'H') {
    return (
      <div
        className="mx-auto w-7 h-7 rounded-full border-[1.5px] border-fuchsia-500 bg-fuchsia-50 flex items-center justify-center shadow-sm"
        title={detail || 'Holiday'}
      >
        <span className="text-[12px] font-black text-fuchsia-700">H</span>
      </div>
    );
  }
  if (
    WEEK_OFF_KEYWORDS.includes(upperStatus) ||
    upperStatus === 'WEEK_OFF' ||
    upperStatus === 'WEEK OFF' ||
    upperStatus === 'WEEKLY OFF' ||
    upperStatus === 'WO' ||
    isAllocatedOff
  ) {
    return (
      <div
        className="mx-auto w-7 h-7 rounded-full border-[1.5px] border-blue-500 flex items-center justify-center bg-white shadow-sm"
        title={detail || 'Week Off'}
      >
        <span className="text-[12px] font-black text-blue-500">WO</span>
      </div>
    );
  }
  if (upperStatus === 'HALF_DAY' || upperStatus === 'HD') {
    return (
      <div
        className="mx-auto w-7 h-7 rounded-full border-[1.5px] border-yellow-500 flex items-center justify-center bg-white shadow-sm"
        title="Half Day"
      >
        <span className="text-[12px] font-black text-yellow-500">HD</span>
      </div>
    );
  }
  if (upperStatus === 'NOT_MARKED' || !status) {
    return (
      <div
        className="mx-auto w-7 h-7 rounded-full border-[1.5px] border-gray-300 flex items-center justify-center bg-white shadow-sm"
        title="Not Marked"
      >
        <Minus className="w-4 h-4 text-gray-300" strokeWidth={2} />
      </div>
    );
  }

  const isOnDuty = upperStatus === 'OD' || upperStatus === 'ON_DUTY' || upperStatus === 'ON DUTY';
  const cleaned = (status || '').trim().toUpperCase();
  const parts = cleaned.split(/[\s_]+/).filter(Boolean);
  const badgeLabel = isOnDuty
    ? 'OD'
    : cleaned.length <= 3 && parts.length === 1
      ? cleaned
      : parts.length >= 2
        ? parts.map((p) => p[0]).join('').slice(0, 3)
        : cleaned.slice(0, 2);

  const badgeClasses = isOnDuty
    ? 'border-purple-500 bg-white text-purple-500'
    : 'border-amber-500 bg-amber-50 text-amber-700';

  return (
    <div
      className={`mx-auto w-7 h-7 rounded-full border-[1.5px] flex items-center justify-center shadow-sm ${badgeClasses}`}
      title={status}
    >
      <span className="text-[12px] font-black">
        {badgeLabel}
      </span>
    </div>
  );
}

