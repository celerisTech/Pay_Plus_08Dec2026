import { MYSQL_SCHEMA } from './mysql-schema';

export interface ParsedColumnDef {
    name: string;
    definition: string;
}

export interface ParsedTableDef {
    name: string;
    createSql: string;
    columns: ParsedColumnDef[];
}

export interface ParsedSeedInsert {
    tableName: string;
    sql: string;
}

export interface ParsedMysqlSchema {
    tables: ParsedTableDef[];
    seedInserts: ParsedSeedInsert[];
}

export interface SchemaSyncResult {
    database: string;
    createdTables: string[];
    addedColumns: string[];
    errors: string[];
}

interface QueryableConnection {
    query: <T = any>(sql: string, params?: any[]) => Promise<[T, any]>;
}

let cachedParsedSchema: ParsedMysqlSchema | null = null;

/**
 * Splits a SQL script into individual statements on `;` outside quotes, backticks, and line comments.
 */
function splitSqlStatements(sql: string): string[] {
    const statements: string[] = [];
    let current = '';
    let inSingleQuote = false;
    let inBacktick = false;
    let inLineComment = false;

    for (let i = 0; i < sql.length; i++) {
        const ch = sql[i];
        const next = sql[i + 1];

        if (inLineComment) {
            current += ch;
            if (ch === '\n') inLineComment = false;
            continue;
        }

        if (!inSingleQuote && !inBacktick && ch === '-' && next === '-') {
            inLineComment = true;
            current += ch;
            continue;
        }

        if (!inBacktick && ch === "'" && sql[i - 1] !== '\\') {
            if (inSingleQuote && next === "'") {
                current += "''";
                i++;
                continue;
            }
            inSingleQuote = !inSingleQuote;
            current += ch;
            continue;
        }

        if (!inSingleQuote && ch === '`') {
            inBacktick = !inBacktick;
            current += ch;
            continue;
        }

        if (!inSingleQuote && !inBacktick && ch === ';') {
            const trimmed = current.trim();
            if (trimmed) statements.push(trimmed);
            current = '';
            continue;
        }

        current += ch;
    }

    const trimmed = current.trim();
    if (trimmed) statements.push(trimmed);
    return statements;
}

function stripLeadingComments(stmt: string): string {
    return stmt.replace(/^(?:\s*--[^\r\n]*(?:\r?\n|$))+/g, '').trim();
}

function splitTopLevelCommas(body: string): string[] {
    const clauses: string[] = [];
    let current = '';
    let depth = 0;
    let inSingleQuote = false;
    let inBacktick = false;

    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (!inBacktick && ch === "'" && body[i - 1] !== '\\') {
            if (inSingleQuote && body[i + 1] === "'") {
                current += "''";
                i++;
                continue;
            }
            inSingleQuote = !inSingleQuote;
            current += ch;
            continue;
        }
        if (!inSingleQuote && ch === '`') {
            inBacktick = !inBacktick;
            current += ch;
            continue;
        }
        if (!inSingleQuote && !inBacktick) {
            if (ch === '(') depth++;
            else if (ch === ')') depth--;
            else if (ch === ',' && depth === 0) {
                const trimmed = current.trim();
                if (trimmed) clauses.push(trimmed);
                current = '';
                continue;
            }
        }
        current += ch;
    }

    const last = current.trim();
    if (last) clauses.push(last);
    return clauses;
}

