'use client';

import React, { useState, useEffect, useRef } from 'react';

export interface MultiCheckboxOption {
    value: string;
    label: string;
}

interface MultiCheckboxDropdownProps {
    label: React.ReactNode;
    options: MultiCheckboxOption[];
    selectedValues: string[];
    onToggleAction: (value: string, checked: boolean) => void;
    placeholder?: string;
    emptyText?: string;
    buttonClassName?: string;
    labelClassName?: string;
}

/**
 * Reusable dropdown button that opens a checkbox list popover and closes on outside click or Escape.
 */
export function MultiCheckboxDropdown({
    label,
    options,
    selectedValues,
    onToggleAction,
    placeholder = 'Select',
    emptyText = 'No options available',
    buttonClassName = 'w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 hover:bg-white focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none flex items-center justify-between gap-2 text-left',
    labelClassName = 'block text-xs font-bold text-gray-800 mb-1',
}: MultiCheckboxDropdownProps) {
    const [isOpen, setIsOpen] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);

    const selectedSet = new Set(selectedValues.map(String));
    const selectedLabels = options
        .filter((opt) => selectedSet.has(String(opt.value)))
        .map((opt) => opt.label);

    useEffect(() => {
        if (!isOpen) return;

        const handleClickOutside = (event: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setIsOpen(false);
            }
        };

        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isOpen]);

    const displayLabel =
        options.length === 0
            ? emptyText
            : selectedLabels.length === 0
                ? placeholder
                : selectedLabels.join(', ');

    return (
        <div className="relative" ref={containerRef}>
            <label className={labelClassName}>{label}</label>
            <button
                type="button"
                onClick={() => setIsOpen((prev) => !prev)}
                aria-expanded={isOpen}
                aria-haspopup="listbox"
                title={selectedLabels.length > 0 ? selectedLabels.join(', ') : undefined}
                className={buttonClassName}
            >
                <span className="truncate">{displayLabel}</span>
                <svg
                    className={`w-4 h-4 text-gray-500 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                >
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
            </button>

            {isOpen && (
                <div
                    role="listbox"
                    aria-multiselectable="true"
                    className="absolute left-0 right-0 mt-1 z-40 bg-white border border-gray-300 rounded shadow-lg max-h-56 overflow-y-auto py-1"
                >
                    {options.length === 0 ? (
                        <div className="px-3 py-2 text-xs text-gray-500 italic">{emptyText}</div>
                    ) : (
                        options.map((opt) => {
                            const isChecked = selectedSet.has(String(opt.value));
                            return (
                                <label
                                    key={opt.value}
                                    className="flex items-center gap-2.5 px-3 py-1.5 cursor-pointer select-none text-sm font-medium text-gray-800 hover:bg-blue-50"
                                >
                                    <input
                                        type="checkbox"
                                        checked={isChecked}
                                        onChange={(e) => onToggleAction(opt.value, e.target.checked)}
                                        className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 cursor-pointer shrink-0"
                                    />
                                    <span className="truncate">{opt.label}</span>
                                </label>
                            );
                        })
                    )}
                </div>
            )}
        </div>
    );
}
