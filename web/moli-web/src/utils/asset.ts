export function asset(filename: string): string {
  const base = import.meta.env.BASE_URL || './';
  return `${base.endsWith('/') ? base : base + '/'}assets/${filename}`;
}
