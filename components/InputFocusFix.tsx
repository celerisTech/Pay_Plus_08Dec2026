'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { fixInputFocus, focusFirstField } from '@/lib/utils/fixInputFocus';

/**
 * InputFocusFix - Ensures that inputs remain clickable and focusable
 * across window reloads and focus changes in Electron.
 * Includes automatic focus on the first field of any page or modal.
 */
export default function InputFocusFix() {
    const pathname = usePathname();

    useEffect(() => {
        // Initial fix
        fixInputFocus();

        // Global click listener to clean up stuck overlays on any click
        const handleGlobalClick = () => {
            // Only run if we actually have stuck elements to avoid performance overhead
            if (document.querySelector('.fixed.inset-0[style*="opacity: 0"], .fixed.inset-0[style*="display: none"], body.modal-open, .MuiBackdrop-root')) {
                fixInputFocus();
            }
        };

        // Mutation Observer to watch for modals being added to the DOM
        const observer = new MutationObserver((mutations) => {
            let shouldFocus = false;
            mutations.forEach(mutation => {
                if (mutation.addedNodes.length > 0) {
                    mutation.addedNodes.forEach(node => {
                        if (node instanceof HTMLElement) {
                            // If a modal or dialog is added, we should try to focus it
                            if (node.getAttribute('role') === 'dialog' ||
                                node.classList.contains('MuiDialog-root') ||
                                (node.classList.contains('fixed') && !node.classList.contains('z-0'))) {
                                shouldFocus = true;
                            }
                        }
                    });
                }
            });

            if (shouldFocus) {
                // Wait for animation
                setTimeout(() => {
                    focusFirstField({ onlyModal: true });
                }, 200);
            }
        });

        // Prevent mouse wheel from inadvertently increasing/decreasing number inputs
        const handleWheel = () => {
            const active = document.activeElement;
            if (active instanceof HTMLInputElement && active.type === 'number') {
                active.blur();
            }
        };

        observer.observe(document.body, { childList: true, subtree: true });

        window.addEventListener('mousedown', handleGlobalClick);
        window.addEventListener('wheel', handleWheel, { passive: true });
        return () => {
            window.removeEventListener('mousedown', handleGlobalClick);
            window.removeEventListener('wheel', handleWheel);
            observer.disconnect();
        };
    }, []);

    // Run fixInputFocus on pathname change to clean up overlays without forcing focus into inputs
    useEffect(() => {
        fixInputFocus();
    }, [pathname]);

    return null;
}