function parseCreateTableStatement(rawStmt: string): ParsedTableDef | null {
    const clean = stripLeadingComments(rawStmt);
    const headerMatch = clean.match(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?([a-zA-Z0-9_]+)`?\s*\(/i);
    if (!headerMatch) return null;

    const tableName = headerMatch[1];
    const openIdx = clean.indexOf('(');
    let depth = 0;
    let closeIdx = -1;
    let inSingleQuote = false;
    let inBacktick = false;

    for (let i = openIdx; i < clean.length; i++) {
        const ch = clean[i];
        if (!inBacktick && ch === "'" && clean[i - 1] !== '\\') {
            if (inSingleQuote && clean[i + 1] === "'") {
                i++;
                continue;
            }
            inSingleQuote = !inSingleQuote;
            continue;
        }
        if (!inSingleQuote && ch === '`') {
            inBacktick = !inBacktick;
            continue;
        }
        if (inSingleQuote || inBacktick) continue;
        if (ch === '(') depth++;
        else if (ch === ')') {
            depth--;
            if (depth === 0) {
                closeIdx = i;
                break;
            }
        }
    }

    if (closeIdx === -1) return null;
    const body = clean.slice(openIdx + 1, closeIdx);
    const clauses = splitTopLevelCommas(body);

    const columns: ParsedColumnDef[] = [];
    for (const clause of clauses) {
        const clauseClean = clause.replace(/^\s*--[^\r\n]*\r?\n/gm, '').trim();
        if (!clauseClean) continue;
        if (/^(PRIMARY\s+KEY|UNIQUE(\s+KEY|\s+INDEX)?|KEY|INDEX|FULLTEXT(\s+KEY|\s+INDEX)?|SPATIAL(\s+KEY|\s+INDEX)?|CONSTRAINT|FOREIGN\s+KEY|CHECK)\b/i.test(clauseClean)) {
            continue;
        }
        const colMatch = clauseClean.match(/^`?([a-zA-Z0-9_]+)`?\s+([\s\S]+)$/);
        if (colMatch) {
            columns.push({
                name: colMatch[1],
                definition: colMatch[2].trim(),
            });
        }
    }

    // Ensure CREATE TABLE IF NOT EXISTS so execution is always idempotent
    const createSql = /^CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\b/i.test(clean)
        ? clean
        : clean.replace(/^CREATE\s+TABLE\s+/i, 'CREATE TABLE IF NOT EXISTS ');

    return { name: tableName, createSql, columns };
}

/**
 * Parses `MYSQL_SCHEMA` once and caches table/column/seed definitions in memory.
 */
export function parseMysqlSchema(): ParsedMysqlSchema {
    if (cachedParsedSchema) return cachedParsedSchema;

    const statements = splitSqlStatements(MYSQL_SCHEMA);
    const tables: ParsedTableDef[] = [];
    const seedInserts: ParsedSeedInsert[] = [];

    for (const stmt of statements) {
        const clean = stripLeadingComments(stmt);
        if (!clean) continue;

        if (/^CREATE\s+TABLE\b/i.test(clean)) {
            const parsed = parseCreateTableStatement(clean);
            if (parsed) tables.push(parsed);
            continue;
        }

        const insertMatch = clean.match(/^INSERT\s+IGNORE\s+INTO\s+`?([a-zA-Z0-9_]+)`?\b/i);
        if (insertMatch) {
            seedInserts.push({ tableName: insertMatch[1], sql: clean });
        }
    }

    cachedParsedSchema = { tables, seedInserts };
    return cachedParsedSchema;
}

/**
 * Ensures all tables and columns defined in `MYSQL_SCHEMA` exist in the connected database.
 * Existing tables and data are never modified or dropped; only missing tables and missing columns are added.
 */
