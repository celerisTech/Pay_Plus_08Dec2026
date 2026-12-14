'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { authenticatedFetch } from '@/app/utils/authHelper';
import {
    ALL_CUSTOM_EXPORT_FIELDS,
    CUSTOM_EXPORT_FIELDS,
    DEFAULT_EXPORT_TEMPLATES,
    EMPTY_COLUMN_KEY_PREFIX,
    CustomExportColumn,
    getCustomExportFields,
    isCustomEmptyColumnKey,
    resolveCustomExportValue
} from '@/lib/custom-export-fields';
import { CompanySalaryComponentsConfig } from '@/lib/salary-components-config';

interface CustomExcelTemplateModalProps {
    isOpen: boolean;
    onClose: () => void;
    previewRows: any[];
    exporting: boolean;
    onExport: (columns: CustomExportColumn[], templateName: string) => Promise<void>;
    onNotify: (msg: string, type: 'success' | 'error' | 'info') => void;
    onTemplatesChanged?: () => void;
    companySalaryComponentsConfig?: CompanySalaryComponentsConfig | null;
}

type ModalTab = 'config' | 'preview';

export default function CustomExcelTemplateModal({
    isOpen,
    onClose,
    previewRows,
    exporting,
    onExport,
    onNotify,
    onTemplatesChanged,
    companySalaryComponentsConfig
}: CustomExcelTemplateModalProps) {
    const availableFields = useMemo(
        () => getCustomExportFields(companySalaryComponentsConfig),
        [companySalaryComponentsConfig]
    );
    const dynamicDefaultCols = useMemo<CustomExportColumn[]>(
        () => availableFields.map(f => ({ key: f.key, label: f.defaultLabel })),
        [availableFields]
    );

    const [templates, setTemplates] = useState<Record<string, CustomExportColumn[]>>(() => ({
        ...DEFAULT_EXPORT_TEMPLATES,
        Default: dynamicDefaultCols
    }));
    const [savedTemplateNames, setSavedTemplateNames] = useState<Set<string>>(new Set());
    const [activeTemplateName, setActiveTemplateName] = useState<string>('Default');
    const [selectedCols, setSelectedCols] = useState<CustomExportColumn[]>(dynamicDefaultCols);
    const [activeTab, setActiveTab] = useState<ModalTab>('config');
    const [newTemplateName, setNewTemplateName] = useState('');
    const [fieldSearch, setFieldSearch] = useState('');
    const [savingTemplate, setSavingTemplate] = useState(false);
    const [templateWarning, setTemplateWarning] = useState<string | null>(null);
    const [dragSrcIdx, setDragSrcIdx] = useState<number | null>(null);
    const [contentBounds, setContentBounds] = useState<{ top: number; left: number; width: number; height: number } | null>(null);

    useEffect(() => {
        if (!isOpen) return;
        const updateBounds = () => {
            const mainEl = document.getElementById('main-content');
            if (mainEl) {
                const rect = mainEl.getBoundingClientRect();
                setContentBounds({
                    top: rect.top,
                    left: rect.left,
                    width: rect.width,
                    height: rect.height
                });
            }
        };
        updateBounds();
        const mainEl = document.getElementById('main-content');
        const ro = mainEl && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateBounds) : null;
        if (mainEl && ro) ro.observe(mainEl);
        window.addEventListener('resize', updateBounds);
        return () => {
            ro?.disconnect();
            window.removeEventListener('resize', updateBounds);
        };
    }, [isOpen]);

    useEffect(() => {
        setTemplates(prev => ({ ...prev, Default: dynamicDefaultCols }));
        if (activeTemplateName === 'Default') {
            setSelectedCols(dynamicDefaultCols.map(c => ({ ...c })));
        }
    }, [dynamicDefaultCols]);

    useEffect(() => {
        if (!isOpen) return;
        authenticatedFetch('/api/payroll/export-templates')
            .then(res => res.json())
            .then(result => {
                if (result?.success && Array.isArray(result.data)) {
                    const merged: Record<string, CustomExportColumn[]> = {
                        ...DEFAULT_EXPORT_TEMPLATES,
                        Default: dynamicDefaultCols
                    };
                    const dbNames = new Set<string>();
                    for (const t of result.data) {
                        if (t.name && Array.isArray(t.columns) && t.columns.length > 0) {
                            merged[t.name] = t.columns.map((c: CustomExportColumn) =>
                                c.key === 'pr_employee_code'
                                    ? {
                                          key: 'pr_employee_id',
                                          label: c.label === 'Employee Code' ? 'Employee ID' : c.label
                                      }
                                    : c
                            );
                            dbNames.add(t.name);
                        }
                    }
                    setTemplates(merged);
                    setSavedTemplateNames(dbNames);
                }
            })
            .catch(err => console.error('Failed to load export templates:', err));
    }, [isOpen, dynamicDefaultCols]);

    const fieldMetaMap = useMemo(() => new Map(ALL_CUSTOM_EXPORT_FIELDS.map(f => [f.key, f])), []);

    const groups = useMemo(() => {
        const q = fieldSearch.trim().toLowerCase();
        const groupOrder: Array<typeof CUSTOM_EXPORT_FIELDS[number]['group']> = [
            'Employee & Period',
            'Bank Details',
            'Attendance',
            'Earnings & Deductions'
        ];
        return groupOrder
            .map(group => {
                const allInGroup = availableFields.filter(f => f.group === group);
                const visibleInGroup = allInGroup.filter(
                    f => !q || f.defaultLabel.toLowerCase().includes(q)
                );
                return { group, allInGroup, visibleInGroup };
            })
            .filter(g => g.visibleInGroup.length > 0);
    }, [fieldSearch, availableFields]);

    if (!isOpen) return null;

    const selectedKeySet = new Set(selectedCols.map(c => c.key));

    const handleSelectTemplate = (name: string) => {
        const cols = templates[name];
        if (!cols) return;
        setActiveTemplateName(name);
        setSelectedCols(cols.map(c => ({ ...c })));
    };

    const handleSelectAllGlobal = () => {
        const existing = new Set(selectedCols.map(c => c.key));
        const toAdd = availableFields
            .filter(f => !existing.has(f.key))
            .map(f => ({ key: f.key, label: f.defaultLabel }));
        setSelectedCols(prev => [...prev, ...toAdd]);
    };

    const handleClearAllGlobal = () => {
        setSelectedCols([]);
    };

    const handleToggleModule = (group: string) => {
        const moduleFields = availableFields.filter(f => f.group === group);
        const allSelected = moduleFields.every(f => selectedKeySet.has(f.key));

        if (allSelected) {
            const moduleKeySet = new Set(moduleFields.map(f => f.key));
            setSelectedCols(prev => prev.filter(c => !moduleKeySet.has(c.key)));
        } else {
            const toAdd = moduleFields
                .filter(f => !selectedKeySet.has(f.key))
                .map(f => ({ key: f.key, label: f.defaultLabel }));
            setSelectedCols(prev => [...prev, ...toAdd]);
        }
    };

    const handleToggleField = (key: string) => {
        if (selectedKeySet.has(key)) {
            setSelectedCols(prev => prev.filter(c => c.key !== key));
        } else {
            const meta = fieldMetaMap.get(key);
            setSelectedCols(prev => [...prev, { key, label: meta?.defaultLabel || key }]);
        }
    };

    const handleMoveCol = (index: number, dir: -1 | 1) => {
        const target = index + dir;
        if (target < 0 || target >= selectedCols.length) return;
        setSelectedCols(prev => {
            const next = [...prev];
            const tmp = next[index];
            next[index] = next[target];
            next[target] = tmp;
            return next;
        });
    };

    const handleDropCol = (targetIdx: number) => {
        if (dragSrcIdx === null || dragSrcIdx === targetIdx) {
            setDragSrcIdx(null);
            return;
        }
        setSelectedCols(prev => {
            const next = [...prev];
            const [moved] = next.splice(dragSrcIdx, 1);
            next.splice(targetIdx, 0, moved);
            return next;
        });
        setDragSrcIdx(null);
    };

    const handleUpdateLabel = (index: number, label: string) => {
        setSelectedCols(prev => prev.map((c, i) => (i === index ? { ...c, label } : c)));
    };

    const handleRemoveCol = (index: number) => {
        setSelectedCols(prev => prev.filter((_, i) => i !== index));
    };

    const handleAddEmptyColumn = () => {
        const existingNums = selectedCols
            .filter(c => isCustomEmptyColumnKey(c.key))
            .map(c => {
                const match = c.key.match(/^empty_col_(\d+)/);
                return match ? parseInt(match[1], 10) : 0;
            });
        const nextNum = existingNums.length > 0 ? Math.max(...existingNums) + 1 : 1;
        let key = `${EMPTY_COLUMN_KEY_PREFIX}${nextNum}`;
        while (selectedKeySet.has(key)) {
            key = `${EMPTY_COLUMN_KEY_PREFIX}${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
        }
        setSelectedCols(prev => [...prev, { key, label: `Column ${nextNum}` }]);
    };

    const handleSaveTemplate = async () => {
        const name = newTemplateName.trim();
        if (!name) {
            setTemplateWarning('Please enter a template name');
            return;
        }
        if (selectedCols.length === 0) {
            setTemplateWarning('Select at least 1 column to save template');
            return;
        }
        setTemplateWarning(null);
        try {
            setSavingTemplate(true);
            const res = await authenticatedFetch('/api/payroll/export-templates', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, columns: selectedCols })
            });
            const data = await res.json();
            if (res.ok && data.success) {
                setTemplates(prev => ({ ...prev, [name]: selectedCols.map(c => ({ ...c })) }));
                setSavedTemplateNames(prev => new Set(prev).add(name));
                setActiveTemplateName(name);
                setNewTemplateName('');
                onTemplatesChanged?.();
                onNotify(`Template "${name}" saved`, 'success');
            } else {
                onNotify(data.message || 'Failed to save template', 'error');
            }
        } catch (err: any) {
            onNotify(err.message || 'Error saving template', 'error');
        } finally {
            setSavingTemplate(false);
        }
    };

    const handleDeleteTemplate = async (name: string) => {
        try {
            const res = await authenticatedFetch(`/api/payroll/export-templates?name=${encodeURIComponent(name)}`, {
                method: 'DELETE'
            });
            const data = await res.json();
            if (res.ok && data.success) {
                const updated = { ...templates };
                if (DEFAULT_EXPORT_TEMPLATES[name]) {
                    updated[name] = DEFAULT_EXPORT_TEMPLATES[name];
                } else {
                    delete updated[name];
                }
                setTemplates(updated);
                setSavedTemplateNames(prev => {
                    const next = new Set(prev);
                    next.delete(name);
                    return next;
                });
                if (activeTemplateName === name) {
                    handleSelectTemplate('Default');
                }
                onTemplatesChanged?.();
                onNotify(`Template "${name}" deleted`, 'info');
            }
        } catch (err: any) {
            onNotify(err.message || 'Error deleting template', 'error');
        }
    };

    const sampleRows = previewRows;

    return (
        <div
            className="fixed z-[100] flex items-center justify-center p-3 sm:p-4 md:p-6 bg-black/60 backdrop-blur-sm"
            style={
                contentBounds
                    ? {
                          top: `${contentBounds.top}px`,
                          left: `${contentBounds.left}px`,
                          width: `${contentBounds.width}px`,
                          height: `${contentBounds.height}px`
                      }
                    : { inset: 0 }
            }
        >
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-6xl h-full max-h-full flex flex-col overflow-hidden">
                {/* Top Header */}
                <div className="px-5 py-3.5 border-b border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white">
                    <div>
                        <h3 className="text-base sm:text-lg font-bold text-gray-900">Custom Excel Export Template</h3>
                        <p className="text-xs text-gray-500 mt-0.5">
                            Pick columns by module, drag to reorder, rename headers, and preview before exporting.
                        </p>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-2">
                        <div className="inline-flex p-1 rounded-xl bg-gray-100 border border-gray-200">
                            <button
                                onClick={() => setActiveTab('config')}
                                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                                    activeTab === 'config' ? 'bg-blue-600 text-white shadow-sm' : 'text-gray-600 hover:text-gray-900'
                                }`}
                            >
                                1. Configure Columns
                            </button>
                            <button
                                onClick={() => setActiveTab('preview')}
                                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                                    activeTab === 'preview' ? 'bg-blue-600 text-white shadow-sm' : 'text-gray-600 hover:text-gray-900'
                                }`}
                            >
                                2. Live Excel Preview
                            </button>
                        </div>

                        <button
                            onClick={onClose}
                            className="p-2 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg transition-colors"
                            aria-label="Close"
                        >
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
                            </svg>
                        </button>
                    </div>
                </div>

                {/* Saved Templates Bar */}
                <div className="px-5 py-2.5 border-b border-gray-200 bg-gray-50 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-gray-500 uppercase tracking-wide">Templates:</span>
                        {Object.keys(templates).map(name => {
                            const isActive = name === activeTemplateName;
                            const isCustomSaved = savedTemplateNames.has(name) && !DEFAULT_EXPORT_TEMPLATES[name];
                            return (
                                <div key={name} className="inline-flex items-center">
                                    <button
                                        onClick={() => handleSelectTemplate(name)}
                                        className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                                            isActive
                                                ? 'bg-blue-600 text-white border-blue-600'
                                                : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-100'
                                        } ${isCustomSaved ? 'rounded-r-none' : ''}`}
                                    >
                                        {name}
                                    </button>
                                    {isCustomSaved && (
                                        <button
                                            onClick={() => handleDeleteTemplate(name)}
                                            className="px-2 py-1.5 text-xs font-bold text-red-500 bg-white hover:bg-red-50 border border-l-0 border-gray-200 rounded-r-lg"
                                            title={`Delete ${name}`}
                                        >
                                            ✕
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                    <button
                        onClick={() => handleSelectTemplate('Default')}
                        className="px-3 py-1.5 text-xs font-semibold text-gray-700 bg-white hover:bg-gray-100 border border-gray-200 rounded-lg transition-colors"
                    >
                        Reset Default
                    </button>
                </div>

                {/* Main Body */}
                <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 bg-gray-50">
                    {activeTab === 'config' ? (
                        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:h-full lg:min-h-0">
                            {/* Left Panel: Modules & Fields */}
                            <div className="lg:col-span-6 bg-white rounded-xl border border-gray-200 p-4 flex flex-col gap-3 lg:h-full lg:min-h-0">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <h4 className="text-sm font-bold text-gray-800">Available Columns</h4>
                                    <div className="flex items-center gap-2">
                                        <button
                                            onClick={handleSelectAllGlobal}
                                            className="px-2.5 py-1 text-xs font-semibold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-md transition-colors"
                                        >
                                            Select All
                                        </button>
                                        <button
                                            onClick={handleClearAllGlobal}
                                            className="px-2.5 py-1 text-xs font-semibold text-red-600 bg-red-50 hover:bg-red-100 rounded-md transition-colors"
                                        >
                                            Clear All
                                        </button>
                                    </div>
                                </div>

                                <input
                                    type="text"
                                    value={fieldSearch}
                                    onChange={e => setFieldSearch(e.target.value)}
                                    placeholder="Search columns (e.g. Bank, PF, Attendance, Net)..."
                                    className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                                />

                                <div className="space-y-3 overflow-y-auto pr-1 flex-1 min-h-0 max-h-[420px] lg:max-h-none pb-2">
                                    {groups.length === 0 ? (
                                        <div className="text-xs text-gray-400 py-8 text-center">No matching columns</div>
                                    ) : (
                                        groups.map(({ group, allInGroup, visibleInGroup }) => {
                                            const selectedInGroupCount = allInGroup.filter(f => selectedKeySet.has(f.key)).length;
                                            const allSelected = selectedInGroupCount === allInGroup.length;
                                            return (
                                                <div key={group} className="rounded-xl border border-gray-200 bg-gray-50/60 p-3 space-y-2">
                                                    <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-gray-200">
                                                        <div className="flex items-center gap-2">
                                                            <span className="text-xs font-bold text-gray-800">{group}</span>
                                                            <span className="text-xs text-gray-500">
                                                                ({selectedInGroupCount}/{allInGroup.length})
                                                            </span>
                                                        </div>
                                                        <button
                                                            onClick={() => handleToggleModule(group)}
                                                            className="px-2.5 py-1 text-xs font-semibold rounded-md border border-gray-200 bg-white text-gray-700 hover:bg-gray-100 transition-colors"
                                                        >
                                                            {allSelected ? 'Unselect All' : 'Select All'}
                                                        </button>
                                                    </div>
                                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                                        {visibleInGroup.map(f => {
                                                            const checked = selectedKeySet.has(f.key);
                                                            return (
                                                                <label
                                                                    key={f.key}
                                                                    className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                                                                        checked
                                                                            ? 'border-blue-500 bg-blue-50/70 text-blue-900 font-semibold'
                                                                            : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                                                                    }`}
                                                                >
                                                                    <input
                                                                        type="checkbox"
                                                                        checked={checked}
                                                                        onChange={() => handleToggleField(f.key)}
                                                                        className="accent-blue-600"
                                                                    />
                                                                    <span className="truncate">{f.defaultLabel}</span>
                                                                </label>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            );
                                        })
                                    )}
                                </div>
                            </div>

                            {/* Right Panel: Drag & Drop + Inline Rename */}
                            <div className="lg:col-span-6 bg-white rounded-xl border border-gray-200 p-4 flex flex-col gap-3 lg:h-full lg:min-h-0">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                        <h4 className="text-sm font-bold text-gray-800">Export Column Order &amp; Headers</h4>
                                        <p className="text-xs text-gray-500">Drag ⠿ to reorder or edit header name directly.</p>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <button
                                            type="button"
                                            onClick={handleAddEmptyColumn}
                                            className="px-2.5 py-1 text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors"
                                            title="Add a blank column at the end of the export"
                                        >
                                            + Add Column
                                        </button>
                                        <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                                            {selectedCols.length} columns
                                        </span>
                                    </div>
                                </div>

                                <div className="space-y-1.5 overflow-y-auto pr-1 flex-1 min-h-0 max-h-[460px] lg:max-h-none pb-2">
                                    {selectedCols.length === 0 ? (
                                        <div className="text-xs text-gray-400 py-12 text-center border border-dashed border-gray-300 rounded-lg">
                                            No columns selected. Use Select All or pick fields from the left.
                                        </div>
                                    ) : (
                                        selectedCols.map((col, idx) => (
                                            <div
                                                key={`${col.key}-${idx}`}
                                                draggable
                                                onDragStart={() => setDragSrcIdx(idx)}
                                                onDragOver={e => e.preventDefault()}
                                                onDrop={() => handleDropCol(idx)}
                                                className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-gray-200 bg-gray-50 cursor-grab active:cursor-grabbing"
                                            >
                                                <span className="text-xs text-gray-400 select-none" title="Drag to reorder">
                                                    ⠿
                                                </span>
                                                <span className="w-5 h-5 flex items-center justify-center text-xs font-bold rounded bg-white border border-gray-200 text-gray-700">
                                                    {idx + 1}
                                                </span>
                                                <input
                                                    type="text"
                                                    value={col.label}
                                                    onChange={e => handleUpdateLabel(idx, e.target.value)}
                                                    placeholder={isCustomEmptyColumnKey(col.key) ? 'Column header (optional)' : 'Column header'}
                                                    className="flex-1 min-w-0 px-2.5 py-1 text-xs font-semibold rounded border border-gray-300 bg-white text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-500"
                                                    title="Edit Excel column header"
                                                />
                                                {isCustomEmptyColumnKey(col.key) && (
                                                    <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-amber-50 text-amber-700 border border-amber-200 shrink-0">
                                                        Blank
                                                    </span>
                                                )}
                                                <div className="flex items-center gap-1">
                                                    <button
                                                        onClick={() => handleMoveCol(idx, -1)}
                                                        disabled={idx === 0}
                                                        className="px-1.5 py-0.5 text-xs rounded border border-gray-200 bg-white hover:bg-gray-100 disabled:opacity-30"
                                                        title="Move Up"
                                                    >
                                                        ↑
                                                    </button>
                                                    <button
                                                        onClick={() => handleMoveCol(idx, 1)}
                                                        disabled={idx === selectedCols.length - 1}
                                                        className="px-1.5 py-0.5 text-xs rounded border border-gray-200 bg-white hover:bg-gray-100 disabled:opacity-30"
                                                        title="Move Down"
                                                    >
                                                        ↓
                                                    </button>
                                                    <button
                                                        onClick={() => handleRemoveCol(idx)}
                                                        className="px-1.5 py-0.5 text-xs rounded border border-gray-200 bg-white text-red-600 hover:bg-red-50"
                                                        title="Remove"
                                                    >
                                                        ✕
                                                    </button>
                                                </div>
                                            </div>
                                        ))
                                    )}
                                </div>
                            </div>
                        </div>
                    ) : (
                        /* Tab 2: Full-Width Live Excel Preview */
                        <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <h4 className="text-sm font-bold text-gray-800">Excel Output Preview</h4>
                                    <p className="text-xs text-gray-500">
                                        Showing {sampleRows.length} of {previewRows.length} filtered/selected row(s) + Total row
                                    </p>
                                </div>
                                <span className="text-xs font-semibold text-gray-500">{selectedCols.length} columns</span>
                            </div>

                            <div className="w-full overflow-x-auto rounded-xl border border-gray-200">
                                {selectedCols.length === 0 ? (
                                    <div className="p-10 text-center text-xs text-gray-400">Select columns to preview Excel output.</div>
                                ) : (
                                    <table className="w-full text-xs border-collapse">
                                        <thead>
                                            <tr className="bg-blue-600 text-white">
                                                {selectedCols.map((c, i) => {
                                                    const meta = fieldMetaMap.get(c.key);
                                                    return (
                                                        <th
                                                            key={`${c.key}-${i}`}
                                                            className={`px-3 py-2.5 font-bold whitespace-nowrap border-r border-blue-500 last:border-r-0 ${
                                                                meta?.isNumeric ? 'text-right' : 'text-left'
                                                            }`}
                                                        >
                                                            {isCustomEmptyColumnKey(c.key) ? c.label : (c.label || c.key)}
                                                        </th>
                                                    );
                                                })}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {sampleRows.map((row, rIdx) => (
                                                <tr key={row.pr_payroll_id || rIdx} className="border-b border-gray-200 hover:bg-gray-50">
                                                    {selectedCols.map((c, cIdx) => {
                                                        const meta = fieldMetaMap.get(c.key);
                                                        const val = resolveCustomExportValue(row, c.key);
                                                        const display =
                                                            meta?.isNumeric && typeof val === 'number'
                                                                ? val.toLocaleString('en-IN')
                                                                : String(val);
                                                        return (
                                                            <td
                                                                key={`${c.key}-${cIdx}`}
                                                                className={`px-3 py-2 whitespace-nowrap border-r border-gray-200 last:border-r-0 ${
                                                                    meta?.isNumeric ? 'text-right tabular-nums' : 'text-left'
                                                                }`}
                                                            >
                                                                {display}
                                                            </td>
                                                        );
                                                    })}
                                                </tr>
                                            ))}
                                        </tbody>
                                        <tfoot>
                                            <tr className="bg-gray-100 font-bold text-gray-900">
                                                {selectedCols.map((c, idx) => {
                                                    const meta = fieldMetaMap.get(c.key);
                                                    if (meta?.isNumeric) {
                                                        const sum = previewRows.reduce((acc, r) => {
                                                            const v = resolveCustomExportValue(r, c.key);
                                                            return acc + (typeof v === 'number' ? v : 0);
                                                        }, 0);
                                                        return (
                                                            <td
                                                                key={`tot-${c.key}-${idx}`}
                                                                className="px-3 py-2.5 text-right tabular-nums border-r border-gray-200 last:border-r-0"
                                                            >
                                                                {Math.round(sum).toLocaleString('en-IN')}
                                                            </td>
                                                        );
                                                    }
                                                    return (
                                                        <td
                                                            key={`tot-${c.key}-${idx}`}
                                                            className="px-3 py-2.5 border-r border-gray-200 last:border-r-0"
                                                        >
                                                            {idx === 0 ? `Total (${previewRows.length})` : ''}
                                                        </td>
                                                    );
                                                })}
                                            </tr>
                                        </tfoot>
                                    </table>
                                )}
                            </div>
                        </div>
                    )}
                </div>

                {/* Sticky Action Footer */}
                <div className="px-5 py-3.5 border-t border-gray-200 bg-white flex flex-col gap-2">
                    {templateWarning && (
                        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-50 border border-amber-300 text-amber-800 text-xs font-semibold">
                            <svg className="w-4 h-4 text-amber-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01M10.29 3.86l-7.5 13A1 1 0 003.65 18.5h16.7a1 1 0 00.86-1.5l-7.5-13a1 1 0 00-1.72 0z" />
                            </svg>
                            <span>Warning: {templateWarning}</span>
                        </div>
                    )}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-2 flex-1 max-w-md">
                            <input
                                type="text"
                                value={newTemplateName}
                                onChange={e => {
                                    setNewTemplateName(e.target.value);
                                    if (templateWarning) setTemplateWarning(null);
                                }}
                                placeholder="Template name (e.g. Monthly Bank Sheet)"
                                className={`flex-1 min-w-0 px-3 py-2 text-xs border rounded-lg focus:outline-none focus:ring-2 ${
                                    templateWarning && !newTemplateName.trim()
                                        ? 'border-amber-400 bg-amber-50/40 focus:ring-amber-400'
                                        : 'border-gray-300 focus:ring-blue-500'
                                }`}
                            />
                            <button
                                onClick={handleSaveTemplate}
                                disabled={savingTemplate}
                                className="px-3.5 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
                            >
                                {savingTemplate ? 'Saving...' : 'Save Template'}
                            </button>
                        </div>

                        <div className="flex items-center justify-end gap-2">
                            <span className="text-xs font-semibold text-gray-500 px-2">{selectedCols.length} selected</span>
                            <button
                                onClick={() => onExport(selectedCols, activeTemplateName)}
                                disabled={exporting || selectedCols.length === 0}
                                className="inline-flex items-center px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-lg shadow transition-colors whitespace-nowrap"
                            >
                                {exporting ? 'Exporting...' : `Export Excel (${previewRows.length} rows)`}
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
