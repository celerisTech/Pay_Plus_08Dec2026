/**
 * MSG91 WhatsApp API Utility
 * Service for sending outbound WhatsApp messages using MSG91 Flow API & WhatsApp API v5.
 */

export interface WhatsAppAlertOptions {
  /** Recipient mobile number (10-digit or with 91 country code) */
  toMobileNumber: string;
  /** {{1}} Recipient Name (e.g. "John Doe") */
  name?: string;
  /** Dynamic Field 1: Mess Mobile Number */
  messMobileNumber?: string;
  /** Dynamic Field 2: Time (e.g. "06:30 PM" or "2026-08-07 10:20:00") */
  time?: string;
  /** {{2}} Custom event/notice description (e.g. "your mess punch entry has been recorded") */
  notice?: string;
  /** {{3}} Custom details block override (if not provided, built dynamically from messMobileNumber & time) */
  details?: string;
  /** {{4}} Contact number / support line for assistance (defaults to MSG91_INTEGRATED_NUMBER) */
  contactNumber?: string;
  /** PDF Document attachment URL for sending PDF document via WhatsApp */
  documentUrl?: string;
  /** PDF Document filename (e.g. "Salary_Slip_Aug_2026.pdf") */
  documentFilename?: string;
  /** Custom MSG91 WhatsApp Template Name override */
  templateName?: string;
  /** Set to true to send header_1 document component if template supports document headers */
  sendAsNativeDocument?: boolean;
}

export interface MSG91WhatsAppResponse {
  success: boolean;
  data?: any;
  error?: string;
}

/**
 * Format mobile number to ensure proper format for MSG91 (e.g., 919876543210)
 */
export function formatMobileNumber(phone: string): string {
  if (!phone) return "";
  const cleanNumber = phone.toString().replace(/\D/g, "");
  if (cleanNumber.length === 10) {
    return `91${cleanNumber}`;
  }
  return cleanNumber;
}

/**
 * Send WhatsApp General Alert message using MSG91 API
 */
export async function sendWhatsAppGeneralAlert(
  options: WhatsAppAlertOptions
): Promise<MSG91WhatsAppResponse> {
  try {
    const authKey = process.env.MSG91_AUTH_KEY?.trim();
    const integratedNumber = process.env.MSG91_INTEGRATED_NUMBER?.trim();
    const templateName = options.templateName || process.env.MSG91_TEMPLATE_NAME || "general_alert_text";
    const templateLanguage = process.env.MSG91_TEMPLATE_LANGUAGE || "en";
    const templateNamespace = process.env.MSG91_TEMPLATE_NAMESPACE?.trim();

    if (!authKey || !integratedNumber) {
      throw new Error("MSG91_AUTH_KEY and MSG91_INTEGRATED_NUMBER must be configured in server environment.");
    }

    const recipient = formatMobileNumber(options.toMobileNumber);
    if (!recipient) {
      throw new Error("Invalid recipient mobile number.");
    }

    // Dynamic field values
    const name = (options.name || "Customer").replace(/[\r\n]+/g, " ");
    const notice = (
      options.notice || "your mess attendance activity has been recorded."
    ).replace(/[\r\n]+/g, " ");

    const messMobile = (options.messMobileNumber || "N/A").replace(/[\r\n]+/g, " ");
    const timeVal = (options.time || new Date().toLocaleString()).replace(/[\r\n]+/g, " ");

    const details = (
      options.details || `Mess Mobile: ${messMobile}, Time: ${timeVal}`
    ).replace(/[\r\n]+/g, " ");

    const rawContact =
      options.contactNumber ||
      integratedNumber;

    let contact = rawContact;
    if (contact && !contact.startsWith("http://") && !contact.startsWith("https://")) {
      contact = formatMobileNumber(contact) || integratedNumber;
    }

    // Outbound WhatsApp Bulk API v5
    const apiUrl =
      process.env.MSG91_WHATSAPP_URL ||
      "https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/";

    const componentsObj: any = {};

    // Attach Document Header only if template is general_alert or sendAsNativeDocument is enabled
    if (templateName === "general_alert" || options.sendAsNativeDocument) {
      const docUrl =
        options.documentUrl ||
        process.env.MSG91_DEFAULT_DOCUMENT_URL ||
        "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf";

      componentsObj.header_1 = {
        filename: options.documentFilename || "Report.pdf",
        type: "document",
        value: docUrl,
      };
    }

    componentsObj.body_1 = {
      type: "text",
      value: name,
    };
    componentsObj.body_2 = {
      type: "text",
      value: notice,
    };
    componentsObj.body_3 = {
      type: "text",
      value: details,
    };
    componentsObj.body_4 = {
      type: "text",
      value: contact,
    };

    const payload = {
      integrated_number: integratedNumber,
      content_type: "template",
      payload: {
        messaging_product: "whatsapp",
        to: recipient,
        type: "template",
        template: {
          name: templateName,
          language: {
            code: templateLanguage,
            policy: "deterministic",
          },
          namespace: templateNamespace,
          to_and_components: [
            {
              to: [recipient],
              components: componentsObj,
            },
          ],
        },
      },
    };

    const response = await fetch(apiUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        authkey: authKey,
      },
      body: JSON.stringify(payload),
    });

    const responseData = await response.json();

    if (
      !response.ok ||
      responseData.type === "error" ||
      responseData.status === "error" ||
      responseData.status === "fail" ||
      responseData.hasError === true
    ) {
      const rawError =
        (typeof responseData.errors === "string" && responseData.errors) ||
        (typeof responseData.message === "string" && responseData.message) ||
        (typeof responseData.error === "string" && responseData.error) ||
        "Failed to send WhatsApp message";

      const friendlyError = /no subscription assigned/i.test(rawError)
        ? "WhatsApp subscription is not active for this sender number. Please activate or renew your WhatsApp plan."
        : rawError;

      return {
        success: false,
        error: friendlyError,
        data: responseData,
      };
    }

    return {
      success: true,
      data: responseData,
    };
  } catch (error: any) {
    console.error("MSG91 WhatsApp API Error:", error);
    return {
      success: false,
      error: error.message || "Failed to send WhatsApp message",
    };
  }
}
