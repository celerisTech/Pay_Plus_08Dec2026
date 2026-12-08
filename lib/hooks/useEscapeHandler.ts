import { useEffect } from "react";

/**
 * Registers a capture-phase Escape key handler when `enabled` is true.
 * Calling `onEscape` consumes the event so GlobalNavigation does not trigger router.back().
 */
export function useEscapeHandler(enabled: boolean, onEscape: () => void) {
    useEffect(() => {
        if (!enabled) return;

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onEscape();
            }
        };

        window.addEventListener("keydown", handleKeyDown, true);
        return () => window.removeEventListener("keydown", handleKeyDown, true);
    }, [enabled, onEscape]);
}
