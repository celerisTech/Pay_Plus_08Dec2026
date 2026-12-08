import { authenticatedFetch } from './authHelper';

/**
 * Helper: fetch that automatically injects X-Business-Id from localStorage
 * This ensures API calls work correctly on any computer/user.
 */
function fetchWithBusinessId(url, options = {}) {
  return authenticatedFetch(url, options);
}

export async function generateInvoicePDF({
  templateId = null,
  templateType = 'Invoice', // 'Invoice' or 'Purchase Bill'
  billData = {},
  companyData = {},
  templateConfig = null,
  pdfConfig = {} // Paper size, margins, orientation, etc.
}) {
  try {
    // CRITICAL: Always fetch fresh bill data with items to ensure data integrity
    if (billData && billData.id) {
      console.log('PDF Generator - Fetching fresh bill data with items...', {
        billId: billData.id,
        hasItems: !!billData.items,
        itemsLength: billData.items?.length || 0
      });
      const billType = templateType === 'Purchase Bill' ? 'purchases' : (templateType === 'Purchase Order' ? 'purchase-orders' : 'sales');
      try {
        const response = await fetchWithBusinessId(`/api/${billType}/${billData.id}`);
        const result = await response.json();
        if (result.success && result.data) {
          // Validate items structure
          const fetchedItems = result.data.items || [];
          console.log('PDF Generator - Fetched items validation:', {
            itemsLength: fetchedItems.length,
            firstItem: fetchedItems[0] || null,
            firstItemKeys: fetchedItems[0] ? Object.keys(fetchedItems[0]) : [],
            firstItemHasData: fetchedItems[0] ? Object.keys(fetchedItems[0]).length > 0 : false,
            firstItemStringified: fetchedItems[0] ? JSON.stringify(fetchedItems[0]) : 'null'
          });

          // Filter out empty objects and ensure items have required fields
          const validItems = fetchedItems.filter(item => {
            if (!item || typeof item !== 'object') return false;
            const keys = Object.keys(item);
            // Item must have at least one of these fields to be valid
            return keys.length > 0 && (
              item.item_name || item.master_item_name || item.item_code ||
              item.quantity || item.rate || item.purchase_rate
            );
          });

          console.log('PDF Generator - Valid items after filtering:', {
            originalCount: fetchedItems.length,
            validCount: validItems.length,
            filteredOut: fetchedItems.length - validItems.length
          });

          // Replace billData with fresh data and validated items
          billData = {
            ...result.data,
            items: validItems
          };
        }
      } catch (error) {
        console.error('PDF Generator - Error fetching items:', error);
        // If fetch fails, try to use existing items but log warning
        if (!billData.items || billData.items.length === 0) {
          console.warn('PDF Generator - Using billData without items (fetch failed)');
        }
      }
    }

    // Validate billData structure
    console.log('PDF Generator - Final billData check:', {
      hasBillData: !!billData,
      billId: billData?.id,
      hasItems: !!billData?.items,
      itemsType: typeof billData?.items,
      isArray: Array.isArray(billData?.items),
      itemsLength: billData?.items?.length || 0,
      itemsSample: billData?.items?.slice(0, 2) || []
    });

    // Fetch template if templateId is provided
    let template = null;
    if (templateId) {
      const response = await fetchWithBusinessId(`/api/templates/${templateId}`);
      const result = await response.json();
      if (result.success) {
        template = result.data;
      }
    }

    // If no template, fetch default template
    if (!template) {
      const response = await fetchWithBusinessId(`/api/templates?type=${templateType}&activeOnly=true`);
      const result = await response.json();
      if (result.success && result.data.length > 0) {
        template = result.data.find(t => t.is_default) || result.data[0];
      }
    }

    // Merge template config
    const finalTemplateConfig = template?.template_config
      ? { ...template.template_config, ...templateConfig }
      : templateConfig;

    // Fetch company data if not provided
    let finalCompanyData = companyData;
    if (!finalCompanyData || Object.keys(finalCompanyData).length === 0) {
      const response = await fetchWithBusinessId('/api/company');
      const result = await response.json();
      if (result.success && result.data) {
        finalCompanyData = Array.isArray(result.data) ? result.data[0] : result.data;
      }
    }

    // Fetch global settings for custom labels
    let settingsData = {};
    try {
      const response = await fetchWithBusinessId('/api/settings');
      const result = await response.json();
      if (result.success && result.data) {
        settingsData = result.data;
      }
    } catch (error) {
      console.warn('PDF Generator - Failed to fetch settings:', error);
    }

    // Call Puppeteer API to generate PDF
    console.log('PDF Generator - Calling Puppeteer API...', {
      templateId,
      templateType,
      hasBillData: !!billData,
      billId: billData?.id,
      itemsCount: billData?.items?.length || 0
    });

    const response = await fetchWithBusinessId('/api/generate-pdf', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        templateId,
        templateType,
        billData,
        companyData: finalCompanyData,
        templateConfig: finalTemplateConfig,
        pdfConfig,
        settings: settingsData
      })
    });

    console.log('PDF Generator - API Response status:', response.status, response.statusText);
    console.log('PDF Generator - API Response Content-Type:', response.headers.get('Content-Type'));

    // Check if response is OK
    if (!response.ok) {
      // Try to parse as JSON for error message
      let errorMessage = `PDF generation failed: ${response.status} ${response.statusText}`;
      try {
        const errorText = await response.text();
        console.error('PDF Generator - Error response text:', errorText);
        try {
          const errorJson = JSON.parse(errorText);
          errorMessage = errorJson.error || errorMessage;
          if (errorJson.details) {
            console.error('PDF Generator - Error details:', errorJson.details);
            errorMessage += `\n\nDetails: ${errorJson.details}`;
          }
        } catch (parseError) {
          // If JSON parse fails, use the text as error message
          errorMessage = errorText || errorMessage;
        }
      } catch (e) {
        console.error('PDF Generator - Error reading error response:', e);
        // Not JSON, use status text
      }
      throw new Error(errorMessage);
    }

    // Check if response is PDF (binary) or JSON (error)
    const contentType = response.headers.get('Content-Type');
    if (contentType && contentType.includes('application/pdf')) {
      // Response is PDF binary - convert directly to blob
      console.log('PDF Generator - Response is PDF binary, converting to blob...');
      const arrayBuffer = await response.arrayBuffer();
      console.log('PDF Generator - ArrayBuffer received, size:', arrayBuffer.byteLength);

      // Validate PDF buffer
      if (arrayBuffer.byteLength === 0) {
        throw new Error('PDF buffer is empty');
      }

      if (arrayBuffer.byteLength < 100) {
        throw new Error(`PDF buffer is too small (${arrayBuffer.byteLength} bytes). Expected at least 100 bytes.`);
      }

      // Validate PDF magic bytes
      const bytes = new Uint8Array(arrayBuffer);
      const firstBytes = bytes.slice(0, 4);
      const isPDF = firstBytes[0] === 0x25 && firstBytes[1] === 0x50 && firstBytes[2] === 0x44 && firstBytes[3] === 0x46;

      if (!isPDF) {
        console.error('PDF Generator - Magic bytes check failed:', {
          bytes: Array.from(firstBytes).map(b => `0x${b.toString(16).padStart(2, '0')}`).join(' '),
          expected: '0x25 0x50 0x44 0x46 (%PDF)'
        });
        throw new Error('Generated file is not a valid PDF (magic bytes check failed)');
      }

      const blob = new Blob([arrayBuffer], { type: 'application/pdf' });
      console.log('PDF blob created successfully:', {
        size: blob.size,
        type: blob.type,
        isValidPDF: isPDF
      });

      return blob;
    } else {
      // Response is JSON (might be an error or old format)
      const result = await response.json();
      console.log('PDF Generator - API Response (JSON):', {
        success: result.success,
        hasPdf: !!result.pdf,
        error: result.error
      });

      if (!result.success) {
        throw new Error(result.error || 'Failed to generate PDF');
      }

      // If PDF is in JSON, it's the old format - convert from base64
      if (result.pdf && typeof result.pdf === 'string') {
        console.log('PDF Generator - Converting base64 to blob (legacy format)...');
        const base64String = result.pdf.trim().replace(/\s/g, '');

        if (base64String.length < 100) {
          throw new Error(`Base64 string is too short (${base64String.length} chars)`);
        }

        const binaryString = atob(base64String);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
          bytes[i] = binaryString.charCodeAt(i);
        }

        const blob = new Blob([bytes], { type: 'application/pdf' });
        console.log('PDF blob created from base64:', {
          size: blob.size,
          type: blob.type
        });

        return blob;
      }

      throw new Error('PDF data not found in response');
    }
  } catch (error) {
    console.error('Error generating PDF:', error);
    throw error;
  }
}

