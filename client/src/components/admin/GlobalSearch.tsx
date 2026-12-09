import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../lib/api';
import { cx } from '../../lib/format';
import { Icon } from '../ui';
import { useAdminQuery, useDebounced } from './hooks';

type Hit = { kind: string; id: string; title: string; sub: string; to: string };
const KIND: Record<string, string> = { customer: 'عميل', property: 'عقار', visit: 'زيارة', employee: 'موظف', quote: 'عرض سعر', invoice: 'فاتورة', project: 'مشروع', equipment: 'جهاز', lead: 'عميل محتمل', report: 'تقرير', care: 'اشتراك CARE' };

/** البحث الموحد: العميل، الهاتف، العقار، رقم الزيارة أو التقرير أو المشروع… حسب صلاحيات المستخدم */
export function GlobalSearch() {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const q = useDebounced(text.trim(), 250);
  const res = useAdminQuery(() => (q.length >= 2 ? api.get<Hit[]>('/admin/search', { q }) : Promise.resolve([] as Hit[])), [q], { keep: true });
  const hits = q.length >= 2 ? res.data ?? [] : [];
  const navigate = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const go = (h: Hit) => {
    setOpen(false);
    setText('');
    navigate(h.to);
  };
  return (
    <div ref={box} className="relative w-full max-w-md">
      <Icon name="search" className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
      <input
        type="search"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setActive((a) => Math.min(a + 1, hits.length - 1));
          else if (e.key === 'ArrowUp') setActive((a) => Math.max(a - 1, 0));
          else if (e.key === 'Enter' && hits[active]) go(hits[active]);
          else if (e.key === 'Escape') setOpen(false);
        }}
        placeholder="بحث: عميل، هاتف، عقار، رقم زيارة…"
        aria-label="البحث الموحد"
        className="h-10 w-full rounded-lg border border-line bg-bg ps-9 pe-3 text-sm outline-none focus:border-primary"
      />
      {open && q.length >= 2 && (
        <div className="absolute inset-x-0 top-11 z-30 max-h-96 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-overlay">
          {res.loading && !hits.length ? (
            <p className="p-3 text-sm text-muted">جارٍ البحث…</p>
          ) : hits.length === 0 ? (
            <p className="p-3 text-sm text-muted">لا توجد نتائج</p>
          ) : (
            hits.map((h, i) => (
              <button
                key={`${h.kind}-${h.id}`}
                type="button"
                onMouseEnter={() => setActive(i)}
                onClick={() => go(h)}
                className={cx('flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-start', i === active && 'bg-subtle')}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{h.title}</span>
                  {h.sub && <span className="block truncate text-xs text-muted">{h.sub}</span>}
                </span>
                <span className="shrink-0 rounded-full bg-subtle px-2 py-0.5 text-[11px] text-muted">{KIND[h.kind] ?? h.kind}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