export async function syncSchemaWithConnection(
    conn: QueryableConnection,
    databaseName?: string
): Promise<SchemaSyncResult> {
    let targetDb = databaseName?.trim() || '';
    if (!targetDb) {
        const [dbRows]: any = await conn.query('SELECT DATABASE() AS db');
        targetDb = String(dbRows?.[0]?.db || '').trim();
    }

    const result: SchemaSyncResult = {
        database: targetDb,
        createdTables: [],
        addedColumns: [],
        errors: [],
    };

    if (!targetDb) return result;

    const { tables, seedInserts } = parseMysqlSchema();

    const [tableRows]: any = await conn.query(
        'SELECT TABLE_NAME AS tableName FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?',
        [targetDb]
    );
    const existingTables = new Set<string>(
        (tableRows || []).map((r: any) => String(r.tableName || '').toLowerCase())
    );

    const [columnRows]: any = await conn.query(
        'SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?',
        [targetDb]
    );
    const existingColsByTable = new Map<string, Set<string>>();
    for (const r of columnRows || []) {
        const tbl = String(r.tableName || '').toLowerCase();
        const col = String(r.columnName || '').toLowerCase();
        if (!existingColsByTable.has(tbl)) {
            existingColsByTable.set(tbl, new Set<string>());
        }
        existingColsByTable.get(tbl)!.add(col);
    }

    const newlyCreatedTablesLower = new Set<string>();

    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    try {
        // 1. Create any missing tables
        for (const table of tables) {
            const tblLower = table.name.toLowerCase();
            if (existingTables.has(tblLower)) continue;

            try {
                await conn.query(table.createSql);
                existingTables.add(tblLower);
                newlyCreatedTablesLower.add(tblLower);
                existingColsByTable.set(
                    tblLower,
                    new Set(table.columns.map((c) => c.name.toLowerCase()))
                );
                result.createdTables.push(table.name);
            } catch (err: any) {
                const msg = `[SchemaSync] Failed creating table '${table.name}' in '${targetDb}': ${err?.message || err}`;
                console.warn(msg);
                result.errors.push(msg);
            }
        }

        // 2. Add any missing columns to existing tables
        for (const table of tables) {
            const tblLower = table.name.toLowerCase();
            if (newlyCreatedTablesLower.has(tblLower) || !existingTables.has(tblLower)) {
                continue;
            }

            const existingCols = existingColsByTable.get(tblLower) || new Set<string>();
            for (const col of table.columns) {
                const colLower = col.name.toLowerCase();
                if (existingCols.has(colLower)) continue;
                // Skip AUTO_INCREMENT columns on existing tables (handled as PK on creation)
                if (/\bAUTO_INCREMENT\b/i.test(col.definition)) continue;

                const alterSql = `ALTER TABLE \`${table.name}\` ADD COLUMN \`${col.name}\` ${col.definition}`;
                try {
                    await conn.query(alterSql);
                    existingCols.add(colLower);
                    result.addedColumns.push(`${table.name}.${col.name}`);
                } catch (err: any) {
                    // Fallback: if strict mode rejects NOT NULL without DEFAULT on populated tables, relax to NULL DEFAULT NULL
                    if (/\bNOT\s+NULL\b/i.test(col.definition) && !/\bDEFAULT\b/i.test(col.definition)) {
                        const relaxedDef = col.definition.replace(/\bNOT\s+NULL\b/gi, 'NULL DEFAULT NULL');
                        const fallbackSql = `ALTER TABLE \`${table.name}\` ADD COLUMN \`${col.name}\` ${relaxedDef}`;
                        try {
                            await conn.query(fallbackSql);
                            existingCols.add(colLower);
                            result.addedColumns.push(`${table.name}.${col.name}`);
                            continue;
                        } catch (fallbackErr: any) {
                            const msg = `[SchemaSync] Failed adding column '${table.name}.${col.name}' in '${targetDb}': ${fallbackErr?.message || fallbackErr}`;
                            console.warn(msg);
                            result.errors.push(msg);
                            continue;
                        }
                    }

                    const msg = `[SchemaSync] Failed adding column '${table.name}.${col.name}' in '${targetDb}': ${err?.message || err}`;
                    console.warn(msg);
                    result.errors.push(msg);
                }
            }
        }

        // 3. Seed initial rows only for newly created or empty seed tables
        for (const seed of seedInserts) {
            const tblLower = seed.tableName.toLowerCase();
            if (!existingTables.has(tblLower)) continue;

            let shouldSeed = newlyCreatedTablesLower.has(tblLower);
            if (!shouldSeed) {
                try {
                    const [cntRows]: any = await conn.query(`SELECT COUNT(*) AS cnt FROM \`${seed.tableName}\``);
                    shouldSeed = Number(cntRows?.[0]?.cnt || 0) === 0;
                } catch {
                    shouldSeed = false;
                }
            }

            if (shouldSeed) {
                try {
                    await conn.query(seed.sql);
                } catch (seedErr: any) {
                    console.warn(`[SchemaSync] Seed notice for '${seed.tableName}' in '${targetDb}':`, seedErr?.message || seedErr);
                }
            }
        }
    } finally {
        try {
            await conn.query('SET FOREIGN_KEY_CHECKS = 1');
        } catch {}
    }

    if (result.createdTables.length > 0 || result.addedColumns.length > 0) {
        console.log(
            `[SchemaSync] Synced '${targetDb}': created ${result.createdTables.length} table(s)` +
            (result.createdTables.length > 0 ? ` [${result.createdTables.join(', ')}]` : '') +
            `, added ${result.addedColumns.length} column(s)` +
            (result.addedColumns.length > 0 ? ` [${result.addedColumns.join(', ')}]` : '')
        );
    }

    return result;
}

