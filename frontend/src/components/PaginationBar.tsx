export interface PaginationInfo {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export function PaginationBar({
  pagination,
  onPageChange,
  onLimitChange,
  label = "items",
}: {
  pagination: PaginationInfo | null | undefined;
  onPageChange: (nextPage: number) => void;
  onLimitChange?: (nextLimit: number) => void;
  label?: string;
}) {
  if (!pagination || pagination.total <= 0) return null;
  const { page, limit, total, totalPages } = pagination;
  const start = (page - 1) * limit + 1;
  const end = Math.min(total, page * limit);

  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 text-xs text-slate-600">
      <div className="flex flex-wrap items-center gap-3">
        <span>
          Showing <strong>{start}–{end}</strong> of <strong>{total}</strong> {label} · Page{" "}
          <strong>{page}</strong> of <strong>{totalPages}</strong>
        </span>
        {onLimitChange ? (
          <label className="inline-flex items-center gap-1.5">
            <span>Rows:</span>
            <select
              value={limit}
              onChange={(e) => onLimitChange(Number(e.target.value))}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700"
              aria-label="Rows per page"
            >
              {[10, 20, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="btn-secondary !min-h-8 !px-3 text-xs"
          disabled={page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
        >
          ← Previous
        </button>
        <button
          type="button"
          className="btn-secondary !min-h-8 !px-3 text-xs"
          disabled={page >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
        >
          Next →
        </button>
      </div>
    </div>
  );
}
