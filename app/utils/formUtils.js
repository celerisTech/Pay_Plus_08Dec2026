/**
 * Sanitizes form data by converting null/undefined values to empty strings.
 * This ensures controlled components (inputs, selects) don't become uncontrolled.
 * Preserves arrays and objects but sanitizes their contents shallowly or deeply if needed.
 * For this use case, shallow sanitization of top-level fields is sufficient, 
 * but a robust recursive version is safer for nested data.
 */
export const sanitizeData = (data) => {
    if (data === null || data === undefined) return '';

    if (Array.isArray(data)) {
        return data.map(item => sanitizeData(item));
    }

    if (typeof data === 'object') {
        const sanitized = {};
        for (const key in data) {
            if (Object.prototype.hasOwnProperty.call(data, key)) {
                sanitized[key] = sanitizeData(data[key]);
            }
        }
        return sanitized;
    }

    return data;
};


/**
 * Handles 'Enter' key press to focus the next input field in a form.
 * Should be used in the onKeyDown event of input/select elements.
 */
export const handleEnter = (e) => {
    if (e.key === 'Enter') {
        // Don't move focus if it's a textarea or button (unless we explicitly want to)
        if (e.target.tagName === 'TEXTAREA') return;

        e.preventDefault();
        const form = e.target.closest('form') || e.target.closest('[data-form-container]');
        if (!form) return;

        // Get all focusable elements within the form
        const focusableElements = 'input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])';
        const elements = Array.from(form.querySelectorAll(focusableElements));
        const index = elements.indexOf(e.target);

        if (index > -1 && index < elements.length - 1) {
            const nextElement = elements[index + 1];

            // If the next element is the save/submit button, just focus it
            // or we could potentially submit the form if it's the very last field.
            nextElement.focus();
            if (nextElement.tagName === 'INPUT') {
                nextElement.select(); // Select text for easier editing
            }
        } else if (index === elements.length - 1) {
            // Last element: try to submit the form if it is a real form
            if (form.tagName === 'FORM') {
                form.requestSubmit();
            }
        }
    }
};

