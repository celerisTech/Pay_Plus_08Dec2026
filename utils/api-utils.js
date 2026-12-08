/**
 * API Utility Functions
 */

/**
 * Fetch JSON with retry logic
 * @param {string} url - API endpoint URL
 * @param {object} options - Fetch options
 * @param {number} retries - Number of retries (default: 3)
 * @param {number} backoff - Backoff time in ms (default: 1000)
 */
export async function fetchJSONWithRetry(url, options = {}, retries = 3, backoff = 1000) {
    try {
        const response = await fetch(url, options);

        if (!response.ok) {
            // Only retry on 5xx errors or network issues
            if (response.status >= 500 && retries > 0) {
                console.warn(`API request failed with status ${response.status}. Retrying in ${backoff}ms...`);
                await new Promise(resolve => setTimeout(resolve, backoff));
                return fetchJSONWithRetry(url, options, retries - 1, backoff * 2);
            }

            const errorData = await response.json().catch(() => ({}));
            throw {
                status: response.status,
                message: errorData.message || 'API request failed',
                data: errorData
            };
        }

        const data = await response.json();
        return { success: true, data };

    } catch (error) {
        if (retries > 0 && !(error.status >= 400 && error.status < 500)) {
            console.warn(`API request failed: ${error.message}. Retrying in ${backoff}ms...`);
            await new Promise(resolve => setTimeout(resolve, backoff));
            return fetchJSONWithRetry(url, options, retries - 1, backoff * 2);
        }

        return {
            success: false,
            error: error.message || 'Network error occurred'
        };
    }
}
