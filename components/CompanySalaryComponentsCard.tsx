import React from 'react';
import {
    CALC_TYPE_LABELS,
    CompanySalaryComponentsConfig,
    ComponentCalcType,
    SALARY_COMPONENT_DEFINITIONS,
    SalaryComponentKey,
    validateCompanySalaryComponentsConfig,
} from '@/lib/salary-components-config';

interface CompanySalaryComponentsCardProps {
    config: CompanySalaryComponentsConfig;
    onChange?: (next: CompanySalaryComponentsConfig) => void;
    readOnly?: boolean;
}

export const CompanySalaryComponentsCard: React.FC<CompanySalaryComponentsCardProps> = ({
    config,
    onChange,
    readOnly = false,
}) => {
    const validation = validateCompanySalaryComponentsConfig(config);

    const handleToggle = (key: SalaryComponentKey, enabled: boolean) => {
        if (!onChange || readOnly) return;
        const current = config.components[key];
        const nextComponents = {
            ...config.components,
            [key]: {
                ...current,
                enabled: current.required ? true : enabled,
            },
        };
        // If DA is disabled, switch any '% of Basic + DA' rules to '% of Basic' to avoid confusion
        if (key === 'da' && !enabled) {
            for (const def of SALARY_COMPONENT_DEFINITIONS) {
                if (nextComponents[def.key]?.calcType === 'PERCENT_OF_BASIC_DA') {
                    nextComponents[def.key] = {
                        ...nextComponents[def.key],
                        calcType: 'PERCENT_OF_BASIC',
                    };
                }
            }
        }
        onChange({
            ...config,
            components: nextComponents,
        });
    };

    const handleCalcTypeChange = (key: SalaryComponentKey, calcType: ComponentCalcType) => {
        if (!onChange || readOnly) return;
        const current = config.components[key];
        onChange({
            ...config,
            components: {
                ...config.components,
                [key]: {
                    ...current,
                    calcType,
                    value: calcType === 'AUTO' ? 0 : current.value,
                },
            },
        });
    };

    const handleValueChange = (key: SalaryComponentKey, rawVal: string) => {
        if (!onChange || readOnly) return;
        const parsed = rawVal === '' ? 0 : Math.max(0, parseFloat(rawVal) || 0);
        const current = config.components[key];
        onChange({
            ...config,
            components: {
                ...config.components,
                [key]: {
                    ...current,
                    value: parsed,
                },
            },
        });
    };

    if (readOnly) {
        const enabledItems = SALARY_COMPONENT_DEFINITIONS.filter(
            (def) => config.components[def.key]?.enabled
        );
        return (
            <div className="mt-4 pt-3.5 border-t border-gray-200">
                <label className="block text-sm font-bold text-gray-800 mb-2">
                    Salary Structure Components
                </label>
                {enabledItems.length === 0 ? (
                    <span className="text-gray-500 text-sm">Default legacy components</span>
                ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {enabledItems.map((def) => {
                            const item = config.components[def.key];
                            const valDisplay =
                                item.calcType === 'AUTO'
                                    ? 'Auto Balance'
                                    : item.calcType === 'FIXED_AMOUNT'
                                        ? `₹${Number(item.value || 0).toLocaleString('en-IN')}`
                                        : `${item.value}% (${CALC_TYPE_LABELS[item.calcType]})`;
                            return (
                                <div
                                    key={def.key}
                                    className="flex items-center justify-between px-3 py-2 text-sm bg-blue-50/70 text-blue-900 border border-blue-200 rounded"
                                >
                                    <span className="font-semibold">{def.label}</span>
                                    <span className="text-xs font-medium text-blue-700">{valDisplay}</span>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className="mt-4 pt-3.5 border-t border-gray-200">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 mb-2">
                <label className="block text-sm font-bold text-gray-800">
                    Salary Structure Components
                </label>
                <span className="text-xs text-gray-500">
                    Configure enabled earning components &amp; default calculation rules for new salary structures
                </span>
            </div>

            {!validation.valid && (
                <div className="mb-3 px-3 py-2 rounded border border-red-200 bg-red-50 text-xs text-red-700 font-medium">
                    {validation.errors[0]}
                </div>
            )}

            <div className="overflow-x-auto border border-gray-200 rounded-md bg-white">
                <table className="w-full text-sm text-left">
                    <thead className="bg-blue-50/70 text-xs font-bold text-gray-700 uppercase border-b border-gray-200">
                        <tr>
                            <th className="px-3 py-2 w-14 text-center">Enable</th>
                            <th className="px-3 py-2">Component</th>
                            <th className="px-3 py-2">Calculation Method</th>
                            <th className="px-3 py-2 w-40">Default Value</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                        {SALARY_COMPONENT_DEFINITIONS.map((def) => {
                            const item = config.components[def.key];
                            const isEnabled = Boolean(item?.enabled);
                            const isAuto = item?.calcType === 'AUTO';
                            const isFixed = item?.calcType === 'FIXED_AMOUNT';
                            return (
                                <tr
                                    key={def.key}
                                    className={isEnabled ? 'bg-white' : 'bg-gray-50/60 text-gray-400'}
                                >
                                    <td className="px-3 py-2 text-center">
                                        <input
                                            type="checkbox"
                                            checked={isEnabled}
                                            disabled={Boolean(def.required)}
                                            onChange={(e) => handleToggle(def.key, e.target.checked)}
                                            className="w-4 h-4 accent-blue-600 rounded cursor-pointer disabled:cursor-not-allowed"
                                        />
                                    </td>
                                    <td className="px-3 py-2 font-medium text-gray-800">
                                        <span>{def.label}</span>
                                        {def.required && (
                                            <span className="ml-2 text-[11px] font-semibold px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                                                Required
                                            </span>
                                        )}
                                    </td>
                                    <td className="px-3 py-2">
                                        {def.allowedCalcTypes.length <= 1 ? (
                                            <span className="inline-block px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50/70 border border-blue-200 rounded">
                                                {CALC_TYPE_LABELS[item?.calcType || def.defaultCalcType]}
                                            </span>
                                        ) : (
                                            <select
                                                value={item?.calcType || def.defaultCalcType}
                                                disabled={!isEnabled}
                                                onChange={(e) =>
                                                    handleCalcTypeChange(def.key, e.target.value as ComponentCalcType)
                                                }
                                                className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white disabled:bg-gray-100 disabled:text-gray-400 focus:border-blue-500 outline-none"
                                            >
                                                {def.allowedCalcTypes
                                                    .filter((ct) => ct !== 'PERCENT_OF_BASIC_DA' || Boolean(config.components.da?.enabled))
                                                    .map((ct) => (
                                                        <option key={ct} value={ct}>
                                                            {CALC_TYPE_LABELS[ct]}
                                                        </option>
                                                    ))}
                                            </select>
                                        )}
                                    </td>
                                    <td className="px-3 py-2">
                                        {isAuto ? (
                                            <span className="inline-block px-2.5 py-1 text-xs font-semibold rounded bg-blue-50 text-blue-700 border border-blue-200">
                                                Auto Balance
                                            </span>
                                        ) : (
                                            <div className="relative flex items-center">
                                                {isFixed && (
                                                    <span className="absolute left-2.5 text-xs font-bold text-gray-500">
                                                        ₹
                                                    </span>
                                                )}
                                                <input
                                                    type="number"
                                                    min="0"
                                                    max={isFixed ? undefined : 100}
                                                    step="any"
                                                    disabled={!isEnabled}
                                                    value={item?.value ?? 0}
                                                    onChange={(e) => handleValueChange(def.key, e.target.value)}
                                                    className={`w-full py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white disabled:bg-gray-100 disabled:text-gray-400 focus:border-blue-500 outline-none ${
                                                        isFixed ? 'pl-6 pr-2.5' : 'pl-2.5 pr-7'
                                                    }`}
                                                />
                                                {!isFixed && (
                                                    <span className="absolute right-2.5 text-xs font-bold text-gray-500">
                                                        %
                                                    </span>
                                                )}
                                            </div>
                                        )}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </div>
    );
};