/**
 * Generate and download PDF
 */
export async function generateAndDownloadPDF(params) {
  try {
    console.log('generateAndDownloadPDF - Starting PDF generation...', {
      hasBillData: !!params.billData,
      hasTemplateId: !!params.templateId,
      templateType: params.templateType
    });

    const blob = await generateInvoicePDF(params);

    console.log('generateAndDownloadPDF - PDF blob received:', {
      hasBlob: !!blob,
      blobSize: blob?.size,
      blobType: blob?.type
    });

    // Validate blob
    if (!blob || blob.size === 0) {
      throw new Error('Generated PDF is empty');
    }

    const filename = params.billData?.sales_bill_no ||
      params.billData?.purchase_bill_no ||
      params.billData?.po_number ||
      `${params.templateType}_${new Date().toISOString().split('T')[0]}.pdf`;

    console.log('generateAndDownloadPDF - Creating download link for filename:', filename);

    // Create download link
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none'; // Hide the link
    document.body.appendChild(link);

    console.log('generateAndDownloadPDF - Triggering download...');
    link.click();

    // Wait a bit before removing to ensure download starts
    setTimeout(() => {
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      console.log('generateAndDownloadPDF - Download link cleaned up');
    }, 200);

    console.log('generateAndDownloadPDF - Download triggered successfully');
  } catch (error) {
    console.error('Error in generateAndDownloadPDF:', error);
    throw error;
  }
}
