/**
 * Utility functions for navigating to PDF Module from anywhere in the app
 */

/**
 * Navigate to PDF Module with optional bill data
 * @param {Object} options - Navigation options
 * @param {Object} options.billData - Bill data to pass to PDF module
 * @param {String} options.billType - 'Invoice' or 'Purchase Bill'
 * @param {Number} options.templateId - Selected template ID
 */
export function navigateToPDFModule({ billData = null, billType = 'Invoice', templateId = null } = {}) {
  // Store bill data in sessionStorage for PDF module to access
  if (billData) {
    sessionStorage.setItem('pdfBillData', JSON.stringify(billData));
    sessionStorage.setItem('pdfBillType', billType);
    if (templateId) {
      sessionStorage.setItem('pdfTemplateId', String(templateId));
    }
  }

  // Dispatch custom event to trigger menu selection in main page
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('navigateToPDFModule', {
      detail: {
        billId: billData?.id,
        type: billType,
        templateId: templateId
      }
    }));

    // If we're on the main page, trigger menu selection directly
    // Otherwise, navigate to main page
    const currentPath = window.location.pathname;
    if (currentPath === '/' || currentPath === '') {
      // We're on main page - trigger menu selection via event
      // The main page will listen for this event
    } else {
      // Navigate to main page - it will read from sessionStorage
      window.location.href = '/';
    }
  }
}

/**
 * Get stored bill data from sessionStorage (used by PDF Module)
 */
export function getStoredPDFData() {
  if (typeof window === 'undefined') return null;

  try {
    const billData = sessionStorage.getItem('pdfBillData');
    const billType = sessionStorage.getItem('pdfBillType');
    const templateId = sessionStorage.getItem('pdfTemplateId');

    if (billData) {
      const data = {
        billData: JSON.parse(billData),
        billType: billType || 'Invoice',
        templateId: templateId ? parseInt(templateId) : null
      };

      // Clear after reading
      sessionStorage.removeItem('pdfBillData');
      sessionStorage.removeItem('pdfBillType');
      sessionStorage.removeItem('pdfTemplateId');

      return data;
    }
  } catch (error) {
    console.error('Error reading stored PDF data:', error);
  }

  return null;
}

