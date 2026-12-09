/**
 * تتبع الحملات: تُحفظ معلمات UTM من أول رابط يدخل منه الزائر (30 يومًا)
 * لتُنسب الحجوزات وطلبات الاشتراك للحملة حتى لو انتقل بين الصفحات.
 */
const KEY = 'farjar:utm';
const TTL = 30 * 86400_000;

export function captureUtm(search = typeof window !== 'undefined' ? window.location.search : '') {
  try {
    const params = new URLSearchParams(search);
    const utm = Object.fromEntries([...params.entries()].filter(([k]) => k.startsWith('utm_')).map(([k, v]) => [k, v.slice(0, 200)]));
    if (Object.keys(utm).length) localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), utm }));
  } catch {
    /* التخزين غير متاح */
  }
}

export function storedUtm(): Record<string, string> | undefined {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { at: number; utm: Record<string, string> } | null;
    if (!raw || Date.now() - raw.at > TTL) return undefined;
    return raw.utm;
  } catch {
    return undefined;
  }
}
