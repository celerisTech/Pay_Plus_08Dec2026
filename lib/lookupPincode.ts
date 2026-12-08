export interface PincodeResult {
    state: string;
    district: string;
    city: string;
    country: string;
}

// In-memory cache to prevent repeated network requests for recently typed pincodes
const pincodeCache = new Map<string, PincodeResult>();

/**
 * Looks up Indian Pincode details from official India Post postal API.
 * Free, public, no API key needed, covers all 28 states & 8 Union Territories.
 * 
 * @param pincode 6-digit Indian PIN code
 * @returns PincodeResult with state, district, city, country or null if invalid/not found
 */
export async function lookupPincode(pincode: string): Promise<PincodeResult | null> {
    if (!pincode) return null;
    const cleanPin = pincode.toString().trim().replace(/\D/g, '').slice(0, 6);

    // Indian PIN codes are strictly 6 digits and do not start with 0
    if (!/^[1-9][0-9]{5}$/.test(cleanPin)) {
        return null;
    }

    if (pincodeCache.has(cleanPin)) {
        return pincodeCache.get(cleanPin)!;
    }

    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 4000); // 4-second safety timeout

        const res = await fetch(`https://api.postalpincode.in/pincode/${cleanPin}`, {
            signal: controller.signal,
            headers: {
                'Accept': 'application/json'
            }
        });
        clearTimeout(timeoutId);

        if (!res.ok) return null;

        const data = await res.json();
        if (!Array.isArray(data) || !data[0] || data[0].Status !== 'Success') {
            return null;
        }

        const postOffices = data[0].PostOffice;
        if (!Array.isArray(postOffices) || postOffices.length === 0) {
            return null;
        }

        const primary = postOffices[0];
        const result: PincodeResult = {
            state: (primary.State || '').trim(),
            district: (primary.District || '').trim(),
            city: (primary.Name || '').trim(),
            country: (primary.Country || 'India').trim()
        };

        if (result.state || result.district) {
            pincodeCache.set(cleanPin, result);
            return result;
        }

        return null;
    } catch {
        // Fallback gracefully on timeout, offline, or network error
        return null;
    }
}
