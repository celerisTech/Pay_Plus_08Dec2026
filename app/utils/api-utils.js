/**
 * Utility functions for API calls with retry logic
 * Handles database connection errors and retries automatically
 */

/**
 * Retry an API call with exponential backoff
 * @param {Function} apiCall - Function that returns a fetch promise
 * @param {Object} options - Retry options
 * @param {number} options.maxRetries - Maximum number of retries (default: 5)
 * @param {number} options.initialDelay - Initial delay in ms (default: 1000)
 * @param {number} options.maxDelay - Maximum delay in ms (default: 10000)
 * @param {Function} options.shouldRetry - Function to determine if error should be retried
 * @returns {Promise} - Fetch response
 */
export async function fetchWithRetry(apiCall, options = {}) {
  const {
    maxRetries = 5,
    initialDelay = 1000,
    maxDelay = 10000,
    shouldRetry = (response, error) => {
      // Retry on 503 (Service Unavailable) or network errors
      if (error) return true; // Network errors should be retried
      if (response && response.status === 503) return true;
      if (response && response.status >= 500) return true; // Server errors
      return false;
    }
  } = options;

  let lastError = null;
  let lastResponse = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await apiCall();

      // Check if response indicates we should retry
      if (!response.ok && shouldRetry(response, null)) {
        lastResponse = response;

        // Try to parse error message
        let errorMessage = `HTTP ${response.status}`;
        try {
          const errorData = await response.clone().json();
          errorMessage = errorData.error || errorData.message || errorMessage;
        } catch (e) {
          // Ignore JSON parse errors
        }

        // Don't retry on last attempt
        if (attempt === maxRetries) {
          return response;
        }

        // Calculate delay with exponential backoff
        const delay = Math.min(initialDelay * Math.pow(2, attempt), maxDelay);

        if (attempt < 2) {
          console.log(`API call failed (attempt ${attempt + 1}/${maxRetries + 1}): ${errorMessage}. Retrying in ${delay}ms...`);
        }

        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }

      // Success - return response
      return response;
    } catch (error) {
      lastError = error;

      // Check if error should be retried
      if (!shouldRetry(null, error)) {
        throw error;
      }

      // Don't retry on last attempt
      if (attempt === maxRetries) {
        throw error;
      }

      // Calculate delay with exponential backoff
      const delay = Math.min(initialDelay * Math.pow(2, attempt), maxDelay);

      if (attempt < 2) {
        console.log(`API call error (attempt ${attempt + 1}/${maxRetries + 1}): ${error.message}. Retrying in ${delay}ms...`);
      }

      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }

  // If we have a response, return it (even if it's an error)
  if (lastResponse) {
    return lastResponse;
  }

  // Otherwise, throw the last error
  throw lastError || new Error('API call failed after all retries');
}

/**
 * Fetch JSON from API with retry logic
 * @param {string} url - API endpoint URL
 * @param {RequestInit} options - Fetch options
 * @param {Object} retryOptions - Retry options (same as fetchWithRetry)
 * @returns {Promise<Object>} - Parsed JSON response
 */
export async function fetchJSONWithRetry(url, options = {}, retryOptions = {}) {
  // Automatically inject X-Business-Id from localStorage if available
  const newOptions = { ...options };
  newOptions.headers = { ...options.headers };

  if (typeof window !== 'undefined' && window.localStorage) {
    const savedBusiness = window.localStorage.getItem('selectedBusiness');
    if (savedBusiness) {
      try {
        const business = JSON.parse(savedBusiness);
        if (business && business.id) {
          newOptions.headers['X-Business-Id'] = business.id.toString();
        }
      } catch (e) {
        // Silently ignore parse errors
      }
    }

    // Also inject Authorization header if not present
    if (!newOptions.headers['Authorization']) {
      const token = window.localStorage.getItem('auth_token');
      if (token) {
        newOptions.headers['Authorization'] = `Bearer ${token}`;
      }
    }
  }

  const response = await fetchWithRetry(
    () => fetch(url, newOptions),
    retryOptions
  );

  // Try to parse JSON
  try {
    const data = await response.json();
    return { response, data };
  } catch (error) {
    // If JSON parsing fails, return the response with error
    return {
      response,
      data: { success: false, error: 'Failed to parse response' },
      parseError: error
    };
  }
}

/**
 * Check if API is ready (health check)
 * @param {string} baseUrl - Base URL (default: '')
 * @returns {Promise<boolean>} - True if API is ready
 */
export async function checkAPIHealth(baseUrl = '') {
  try {
    const response = await fetch(`${baseUrl}/api/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(3000) // 3 second timeout
    });

    if (response.ok) {
      const data = await response.json();
      return data.status === 'ready';
    }

    return false;
  } catch (error) {
    return false;
  }
}

