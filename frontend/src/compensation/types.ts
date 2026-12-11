import { ApiError } from '../api/client';
import { decodeEmployee, type Employee } from '../employees/types';

// Provisional component list, kept in step with backend/compensation/serializers.py.
export const components = [
  { code: 'GAJI_POKOK', label: 'Gaji pokok' },
  { code: 'TUNJ_TRANSPORT', label: 'Tunj. transport' },
  { code: 'TUNJ_JABATAN', label: 'Tunj. jabatan' },
  { code: 'TUNJ_KEAHLIAN', label: 'Tunj. keahlian' },
  { code: 'TUNJ_LAINNYA', label: 'Tunj. lainnya' },
] as const;
export type ComponentCode = typeof components[number]['code'];
export type Amounts = Partial<Record<ComponentCode, string>>;
export type SalaryRow = Employee & { amounts: Amounts };
export type Period = { id: number; component_code: string; amount: string; effective_from: string; effective_until: string | null };

const amountPattern = /^\d{1,14}\.\d{2}$/;
const datePattern = /^\d{4}-\d\d-\d\d$/;
function invalid(): never { throw new ApiError('protocol', 200, null, null); }
export function componentLabel(code: string) { return components.find(item => item.code === code)?.label ?? code; }
export function decodeSalaryRows(value: unknown): SalaryRow[] {
  if (!Array.isArray(value)) return invalid();
  return value.map(item => {
    const employee = decodeEmployee(item); const amounts = (item as { amounts?: unknown }).amounts;
    if (!amounts || typeof amounts !== 'object' || Array.isArray(amounts)) return invalid();
    for (const [code, amount] of Object.entries(amounts)) if (!components.some(entry => entry.code === code) || typeof amount !== 'string' || !amountPattern.test(amount)) return invalid();
    return { ...employee, amounts: amounts as Amounts };
  });
}
export function decodeHistory(value: unknown): Period[] {
  if (!Array.isArray(value)) return invalid();
  for (const x of value as Period[]) {
    if (!x || !Number.isSafeInteger(x.id) || typeof x.component_code !== 'string' || typeof x.amount !== 'string' || !amountPattern.test(x.amount) ||
      typeof x.effective_from !== 'string' || !datePattern.test(x.effective_from) || (x.effective_until !== null && (typeof x.effective_until !== 'string' || !datePattern.test(x.effective_until)))) return invalid();
  }
  return value as Period[];
}
export function today() { return new Date().toLocaleDateString('sv-SE'); }
// shortcut: the browser's date decides "today" here, while the server uses its own; they differ only around midnight.
export function currentAmounts(history: Period[], date = today()): Amounts {
  const amounts: Amounts = {};
  for (const { code } of components) {
    const row = history.find(item => item.component_code === code && item.effective_from <= date && (item.effective_until === null || item.effective_until > date));
    if (row) amounts[code] = row.amount;
  }
  return amounts;
}
const numberFormat = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
export function formatAmount(amount: string | undefined) { return amount === undefined ? '—' : 'Rp ' + numberFormat.format(Number(amount)); }
// Accepts 1700000, 1.700.000 and 1.700.000,50; returns the API decimal string or null.
export function parseAmount(text: string): string | null {
  const value = text.replace(/\s/g, '');
  if (!/^(\d{1,3}(\.\d{3})+|\d+)(,\d{1,2})?$/.test(value)) return null;
  const normalized = value.replace(/\./g, '').replace(',', '.');
  return normalized.split('.')[0].length > 14 ? null : normalized;
}
