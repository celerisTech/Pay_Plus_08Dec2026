/**
 * Reads a fetch Response body safely and parses JSON, throwing an explicit Error
 * when the server responds with HTML (e.g. Next.js 404/500 error pages) or invalid JSON.
 */
export async function parseJsonStrict(response: Response, url?: string) {
    const text = await response.text();
    const trimmed = text.trim();
    const target = url ? ` for ${url}` : '';

    if (trimmed.startsWith('<')) {
        console.error(`API returned HTML response instead of JSON${target}:`, text.slice(0, 300));
        throw new Error(`Server returned non-JSON error${target} (HTTP ${response.status})`);
    }

    if (!trimmed) {
        if (!response.ok) {
            throw new Error(`Request failed${target} (HTTP ${response.status})`);
        }
        return {};
    }

    try {
        return JSON.parse(text);
    } catch (error) {
        console.error(`Failed to parse JSON response${target}:`, error, text.slice(0, 300));
        throw new Error(`Invalid JSON response${target} (HTTP ${response.status})`);
    }
}

/**
 * Safe Response parser for UI callers that expect `{ success, message, ... }` objects
 * and want HTML / invalid JSON error responses turned into `{ success: false, message }`.
 */
export async function parseJsonSafely(response: Response) {
    try {
        return await parseJsonStrict(response);
    } catch (error: unknown) {
        const message =
            error instanceof Error && error.message
                ? error.message
                : 'Invalid JSON response from server';
        return {
            success: false,
            message,
        };
    }
}
