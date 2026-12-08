/**
 * On-demand loaders for heavy export/import libraries.
 * Keeps jspdf (+ autotable) and xlsx out of page bundles; they load only when the user exports or imports.
 */
export async function loadJsPdf() {
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'),
        import('jspdf-autotable'),
    ]);
    return { jsPDF, autoTable };
}

export function loadXlsx() {
    return import('xlsx');
}

export function loadStyledXlsx() {
    return import('xlsx-js-style');
}
