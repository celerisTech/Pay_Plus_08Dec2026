import React from 'react';
import {
    CALC_TYPE_LABELS,
    CompanySalaryComponentsConfig,
    ComponentCalcType,
    SALARY_COMPONENT_DEFINITIONS,
    SalaryComponentKey,
    calculateDynamicSalaryComponents,
} from '@/lib/salary-components-config';

interface DynamicSalaryComponentsEditorProps {
    componentsConfig: CompanySalaryComponentsConfig;
    companyDefaultConfig?: CompanySalaryComponentsConfig | null;
    hasSavedStructure?: boolean;
    grossMonthly: number;
    inputMode: 'PERCENTAGE' | 'AMOUNT';
    setInputMode: (mode: 'PERCENTAGE' | 'AMOUNT') => void;
    onConfigChange: (next: CompanySalaryComponentsConfig) => void;
    onApplyCompanyDefaults?: () => void;
    readOnly?: boolean;
}

export const DynamicSalaryComponentsEditor: React.FC<DynamicSalaryComponentsEditorProps> = ({
    componentsConfig,
    companyDefaultConfig,
    hasSavedStructure = false,
    grossMonthly,
    inputMode,
    setInputMode,
    onConfigChange,
    onApplyCompanyDefaults,
    readOnly = false,
}) => {
    const breakdown = calculateDynamicSalaryComponents({
        grossMonthly,
        config: componentsConfig,
    });

    const enabledDefs = SALARY_COMPONENT_DEFINITIONS.filter(
        (def) => componentsConfig.components[def.key]?.enabled
    );

    const handleValueChange = (key: SalaryComponentKey, raw: string) => {
        if (readOnly) return;
        const val = raw === '' ? 0 : Math.max(0, parseFloat(raw) || 0);
        const item = componentsConfig.components[key];
        onConfigChange({
            ...componentsConfig,
            components: {
                ...componentsConfig.components,
                [key]: {
                    ...item,
                    value: val,
                },
            },
        });
    };

    const handleCalcTypeChange = (key: SalaryComponentKey, calcType: ComponentCalcType) => {
        if (readOnly) return;
        const item = componentsConfig.components[key];
        onConfigChange({
            ...componentsConfig,
            components: {
                ...componentsConfig.components,
                [key]: {
                    ...item,
                    calcType,
                    value: calcType === 'AUTO' ? 0 : item.value,
                },
            },
        });
    };

    const handleAmountInputChange = (key: SalaryComponentKey, rawAmount: string) => {
        if (readOnly || grossMonthly <= 0) return;
        const targetAmt = rawAmount === '' ? 0 : Math.max(0, parseFloat(rawAmount) || 0);
        const item = componentsConfig.components[key];
        if (item.calcType === 'FIXED_AMOUNT') {
            handleValueChange(key, String(targetAmt));
            return;
        }
        let base = grossMonthly;
        if (item.calcType === 'PERCENT_OF_BASIC') {
            base = breakdown.amounts.basic > 0 ? breakdown.amounts.basic : grossMonthly;
        } else if (item.calcType === 'PERCENT_OF_BASIC_DA') {
            const bda = breakdown.amounts.basic + breakdown.amounts.da;
            base = bda > 0 ? bda : grossMonthly;
        }
        const newPct = base > 0 ? Math.round(((targetAmt / base) * 100) * 100) / 100 : 0;
        handleValueChange(key, String(newPct));
    };

    return (
        <div>
            <div className="flex flex-wrap justify-between items-center gap-2 mb-4">
                <label className="text-sm font-bold text-gray-800">
                    Customize Components
                </label>
                {hasSavedStructure && companyDefaultConfig && onApplyCompanyDefaults && !readOnly && (
                    <button
                        type="button"
                        onClick={onApplyCompanyDefaults}
                        className="px-3 py-1 text-xs font-semibold rounded-md border border-blue-300 bg-blue-50 text-blue-700 hover:bg-blue-100 transition-colors cursor-pointer"
                    >
                        Apply Company Defaults
                    </button>
                )}
            </div>

            {breakdown.exceedsGross && (
                <div className="mb-4 px-3 py-2.5 rounded-lg border border-red-200 bg-red-50 text-xs text-red-700 font-semibold">
                    {breakdown.errors[0]}
                </div>
            )}

            <div className="grid grid-cols-12 gap-3 mb-3 pb-2 border-b border-gray-100 text-xs font-semibold text-gray-500 uppercase tracking-wider">
                <div className="col-span-5">Component</div>
                <div className="col-span-3 text-center">Rate / Value</div>
                <div className="col-span-4 text-right">Amount (Monthly)</div>
            </div>

            <div className="flex items-center gap-3 mb-5">
                <span className="text-xs font-semibold text-gray-500 uppercase">Input Mode:</span>
                <div className="flex bg-gray-100 p-0.5 rounded-lg border border-gray-200">
                    <button
                        type="button"
                        onClick={() => setInputMode('PERCENTAGE')}
                        className={`px-3 py-1.5 text-xs font-bold rounded-md transition-all cursor-pointer ${
                            inputMode === 'PERCENTAGE'
                                ? 'bg-blue-600 text-white shadow-sm'
                                : 'text-gray-600 hover:bg-gray-200'
                        }`}
                    >
                        Percentage / Rule
                    </button>
                    <button
                        type="button"
                        onClick={() => setInputMode('AMOUNT')}
                        className={`px-3 py-1.5 text-xs font-bold rounded-md transition-all cursor-pointer ${
                            inputMode === 'AMOUNT'
                                ? 'bg-blue-600 text-white shadow-sm'
                                : 'text-gray-600 hover:bg-gray-200'
                        }`}
                    >
                        Amount
                    </button>
                </div>
            </div>

            <div className="space-y-2.5">
                {enabledDefs.map((def) => {
                    const item = componentsConfig.components[def.key];
                    const isAuto = item.calcType === 'AUTO';
                    const isFixed = item.calcType === 'FIXED_AMOUNT';
                    const amountVal = Math.round(breakdown.amounts[def.key] || 0);

                    return (
                        <div
                            key={def.key}
                            className={`grid grid-cols-12 gap-3 items-center p-2 -mx-2 rounded-lg transition-colors ${
                                isAuto ? 'bg-blue-50/40' : 'hover:bg-gray-50'
                            }`}
                        >
                            <div className="col-span-5 flex flex-col gap-1">
                                <div className="flex items-center gap-1.5">
                                    <span className="text-sm text-gray-800 font-semibold">{def.label}</span>
                                    {isAuto && (
                                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">
                                            Auto
                                        </span>
                                    )}
                                </div>
                                {!readOnly && def.allowedCalcTypes.length > 1 ? (
                                    <select
                                        value={item.calcType}
                                        onChange={(e) =>
                                            handleCalcTypeChange(def.key, e.target.value as ComponentCalcType)
                                        }
                                        className="w-fit max-w-full text-[11px] font-medium text-blue-700 bg-blue-50/70 border border-blue-200 rounded px-1.5 py-0.5 outline-none focus:border-blue-400"
                                    >
                                        {def.allowedCalcTypes
                                            .filter((ct) => ct !== 'PERCENT_OF_BASIC_DA' || Boolean(componentsConfig.components.da?.enabled))
                                            .map((ct) => (
                                                <option key={ct} value={ct}>
                                                    {CALC_TYPE_LABELS[ct]}
                                                </option>
                                            ))}
                                    </select>
                                ) : (
                                    <span className="text-[11px] text-gray-500 font-medium">
                                        {CALC_TYPE_LABELS[item.calcType]}
                                    </span>
                                )}
                            </div>

                            <div className="col-span-3">
                                {isAuto ? (
                                    <div className="text-center text-xs font-semibold text-blue-600 py-1.5">
                                        Auto
                                    </div>
                                ) : (
                                    <div className="relative">
                                        {isFixed && (
                                            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">
                                                ₹
                                            </span>
                                        )}
                                        <input
                                            type="number"
                                            min="0"
                                            max={isFixed ? undefined : 100}
                                            step="any"
                                            value={item.value}
                                            onChange={(e) => handleValueChange(def.key, e.target.value)}
                                            disabled={(inputMode === 'AMOUNT' && !isFixed) || readOnly}
                                            className={`w-full py-1.5 border border-gray-200 rounded text-center text-sm font-semibold transition-all focus:ring-2 focus:ring-blue-500 ${
                                                isFixed ? 'pl-6 pr-2' : 'pl-2 pr-7'
                                            } ${
                                                (inputMode === 'AMOUNT' && !isFixed) || readOnly
                                                    ? 'bg-gray-50 text-gray-400'
                                                    : 'bg-white text-gray-800 shadow-sm'
                                            }`}
                                        />
                                        {!isFixed && (
                                            <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">
                                                %
                                            </span>
                                        )}
                                    </div>
                                )}
                            </div>

                            <div className="col-span-4 relative">
                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">
                                    ₹
                                </span>
                                <input
                                    type="number"
                                    min="0"
                                    value={amountVal}
                                    onChange={(e) => handleAmountInputChange(def.key, e.target.value)}
                                    disabled={isAuto || inputMode === 'PERCENTAGE' || readOnly}
                                    className={`w-full pl-7 pr-2 py-1.5 border border-gray-200 rounded text-right text-sm font-semibold transition-all focus:ring-2 focus:ring-blue-500 ${
                                        isAuto || inputMode === 'PERCENTAGE' || readOnly
                                            ? 'bg-transparent border-transparent text-gray-800'
                                            : 'bg-white text-gray-800 shadow-sm'
                                    }`}
                                />
                            </div>
                        </div>
                    );
                })}
            </div>

            <div className="mt-4 pt-3 border-t border-gray-200 flex items-center justify-between text-sm font-bold text-gray-900">
                <span>Gross Earnings Total</span>
                <span className={breakdown.exceedsGross ? 'text-red-600' : 'text-blue-700'}>
                    ₹{Math.round(breakdown.totalEarnings).toLocaleString('en-IN')}
                </span>
            </div>
        </div>
    );
};

