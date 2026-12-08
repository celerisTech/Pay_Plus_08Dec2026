/**
 * Utility to fix input focus issues
 * Call this function when inputs are not responding to clicks
 */
export function fixInputFocus() {
  // Remove any stuck overlays (Tailwind or Headless UI)
  const stuckOverlays = document.querySelectorAll('.fixed.inset-0[style*="opacity: 0"], .fixed.inset-0[style*="display: none"], .MuiBackdrop-root[style*="opacity: 0"]');
  stuckOverlays.forEach(overlay => {
    const element = overlay as HTMLElement;
    // If it's effectively invisible but still in the DOM, remove it if it has no pointer events
    const style = window.getComputedStyle(element);
    if (style.opacity === '0' || style.display === 'none' || style.pointerEvents === 'none') {
      element.remove();
    }
  });

  // Ensure document and window have focus
  if (typeof window !== 'undefined') {
    window.focus();
    if (document.body) document.body.focus();
  }

  // Force re-enable all inputs
  const inputs = document.querySelectorAll('input, textarea, select');
  inputs.forEach((input) => {
    const element = input as HTMLElement;
    if (element.hasAttribute('disabled')) {
      element.style.cursor = 'not-allowed';
      element.style.pointerEvents = 'auto';
    } else if (element.hasAttribute('readonly')) {
      element.style.cursor = 'default';
      element.style.userSelect = 'text';
      element.style.pointerEvents = 'auto';
    } else {
      element.style.pointerEvents = 'auto';
      if (element instanceof HTMLSelectElement) {
        element.style.userSelect = 'none';
        element.style.cursor = 'pointer';
      } else {
        element.style.userSelect = 'text';
        element.style.cursor = 'text';

        // Re-attach focus event safely for text inputs/textareas only!
        // Do NOT attach focus on mousedown for SELECT as it interrupts native dropdown popup in Chromium
        if (!(element as any)._focusHandlerAttached) {
          element.addEventListener('mousedown', () => {
            element.focus();
          });
          (element as any)._focusHandlerAttached = true;
        }
      }
    }
  });

  // Remove body scroll lock if stuck
  if (document.body.classList.contains('modal-open') || document.body.style.overflow === 'hidden') {
    const hasActiveModal = document.querySelector('[role="dialog"], .MuiDialog-root, .fixed.inset-0:not([style*="display: none"]):not([style*="opacity: 0"])');
    if (!hasActiveModal) {
      document.body.classList.remove('modal-open');
      document.body.style.overflow = '';
      document.body.style.paddingRight = '';
    }
  }

  // If a modal dialog is actively open and has no focused element, focus its primary field
  const activeModal = document.querySelector('[role="dialog"], .MuiDialog-root, .fixed.inset-0:not([style*="display: none"]):not(.z-0)');
  if (activeModal && (document.activeElement === document.body || !document.activeElement)) {
    setTimeout(() => {
      focusFirstField({ onlyModal: true });
    }, 50);
  }
}

/**
 * Finds and focuses the first available input field in the main content or active modal
 */
export function focusFirstField(options?: { onlyModal?: boolean }) {
  if (typeof document === 'undefined') return false;

  // Ensure window itself has focus (crucial for Electron)
  if (typeof window !== 'undefined') window.focus();

  // Try different selectors - Prioritize Modal content if one is open
  const modalSelectors = [
    '[role="dialog"]',
    '.MuiDialog-root',
    '.fixed.inset-0:not([style*="display: none"]):not(.z-0)'
  ];

  const pageSelectors = [
    '#main-content',
    'main',
    '#root',
    '#__next',
    'body'
  ];

  // Try modal selectors first
  for (const selector of modalSelectors) {
    const container = document.querySelector(selector);
    if (!container) continue;

    // Look for various input types, prioritizing autoFocus, then text inputs/textareas, then dropdowns, then action buttons
    const firstInput = (container.querySelector('input[autoFocus]') ||
      container.querySelector('input:not([type="hidden"]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly])') ||
      container.querySelector('select:not([disabled])') ||
      container.querySelector('button.primary-action')) as HTMLElement;

    if (firstInput) {
      // If it's a hidden or zero-size element, it might be a component that renders the real input later
      const rect = firstInput.getBoundingClientRect();
      if (rect.height > 0 || rect.width > 0 || firstInput.tagName === 'SELECT') {
        try {
          firstInput.focus({ preventScroll: true });

          // Select text for easier editing if it's an input
          if (firstInput instanceof HTMLInputElement &&
            (['text', 'search', 'number', 'email', 'tel'].includes(firstInput.type))) {
            firstInput.select();
          }
          return true;
        } catch (e) {
          console.warn('Focus failed', e);
        }
      }
    }
  }

  // If onlyModal option is true, do not fall back to page selectors
  if (options?.onlyModal) {
    return false;
  }

  // Try page selectors
  for (const selector of pageSelectors) {
    const container = document.querySelector(selector);
    if (!container) continue;

    const firstInput = (container.querySelector('input[autoFocus]') ||
      container.querySelector('input:not([type="hidden"]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly])') ||
      container.querySelector('select:not([disabled])') ||
      container.querySelector('button.primary-action')) as HTMLElement;

    if (firstInput) {
      const rect = firstInput.getBoundingClientRect();
      if (rect.height > 0 || rect.width > 0 || firstInput.tagName === 'SELECT') {
        try {
          firstInput.focus({ preventScroll: true });

          if (firstInput instanceof HTMLInputElement &&
            (['text', 'search', 'number', 'email', 'tel'].includes(firstInput.type))) {
            firstInput.select();
          }
          return true;
        } catch (e) {
          console.warn('Focus failed', e);
        }
      }
    }
  }

  return false;
}

/**
 * Specifically focuses the element with the .primary-action class (e.g., "+ Add" button)
 */
export function focusOnPrimary() {
  if (typeof document === 'undefined') return;
  const primary = document.querySelector('.primary-action') as HTMLElement;
  if (primary) {
    try {
      primary.focus();
      return true;
    } catch (e) {
      console.warn('Primary focus failed', e);
    }
  }
  return false;
}

/**
 * Global enforcement for clicks
 */
if (typeof window !== 'undefined') {
  window.addEventListener('mousedown', (e) => {
    const target = e.target as HTMLElement;
    // Exclude SELECT so native dropdown activation is not disrupted in Chromium
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      if (!target.hasAttribute('disabled') && !target.hasAttribute('readonly')) {
        // Force focus immediately on mousedown to bypass any blockers
        target.focus();
      }
    }
  }, true); // Use capture phase to beat any overlays
}

/**
 * Auto-fix on page load and visibility change
 */
if (typeof window !== 'undefined') {
  // Fix on page load
  window.addEventListener('load', fixInputFocus);

  // Fix when page becomes visible (tab switch)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      setTimeout(fixInputFocus, 100);
    }
  });

  // Fix on focus (when clicking back into window)
  window.addEventListener('focus', () => {
    setTimeout(() => {
      fixInputFocus();
    }, 100);
  });

  // Global listener for keydown to restore focus if lost
  window.addEventListener('keydown', (e) => {
    // If user presses a key but nothing has focus, find the best place
    if (document.activeElement === document.body || !document.activeElement) {
      // Only for alphanumeric keys or search shortcuts
      if (e.key.length === 1 || e.key === 'Slash') {
        focusFirstField();
      }
    }
  });
}

