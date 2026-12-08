'use client';

import { useMemo, useState, type ReactNode } from 'react';

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  sortValue?: (row: T) => string | number;
  className?: string;
}

interface PagedTableProps<T> {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  searchText?: (row: T) => string;
  rowClassName?: (row: T) => string;
  onRowClick?: (row: T) => void;
  toolbar?: ReactNode;
  selectable?: { selected: Set<string>; onChange: (next: Set<string>) => void; canSelect?: (row: T) => boolean };
  pageSizes?: number[];
  emptyText?: string;
}

/** Client-side search, sort and pagination for large device datasets. */
export default function PagedTable<T>({
  rows, columns, rowKey, searchText, rowClassName, onRowClick, toolbar, selectable, pageSizes = [25, 50, 100, 500], emptyText = 'No records',
}: PagedTableProps<T>) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(pageSizes[0]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = q && searchText ? rows.filter((r) => searchText(r).toLowerCase().includes(q)) : rows;
    const col = sort && columns.find((c) => c.key === sort.key);
    if (col?.sortValue && sort) {
      const get = col.sortValue;
      list = [...list].sort((a, b) => {
        const x = get(a);
        const y = get(b);
        return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
      });
    }
    return list;
  }, [rows, query, sort, columns, searchText]);

  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages - 1);
  const visible = filtered.slice(current * pageSize, (current + 1) * pageSize);

  const selectableVisible = selectable ? visible.filter((r) => selectable.canSelect?.(r) ?? true) : [];
  const allVisibleSelected = !!selectable && selectableVisible.length > 0 && selectableVisible.every((r) => selectable.selected.has(rowKey(r)));
  const toggleVisible = () => {
    if (!selectable) return;
    const next = new Set(selectable.selected);
    selectableVisible.forEach((r) => (allVisibleSelected ? next.delete(rowKey(r)) : next.add(rowKey(r))));
    selectable.onChange(next);
  };
  const toggleRow = (r: T) => {
    if (!selectable) return;
    const next = new Set(selectable.selected);
    const k = rowKey(r);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    selectable.onChange(next);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {searchText && (
          <input
            value={query}
            onChange={(e) => { setQuery(e.target.value); setPage(0); }}
            placeholder="Search discovered devices..."
            className="px-3 py-2 border border-gray-200 rounded-lg text-sm text-gray-900 w-64 focus:ring-1 focus:ring-blue-500 outline-none shadow-2xs"
          />
        )}
        {toolbar}
        <span className="ml-auto text-xs font-semibold text-gray-500">{filtered.length.toLocaleString()} of {rows.length.toLocaleString()}</span>
      </div>

      <div className="border border-gray-200 rounded-xl overflow-auto max-h-[460px] shadow-2xs">
        <table className="w-full text-left border-collapse">
          <thead className="bg-gray-50/90 border-b border-gray-200 sticky top-0 z-10">
            <tr>
              {selectable && (
                <th className="px-3.5 py-2.5 w-8">
                  <input type="checkbox" checked={allVisibleSelected} onChange={toggleVisible} aria-label="Select page" />
                </th>
              )}
              {columns.map((c) => (
                <th
                  key={c.key}
                  onClick={() => c.sortValue && setSort((s) => (s?.key === c.key ? { key: c.key, dir: s.dir === 1 ? -1 : 1 } : { key: c.key, dir: 1 }))}
                  className={`px-3.5 py-2.5 text-xs font-bold text-gray-600 uppercase tracking-wide whitespace-nowrap ${c.sortValue ? 'cursor-pointer select-none hover:text-gray-900' : ''}`}
                >
                  {c.header}{sort?.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {visible.length === 0 && (
              <tr><td colSpan={columns.length + (selectable ? 1 : 0)} className="px-3.5 py-8 text-center text-sm text-gray-400">{emptyText}</td></tr>
            )}
            {visible.map((r) => {
              const k = rowKey(r);
              const canSelect = selectable ? selectable.canSelect?.(r) ?? true : false;
              return (
                <tr key={k} onClick={() => onRowClick?.(r)} className={`${rowClassName?.(r) ?? 'hover:bg-gray-50'} ${onRowClick ? 'cursor-pointer' : ''}`}>
                  {selectable && (
                    <td className="px-3.5 py-2.5" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" disabled={!canSelect} checked={selectable.selected.has(k)} onChange={() => toggleRow(r)} aria-label="Select row" />
                    </td>
                  )}
                  {columns.map((c) => (
                    <td key={c.key} className={`px-3.5 py-2.5 text-sm text-gray-800 ${c.className ?? ''}`}>{c.render(r)}</td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex items-center gap-2 text-xs text-gray-700 font-medium">
        <select value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(0); }} className="border border-gray-200 rounded-lg px-2.5 py-1 text-sm text-gray-900 shadow-2xs">
          {pageSizes.map((s) => <option key={s} value={s}>{s} / page</option>)}
        </select>
        <button disabled={current === 0} onClick={() => setPage(0)} className="px-2.5 py-1 border border-gray-200 rounded-lg hover:bg-gray-50 text-xs font-bold disabled:opacity-40 shadow-2xs cursor-pointer">«</button>
        <button disabled={current === 0} onClick={() => setPage(current - 1)} className="px-2.5 py-1 border border-gray-200 rounded-lg hover:bg-gray-50 text-xs font-bold disabled:opacity-40 shadow-2xs cursor-pointer">‹</button>
        <span className="px-1.5 font-semibold">Page {current + 1} / {pages}</span>
        <button disabled={current >= pages - 1} onClick={() => setPage(current + 1)} className="px-2.5 py-1 border border-gray-200 rounded-lg hover:bg-gray-50 text-xs font-bold disabled:opacity-40 shadow-2xs cursor-pointer">›</button>
        <button disabled={current >= pages - 1} onClick={() => setPage(pages - 1)} className="px-2.5 py-1 border border-gray-200 rounded-lg hover:bg-gray-50 text-xs font-bold disabled:opacity-40 shadow-2xs cursor-pointer">»</button>
      </div>
    </div>
  );
}
