import React from 'react';

interface SalaryComponentsGridProps {
    data: any;
    inputMode: 'PERCENTAGE' | 'AMOUNT';
    setInputMode: (mode: 'PERCENTAGE' | 'AMOUNT') => void;
    handleChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
    handleAmountChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
    salaryBreakdown: any;
    totalPercent: number;
    onFormulaModeChange?: (mode: 'OLD' | 'NEW') => void;
}

export const SalaryComponentsGrid: React.FC<SalaryComponentsGridProps> = ({
    data,
    inputMode,
    setInputMode,
    handleChange,
    handleAmountChange,
    salaryBreakdown,
    totalPercent,
}) => {
    const isMatched = Math.abs(totalPercent - 100) < 0.01;

    return (
        <div>
            <div className="flex justify-between items-center mb-4">
                <label className="text-sm font-bold text-gray-800">
                    Customize Components
                </label>
                <span className={`text-xs font-bold px-2.5 py-1 rounded-md ${isMatched ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                    Total: {totalPercent.toFixed(2)}%
                </span>
            </div>

            {!isMatched && (
                <p className="text-xs text-red-600 mb-4 font-medium">
                    Total percentage should be 100%. Current total: {totalPercent.toFixed(2)}%
                </p>
            )}

            <div className="grid grid-cols-12 gap-4 mb-4 pb-2 border-b border-gray-100 text-xs font-semibold text-gray-500 uppercase tracking-wider">
                <div className="col-span-5">Component</div>
                <div className="col-span-4 text-center">Percentage</div>
                <div className="col-span-3 text-right">Amount</div>
            </div>

            <div className="flex items-center gap-3 mb-6">
                <span className="text-xs font-semibold text-gray-500 uppercase">Input Mode:</span>
                <div className="flex bg-gray-100 p-0.5 rounded-lg border border-gray-200">
                    <button
                        type="button"
                        onClick={() => setInputMode('PERCENTAGE')}
                        className={`px-3 py-1.5 text-xs font-bold rounded-md transition-all cursor-pointer ${inputMode === 'PERCENTAGE' ? 'bg-purple-600 text-white shadow-sm' : 'text-gray-600 hover:bg-gray-200'}`}
                    >
                        Percentage
                    </button>
                    <button
                        type="button"
                        onClick={() => setInputMode('AMOUNT')}
                        className={`px-3 py-1.5 text-xs font-bold rounded-md transition-all cursor-pointer ${inputMode === 'AMOUNT' ? 'bg-purple-600 text-white shadow-sm' : 'text-gray-600 hover:bg-gray-200'}`}
                    >
                        Amount
                    </button>
                </div>
            </div>

            <div className="space-y-3">
                {[
                    { label: 'Basic Salary', name: 'pr_basic_percent', amountKey: 'basic' },
                    { label: 'HRA', name: 'pr_hra_percent', amountKey: 'hra' },
                    { label: 'DA', name: 'pr_da_percent', amountKey: 'da' },
                    { label: 'LTA', name: 'pr_lta_percent', amountKey: 'lta' },
                    { label: 'Special Allowance', name: 'pr_special_allowance_percent', amountKey: 'specialAllowance' },
                    { label: 'Performance Bonus', name: 'pr_bonus_percent', amountKey: 'bonus' },
                ].map((item) => (
                    <div key={item.name} className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors">
                        <div className="col-span-5 flex flex-col">
                            <span className="text-sm text-gray-700 font-medium">{item.label}</span>
                        </div>
                        <div className="col-span-4 flex items-center justify-center gap-2">
                            <input
                                type="number"
                                step="any"
                                min="0"
                                name={item.name}
                                value={data[item.name] ?? ''}
                                onChange={handleChange}
                                disabled={inputMode === 'AMOUNT'}
                                className={`w-28 px-2 py-1.5 border border-gray-200 rounded text-center text-sm font-semibold transition-all focus:ring-2 focus:ring-purple-500 ${inputMode === 'AMOUNT' ? 'bg-gray-50 text-gray-400' : 'bg-white text-gray-800 shadow-sm'}`}
                            />
                            <span className="text-gray-400 text-xs font-semibold">%</span>
                        </div>
                        <div className="col-span-3 text-right">
                            {inputMode === 'PERCENTAGE' ? (
                                <span className="text-sm font-semibold text-gray-800">
                                    {Math.round(salaryBreakdown?.components?.[item.amountKey] || 0)}
                                </span>
                            ) : (
                                <div className="relative inline-block w-full">
                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">₹</span>
                                    <input
                                        type="number"
                                        step="any"
                                        min="0"
                                        name={item.name}
                                        value={Math.round(salaryBreakdown?.components?.[item.amountKey] || 0)}
                                        onChange={handleAmountChange}
                                        className="w-full pl-7 pr-2 py-1.5 border border-gray-200 rounded text-right text-sm font-semibold transition-all focus:ring-2 focus:ring-purple-500 bg-white text-gray-800 shadow-sm"
                                    />
                                </div>
                            )}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
};
