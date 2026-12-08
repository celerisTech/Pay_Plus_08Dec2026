'use client';

import React, { useLayoutEffect, useState } from 'react';

interface EmployeeBottomActionBarProps {
    children: React.ReactNode;
    className?: string;
}

/**
 * Fixed bottom action bar aligned to the #main-content container directly above the StatusBar footer.
 * Adapts automatically when the sidebar expands/collapses or the viewport resizes.
 */
export function EmployeeBottomActionBar({ children, className = '' }: EmployeeBottomActionBarProps) {
    const [bounds, setBounds] = useState<{ left: number; width: number } | null>(null);

    useLayoutEffect(() => {
        const updateBounds = () => {
            const mainEl = document.getElementById('main-content');
            if (!mainEl) return;
            const rect = mainEl.getBoundingClientRect();
            const inset = window.innerWidth < 640 ? 12 : 16;
            const width = Math.max(0, rect.width - inset * 2);
            setBounds({ left: rect.left + inset, width });
        };

        updateBounds();

        const mainEl = document.getElementById('main-content');
        let resizeObserver: ResizeObserver | null = null;
        if (mainEl && typeof ResizeObserver !== 'undefined') {
            resizeObserver = new ResizeObserver(updateBounds);
            resizeObserver.observe(mainEl);
        }

        window.addEventListener('resize', updateBounds);
        return () => {
            window.removeEventListener('resize', updateBounds);
            if (resizeObserver) resizeObserver.disconnect();
        };
    }, []);

    return (
        <div
            className={`fixed z-40 flex flex-wrap justify-between items-center gap-2 sm:gap-3 px-3 sm:px-6 py-2.5 bg-white/95 backdrop-blur border border-gray-300 shadow-2xl rounded-xl ${className}`}
            style={
                bounds
                    ? { bottom: '28px', left: `${bounds.left}px`, width: `${bounds.width}px` }
                    : { bottom: '28px', left: '16px', right: '16px' }
            }
        >
            {children}
        </div>
    );
}
