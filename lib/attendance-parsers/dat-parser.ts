export interface DatFormatConfig {
  formatName: string;
  minColumns: number;
  employeeIdIndex: number;
  dateIndex: number;
  timeIndex: number;
  directionIndex: number;
  inValue: string;
  outValue: string;
}

export const DAT_FORMATS: DatFormatConfig[] = [
  {
    formatName: 'Type 1',
    minColumns: 4,
    employeeIdIndex: 0,
    dateIndex: 1,
    timeIndex: 2,
    directionIndex: 3,
    inValue: '3',
    outValue: '2'
  },
  {
    formatName: 'Type 2',
    minColumns: 7,
    employeeIdIndex: 0,
    dateIndex: 1,
    timeIndex: 2,
    directionIndex: 4,
    inValue: '0',
    outValue: '1'
  }
];

export interface ParsedDatRecord {
  employeeId: string;
  dateStr: string;
  timeStr: string;
  direction: 0 | 1; // 0 = IN, 1 = OUT
}

export function detectDatFormat(firstLine: string): DatFormatConfig | null {
  const tokens = firstLine.trim().split(/\s+/);
  
  for (const config of DAT_FORMATS) {
    // Check if line has enough columns for this format
    if (tokens.length >= config.minColumns) {
      const directionVal = tokens[config.directionIndex];
      // If the token matches either the IN or OUT value, this format is highly likely correct
      if (directionVal === config.inValue || directionVal === config.outValue) {
        return config;
      }
    }
  }
  
  return null;
}

export function parseDatLine(line: string, config: DatFormatConfig): ParsedDatRecord | null {
  const tokens = line.trim().split(/\s+/);
  
  if (tokens.length < config.minColumns) {
    return null;
  }
  
  const rawEmpId = String(tokens[config.employeeIdIndex] || '').trim();
  if (!rawEmpId) {
    return null;
  }

  const dateStr = tokens[config.dateIndex];
  const timeStr = tokens[config.timeIndex];
  const directionVal = tokens[config.directionIndex];
  
  // Default to IN (0) if unknown, but normally it matches inValue or outValue
  const direction = directionVal === config.outValue ? 1 : 0;
  
  return {
    employeeId: rawEmpId,
    dateStr,
    timeStr,
    direction
  };
}
