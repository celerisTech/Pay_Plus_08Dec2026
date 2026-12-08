'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

const FOCUSABLE_SELECTOR =
    'input:not([type="hidden"]), select, textarea, button, [href], [tabindex]:not([tabindex="-1"])';

const ENTER_SKIP_LABELS = new Set([
    'cancel',
    'cancel edit',
    'close',
    'skip',
    '← prev',
    '← previous step',
    'prev',
    'previous',
    'previous step',
]);

function shouldSkipOnEnter(el: HTMLElement): boolean {
    if (el.getAttribute('data-enter-skip') === 'true') return true;
    if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') {
        const label = (el.textContent || el.getAttribute('aria-label') || '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        if (ENTER_SKIP_LABELS.has(label)) return true;
    }
    return false;
}

function getVisibleFocusableElements(root: ParentNode, skipEnterOnly = false): HTMLElement[] {
    const elements = Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)) as HTMLElement[];
    return elements.filter(el => {
        if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
        if (skipEnterOnly && shouldSkipOnEnter(el)) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        return el.getClientRects().length > 0;
    });
}

function getActiveDialog(): HTMLElement | null {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')) as HTMLElement[];
    for (let i = dialogs.length - 1; i >= 0; i--) {
        const dlg = dialogs[i];
        const style = window.getComputedStyle(dlg);
        if (style.display !== 'none' && style.visibility !== 'hidden' && dlg.getClientRects().length > 0) {
            return dlg;
        }
    }
    return null;
}

export default function GlobalNavigation() {
    const router = useRouter();

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            // Escape Key: Go Back (only if no modal/handler consumed it)
            if (e.key === 'Escape') {
                if (e.defaultPrevented) return;
                e.preventDefault();
                router.back();
                return;
            }

            // Tab Key: Trap focus cleanly inside open modal dialog
            if (e.key === 'Tab') {
                const activeDialog = getActiveDialog();
                if (activeDialog) {
                    const focusables = getVisibleFocusableElements(activeDialog);
                    if (focusables.length > 0) {
                        const activeEl = document.activeElement as HTMLElement | null;
                        const currentIndex = activeEl ? focusables.indexOf(activeEl) : -1;

                        e.preventDefault();
                        if (e.shiftKey) {
                            const prevIdx = currentIndex <= 0 ? focusables.length - 1 : currentIndex - 1;
                            focusables[prevIdx].focus();
                        } else {
                            const nextIdx = currentIndex === -1 || currentIndex >= focusables.length - 1 ? 0 : currentIndex + 1;
                            focusables[nextIdx].focus();
                        }
                    }
                }
                return;
            }

            // Alt Key Combinations for Module Navigation
            if (e.altKey && !e.ctrlKey && !e.metaKey) {
                const routeMap: Record<string, string> = {
                    h: '/',
                    c: '/company',
                    e: '/import?module=employee',
                    a: '/attendance',
                    l: '/import?module=leavetype',
                    s: '/import?module=shift',
                    p: '/payroll',
                    d: '/driver_trips',
                    r: '/rules',
                };
                const targetRoute = routeMap[e.key.toLowerCase()];
                if (targetRoute) {
                    e.preventDefault();
                    router.push(targetRoute);
                    return;
                }
            }

            // Enter Key: Move to next field within active dialog or main content
            if (e.key === 'Enter') {
                const target = e.target as HTMLElement;
                if (!target) return;

                // Allow default behavior for buttons, links, textareas, custom role=button, and search bar
                if (
                    target.tagName === 'BUTTON' ||
                    target.tagName === 'A' ||
                    target.tagName === 'TEXTAREA' ||
                    target.getAttribute('role') === 'button' ||
                    target.getAttribute('data-search-input') === 'true' ||
                    target.closest('[data-search-bar="true"]')
                ) {
                    return;
                }

                e.preventDefault();

                const activeDialog = getActiveDialog();
                const scopeRoot: ParentNode =
                    activeDialog ||
                    (target.closest('#main-content') as HTMLElement | null) ||
                    document.getElementById('main-content') ||
                    document.body;

                const visibleElements = getVisibleFocusableElements(scopeRoot, true);
                const index = visibleElements.indexOf(target);

                if (index > -1 && index < visibleElements.length - 1) {
                    const nextElement = visibleElements[index + 1];
                    nextElement.focus();

                    if (
                        nextElement instanceof HTMLInputElement &&
                        (nextElement.type === 'text' || nextElement.type === 'number')
                    ) {
                        nextElement.select();
                    }
                }
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [router]);

    return null;
}
