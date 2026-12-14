'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { authenticatedFetch } from '@/app/utils/authHelper';

export type CalcToggleMode = 'monthly' | 'weekly' | 'daily' | 'hourly';

export interface CalcToggles {
    includeOT: boolean;
    includeAdvanceGiven: boolean;
    includeAdvanceDeduction: boolean;
}

const DEFAULT_TOGGLES: CalcToggles = {
    includeOT: false,
    includeAdvanceGiven: false,
    includeAdvanceDeduction: false,
};

function getStorageKey(companyId: string | number | null | undefined, mode: CalcToggleMode): string {
    return `payplus_calc_toggles_${companyId || 'default'}_${mode}`;
}

function readLocalToggles(companyId: string | number | null | undefined, mode: CalcToggleMode): CalcToggles {
    if (typeof window === 'undefined') return DEFAULT_TOGGLES;
    try {
        const raw = localStorage.getItem(getStorageKey(companyId, mode));
        if (!raw) return DEFAULT_TOGGLES;
        const parsed = JSON.parse(raw);
        return {
            includeOT: Boolean(parsed?.includeOT),
            includeAdvanceGiven: Boolean(parsed?.includeAdvanceGiven),
            includeAdvanceDeduction: Boolean(parsed?.includeAdvanceDeduction),
        };
    } catch {
        return DEFAULT_TOGGLES;
    }
}

function writeLocalToggles(
    companyId: string | number | null | undefined,
    mode: CalcToggleMode,
    toggles: CalcToggles
) {
    if (typeof window === 'undefined') return;
    try {
        localStorage.setItem(getStorageKey(companyId, mode), JSON.stringify(toggles));
    } catch {}
}

export function usePayrollCalcToggles(
    companyId: string | number | null | undefined,
    mode: CalcToggleMode
) {
    const [toggles, setToggles] = useState<CalcToggles>(() => readLocalToggles(companyId, mode));
    const latestTogglesRef = useRef<CalcToggles>(toggles);
    const hasExplicitUpdateRef = useRef<boolean>(false);

    useEffect(() => {
        latestTogglesRef.current = toggles;
    }, [toggles]);

    useEffect(() => {
        if (!companyId) return;
        let cancelled = false;
        hasExplicitUpdateRef.current = false;

        const local = readLocalToggles(companyId, mode);
        Promise.resolve().then(() => {
            if (!cancelled && !hasExplicitUpdateRef.current) setToggles(local);
        });

        authenticatedFetch(`/api/payroll/calc-preferences?companyId=${encodeURIComponent(String(companyId))}&mode=${mode}`)
            .then((res) => (res.ok ? res.json() : null))
            .then((json) => {
                if (cancelled || !json?.success || !json?.data) return;
                if (hasExplicitUpdateRef.current) return;
                const serverToggles: CalcToggles = {
                    includeOT: Boolean(json.data.includeOT),
                    includeAdvanceGiven: Boolean(json.data.includeAdvanceGiven),
                    includeAdvanceDeduction: Boolean(json.data.includeAdvanceDeduction),
                };
                setToggles(serverToggles);
                writeLocalToggles(companyId, mode, serverToggles);
            })
            .catch(() => {});

        return () => {
            cancelled = true;
        };
    }, [companyId, mode]);

    const updateToggle = useCallback(
        (key: keyof CalcToggles, value: boolean) => {
            hasExplicitUpdateRef.current = true;
            const next: CalcToggles = {
                ...latestTogglesRef.current,
                [key]: value,
            };
            latestTogglesRef.current = next;
            setToggles(next);
            writeLocalToggles(companyId, mode, next);

            if (companyId) {
                authenticatedFetch('/api/payroll/calc-preferences', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        companyId: Number(companyId),
                        mode,
                        ...next,
                    }),
                }).catch(() => {});
            }
        },
        [companyId, mode]
    );

    const setIncludeOT = useCallback((val: boolean) => updateToggle('includeOT', val), [updateToggle]);
    const setIncludeAdvanceGiven = useCallback((val: boolean) => updateToggle('includeAdvanceGiven', val), [updateToggle]);
    const setIncludeAdvanceDeduction = useCallback((val: boolean) => updateToggle('includeAdvanceDeduction', val), [updateToggle]);

    return {
        includeOT: toggles.includeOT,
        includeAdvanceGiven: toggles.includeAdvanceGiven,
        includeAdvanceDeduction: toggles.includeAdvanceDeduction,
        setIncludeOT,
        setIncludeAdvanceGiven,
        setIncludeAdvanceDeduction,
    };
}
