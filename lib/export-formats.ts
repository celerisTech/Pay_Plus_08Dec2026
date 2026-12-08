export const BANK_EXPORT_FORMAT_OPTIONS = [
    { key: 'sbi_format', label: 'Export SBI Format' },
    { key: 'indian_bank', label: 'Export Indian Bank' },
    { key: 'other_banks_format', label: 'Export Other Banks (Format)' },
    { key: 'other_banks', label: 'Export Other Banks' },
    { key: 'wages_register', label: 'Export Wages Register' },
    { key: 'wages_report_1', label: 'Wages Report 1' },
    { key: 'salary_statement', label: 'Export Salary Statement' },
] as const;

export type BankExportFormatKey = (typeof BANK_EXPORT_FORMAT_OPTIONS)[number]['key'];

const VALID_EXPORT_KEYS = new Set<string>(BANK_EXPORT_FORMAT_OPTIONS.map((o) => o.key));

export const DEFAULT_BANK_EXPORT_FORMATS: BankExportFormatKey[] = BANK_EXPORT_FORMAT_OPTIONS.map((o) => o.key);

export function parseExportFormats(raw: unknown): BankExportFormatKey[] | null {
    if (raw === null || raw === undefined || raw === '') return null;
    let arr: unknown = raw;
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed) return null;
        try {
            arr = JSON.parse(trimmed);
        } catch {
            arr = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
        }
    }
    if (!Array.isArray(arr)) return null;
    return arr.filter((k): k is BankExportFormatKey => typeof k === 'string' && VALID_EXPORT_KEYS.has(k));
}

export function serializeExportFormats(raw: unknown): string | null {
    const parsed = parseExportFormats(raw);
    if (parsed === null) return null;
    return JSON.stringify(parsed);
}

