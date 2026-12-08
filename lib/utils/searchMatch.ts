export interface SearchableStaticItem {
    title: string;
    keywords: string[];
}

const WORD_SPLIT_REGEX = /[\s\-_/&().,]+/;

function matchesWordOrPhrasePrefix(text: string, query: string): boolean {
    const lower = text.toLowerCase();
    if (lower.startsWith(query)) return true;

    const words = lower.split(WORD_SPLIT_REGEX).filter(Boolean);
    if (words.some(word => word.startsWith(query))) return true;

    // Match compound words across separators (e.g. "biometric" -> "bio-metric", "subdepartment" -> "sub-department")
    const compactText = lower.replace(/[\s\-_/&().,]+/g, '');
    const compactQuery = query.replace(/[\s\-_/&().,]+/g, '');
    if (compactQuery.length >= 3 && compactText.startsWith(compactQuery)) return true;

    if (query.includes(' ') && lower.includes(query)) return true;
    return false;
}

/**
 * Scores a static navigation item against a trimmed lowercase query using word/phrase-prefix
 * matching so short tokens (e.g. "ot", "cl", "pf") never match mid-word substrings (e.g. "notifications").
 */
export function getStaticSearchScore(item: SearchableStaticItem, query: string): number {
    const title = item.title.toLowerCase();
    if (title === query) return 100;
    if (title.startsWith(query)) return 90;
    if (matchesWordOrPhrasePrefix(title, query)) return 80;
    if (item.keywords.some(k => k === query)) return 60;
    if (item.keywords.some(k => k.startsWith(query))) return 50;
    if (item.keywords.some(k => matchesWordOrPhrasePrefix(k, query))) return 40;
    return 0;
}

/**
 * Filters and ranks static search items by relevance (title matches before keyword matches).
 */
export function rankStaticSearchItems<T extends SearchableStaticItem>(
    items: T[],
    rawQuery: string,
    limit = 14
): T[] {
    const query = rawQuery.trim().toLowerCase();
    if (!query) return [];

    return items
        .map((item, idx) => ({ item, idx, score: getStaticSearchScore(item, query) }))
        .filter(entry => entry.score > 0)
        .sort((a, b) => b.score - a.score || a.idx - b.idx)
        .slice(0, limit)
        .map(entry => entry.item);
}
