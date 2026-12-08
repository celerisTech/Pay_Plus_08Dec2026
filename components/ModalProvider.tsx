"use client";

import React, { createContext, useContext, useState, useCallback, useEffect, ReactNode } from "react";
import { X, AlertCircle, CheckCircle, Info, HelpCircle, AlertTriangle } from "lucide-react";

type ModalType = "alert" | "confirm" | "success" | "error" | "info" | "prompt" | "warning";

interface ModalOptions {
    title?: string;
    message: string;
    type?: ModalType;
    confirmText?: string;
    cancelText?: string;
    defaultValue?: string;
}

interface ModalContextType {
    showAlert: (message: string, type?: ModalType, title?: string, cancelText?: string) => Promise<void>;
    showConfirm: (message: string, title?: string, confirmText?: string, cancelText?: string) => Promise<boolean>;
    showPrompt: (message: string, defaultValue?: string, title?: string) => Promise<string | null>;
}

const ModalContext = createContext<ModalContextType | undefined>(undefined);

export const useModal = () => {
    const context = useContext(ModalContext);
    if (!context) throw new Error("useModal must be used within ModalProvider");
    return context;
};

export const ModalProvider = ({ children }: { children: ReactNode }) => {
    const [isOpen, setIsOpen] = useState(false);
    const [config, setConfig] = useState<ModalOptions | null>(null);
    const [inputValue, setInputValue] = useState("");
    const [resolver, setResolver] = useState<{ resolve: (value: any) => void } | null>(null);

    const showAlert = useCallback((message: string, type: ModalType = "alert", title?: string, cancelText?: string) => {
        return new Promise<void>((resolve) => {
            let defaultTitle = 'Alert';
            if (type === 'error') defaultTitle = 'Error';
            if (type === 'success') defaultTitle = 'Success';
            if (type === 'info') defaultTitle = 'Notice';
            if (type === 'warning') defaultTitle = 'Warning';

            setConfig({
                message,
                type,
                title: title || defaultTitle,
                confirmText: "OK",
                cancelText: cancelText && cancelText.trim() ? cancelText : undefined,
            });
            setResolver({ resolve: () => resolve() });
            setIsOpen(true);
        });
    }, []);

    const showConfirm = useCallback((
        message: string,
        title: string = "Please Confirm",
        confirmText: string = "OK",
        cancelText: string = "Cancel"
    ) => {
        return new Promise<boolean>((resolve) => {
            setConfig({
                message,
                type: "confirm",
                title,
                confirmText,
                cancelText,
            });
            setResolver({ resolve: resolve as any });
            setIsOpen(true);
        });
    }, []);

    const showPrompt = useCallback((message: string, defaultValue: string = "", title: string = "Input Required") => {
        return new Promise<string | null>((resolve) => {
            setConfig({
                message,
                type: "prompt",
                title,
                confirmText: "Submit",
                cancelText: "Cancel",
                defaultValue,
            });
            setInputValue(defaultValue);
            setResolver({ resolve });
            setIsOpen(true);
        });
    }, []);

    const handleConfirm = () => {
        setIsOpen(false);
        if (resolver) {
            if (config?.type === "confirm") resolver.resolve(true);
            else if (config?.type === "prompt") resolver.resolve(inputValue);
            else resolver.resolve(undefined);
        }
    };

    const handleCancel = useCallback(() => {
        setIsOpen(false);
        if (resolver) {
            if (config?.type === "confirm") resolver.resolve(false);
            else if (config?.type === "prompt") resolver.resolve(null);
            else resolver.resolve(undefined);
        }
    }, [resolver, config]);

    useEffect(() => {
        if (!isOpen) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                handleCancel();
            }
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [isOpen, handleCancel]);

    return (
        <ModalContext.Provider value={{ showAlert, showConfirm, showPrompt }}>
            {children}
            {isOpen && config && (
                <div 
                    className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 backdrop-blur-sm transition-opacity p-4"
                    onClick={handleCancel}
                >
                    <div
                        className={`bg-white rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden animate-in fade-in zoom-in-95 duration-200 font-sans border ${
                            config.type === 'warning' ? 'border-amber-200' :
                            config.type === 'error' ? 'border-red-200' :
                            config.type === 'success' ? 'border-emerald-200' :
                            'border-gray-200'
                        }`}
                        role="dialog"
                        aria-modal="true"
                        style={{ fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className={`p-4 border-b flex justify-between items-start ${
                            config.type === 'warning' ? 'bg-gradient-to-r from-amber-50 to-orange-50 border-amber-200' :
                            config.type === 'error' ? 'bg-red-50/80 border-red-200' :
                            config.type === 'success' ? 'bg-emerald-50/80 border-emerald-200' :
                            config.type === 'confirm' ? 'bg-indigo-50/80 border-indigo-200' :
                            'bg-gray-50 border-gray-200'
                        }`}>
                            <div className="flex items-center gap-2.5">
                                {config.type === 'warning' && (
                                    <div className="w-8 h-8 rounded-full bg-amber-100 border border-amber-300 flex items-center justify-center flex-shrink-0 text-amber-600 shadow-sm">
                                        <AlertTriangle className="w-4 h-4" />
                                    </div>
                                )}
                                {config.type === 'error' && (
                                    <div className="w-8 h-8 rounded-full bg-red-100 border border-red-200 flex items-center justify-center flex-shrink-0 text-red-600 shadow-sm">
                                        <AlertCircle className="w-4 h-4" />
                                    </div>
                                )}
                                {config.type === 'success' && (
                                    <div className="w-8 h-8 rounded-full bg-emerald-100 border border-emerald-200 flex items-center justify-center flex-shrink-0 text-emerald-600 shadow-sm">
                                        <CheckCircle className="w-4 h-4" />
                                    </div>
                                )}
                                {config.type === 'confirm' && (
                                    <div className="w-8 h-8 rounded-full bg-indigo-100 border border-indigo-200 flex items-center justify-center flex-shrink-0 text-indigo-600 shadow-sm">
                                        <HelpCircle className="w-4 h-4" />
                                    </div>
                                )}
                                {(config.type === 'alert' || config.type === 'info') && (
                                    <div className="w-8 h-8 rounded-full bg-blue-100 border border-blue-200 flex items-center justify-center flex-shrink-0 text-blue-600 shadow-sm">
                                        <Info className="w-4 h-4" />
                                    </div>
                                )}
                                <h3 className={`text-base font-semibold ${
                                    config.type === 'warning' ? 'text-amber-950' :
                                    config.type === 'error' ? 'text-red-950' :
                                    config.type === 'success' ? 'text-emerald-950' :
                                    config.type === 'confirm' ? 'text-indigo-950' :
                                    'text-gray-900'
                                }`}>
                                    {config.title}
                                </h3>
                            </div>
                            <button
                                onClick={handleCancel}
                                className={`rounded-full transition-colors p-1.5 ${
                                    config.type === 'warning' ? 'text-amber-600/70 hover:text-amber-900 hover:bg-amber-100' :
                                    config.type === 'error' ? 'text-red-500 hover:text-red-800 hover:bg-red-100' :
                                    config.type === 'success' ? 'text-emerald-500 hover:text-emerald-800 hover:bg-emerald-100' :
                                    'text-gray-400 hover:text-gray-600 hover:bg-gray-100'
                                }`}
                            >
                                <X size={18} />
                            </button>
                        </div>
                        <div className="p-5">
                            {config.type === 'warning' ? (
                                <div className="bg-amber-50/80 border border-amber-200/90 rounded-xl p-3.5 flex items-start gap-3">
                                    <AlertTriangle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
                                    <div className="text-sm text-amber-950 leading-relaxed font-medium whitespace-pre-wrap">
                                        {config.message}
                                    </div>
                                </div>
                            ) : (
                                <p className="text-sm text-gray-700 whitespace-pre-wrap leading-relaxed">{config.message}</p>
                            )}
                            {config.type === "prompt" && (
                                <input
                                    type="text"
                                    value={inputValue}
                                    onChange={(e) => setInputValue(e.target.value)}
                                    className="mt-4 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-500 outline-none transition-shadow"
                                    autoFocus
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleConfirm();
                                        if (e.key === 'Escape') handleCancel();
                                    }}
                                />
                            )}
                        </div>
                        <div className={`p-4 flex justify-end gap-3 rounded-b-2xl ${
                            config.type === 'warning' ? 'bg-amber-50/40 border-t border-amber-100' :
                            config.type === 'error' ? 'bg-red-50/30 border-t border-red-100' :
                            'bg-gray-50 border-t border-gray-100'
                        }`}>
                            {config.cancelText && (
                                <button
                                    type="button"
                                    data-enter-skip="true"
                                    onClick={handleCancel}
                                    className={`px-5 py-2 bg-white border rounded-xl text-sm font-medium transition-all shadow-sm ${
                                        config.type === 'warning' ? 'border-amber-200 text-amber-900 hover:bg-amber-50' :
                                        'border-gray-300 text-gray-700 hover:bg-gray-50 hover:text-gray-900'
                                    }`}
                                >
                                    {config.cancelText}
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={handleConfirm}
                                className={`px-5 py-2 rounded-xl text-sm font-semibold text-white transition-all shadow-sm ${
                                    config.type === 'warning' ? 'bg-amber-500 hover:bg-amber-600 active:bg-amber-700 shadow-amber-300/40' :
                                    config.type === 'error' ? 'bg-red-600 hover:bg-red-700 active:bg-red-800 shadow-red-200' :
                                    config.type === 'success' ? 'bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 shadow-emerald-200' :
                                    config.type === 'confirm' ? 'bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 shadow-indigo-200' :
                                    'bg-gray-800 hover:bg-gray-900'
                                }`}
                                autoFocus
                            >
                                {config.confirmText}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </ModalContext.Provider>
    );
};
