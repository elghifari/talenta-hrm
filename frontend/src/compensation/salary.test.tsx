import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from '../app/App';
import { parseAmount } from './types';

const id = '30000000-0000-0000-0000-000000000001';
const employee = { id, employee_code: '0101', full_name: 'Synthetic Salary', branch: '10000000-0000-0000-0000-000000000001', branch_name: 'Synthetic Branch', division: null, division_name: null, amounts: { GAJI_POKOK: '1600000.00' } };
const other = { ...employee, id: '30000000-0000-0000-0000-000000000002', employee_code: '0102', full_name: 'Synthetic Other', branch: null, branch_name: null, amounts: {} };
const first = { id: 1, component_code: 'GAJI_POKOK', amount: '1600000.00', effective_from: '2020-01-01', effective_until: null };

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute('open', ''); } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute('open'); } });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function setup({ hr = true, post }: { hr?: boolean; post?: (body: Record<string, string>) => Response | Promise<Response> } = {}) {
  let history = [first];
  const writes: Record<string, string>[] = [];
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.endsWith('/me/')) return Response.json({ id: 1, email: 'user@example.test', capabilities: { employees_read: true, employees_write: hr } });
    if (path.endsWith('/csrf/')) return Response.json({ csrfToken: 'valid' });
    if (path === '/api/employees/compensation/') return Response.json([employee, other]);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)); writes.push(body);
      history = [{ id: 2, component_code: body.component_code, amount: Number(body.amount).toFixed(2), effective_from: body.effective_from, effective_until: null }, { ...first, effective_until: body.effective_from }];
      return post ? post(body) : Response.json(history);
    }
    if (path === `/api/employees/${id}/compensation/`) return Response.json(history);
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  render(<App initialEntries={['/personnel/salary']} />);
  return { user: userEvent.setup(), writes, fetcher };
}

test('HR sees current amounts per component grouped by unit and saves a new amount', async () => {
  const { user, writes } = setup();
  const table = await screen.findByRole('table');
  expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['ID Karyawan', 'Nama lengkap', 'Gaji pokok', 'Tunj. transport', 'Tunj. jabatan', 'Tunj. keahlian', 'Tunj. lainnya']);
  expect(screen.getByRole('button', { name: /Synthetic Branch/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Unit belum ditentukan/ })).toBeInTheDocument();
  const row = screen.getByRole('button', { name: 'Synthetic Salary' }).closest('tr')!;
  expect(row).toHaveTextContent('Rp 1.600.000');
  expect(screen.getByRole('link', { name: 'Gaji' })).toHaveAttribute('aria-current', 'page');

  await user.click(screen.getByRole('button', { name: 'Synthetic Salary' }));
  const dialog = screen.getByRole('dialog', { name: 'Gaji Synthetic Salary' });
  expect(await within(dialog).findByRole('cell', { name: /1 Jan 2020 – sekarang/ })).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Simpan gaji' })).toBeDisabled();
  await user.type(within(dialog).getByLabelText('Jumlah (Rp)'), '1.700.000');
  await user.clear(within(dialog).getByLabelText('Berlaku mulai'));
  await user.type(within(dialog).getByLabelText('Berlaku mulai'), '2020-03-01');
  await user.click(within(dialog).getByRole('button', { name: 'Simpan gaji' }));
  expect(await within(dialog).findByRole('status')).toHaveTextContent('Gaji tersimpan.');
  expect(writes).toEqual([{ component_code: 'GAJI_POKOK', amount: '1700000', effective_from: '2020-03-01' }]);
  expect(within(dialog).getByRole('cell', { name: /1 Jan 2020 – 29 Feb 2020/ })).toBeInTheDocument();
  expect(within(dialog).getByLabelText('Jumlah (Rp)')).toHaveValue('');
  expect(row).toHaveTextContent('Rp 1.700.000');
});

test('server validation errors stay on the field and nothing is retried', async () => {
  const { user, writes } = setup({ post: () => Response.json({ effective_from: ['Tanggal berlaku tidak boleh sebelum periode terakhir.'] }, { status: 400 }) });
  await user.click(await screen.findByRole('button', { name: 'Synthetic Salary' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText('Jumlah (Rp)'), 'abc');
  await user.click(within(dialog).getByRole('button', { name: 'Simpan gaji' }));
  expect(within(dialog).getByText('Isi jumlah dalam rupiah, misalnya 1.700.000.')).toBeInTheDocument();
  expect(writes).toEqual([]);
  await user.clear(within(dialog).getByLabelText('Jumlah (Rp)'));
  await user.type(within(dialog).getByLabelText('Jumlah (Rp)'), '100');
  await user.click(within(dialog).getByRole('button', { name: 'Simpan gaji' }));
  expect(await within(dialog).findByText('Tanggal berlaku tidak boleh sebelum periode terakhir.')).toBeInTheDocument();
  expect(within(dialog).getByLabelText('Berlaku mulai')).toHaveAttribute('aria-invalid', 'true');
  expect(writes).toHaveLength(1);
});

test('a lost response is uncertain and is confirmed by reading, never by posting again', async () => {
  const { user, writes, fetcher } = setup({ post: () => { throw new TypeError('Synthetic response lost'); } });
  await user.click(await screen.findByRole('button', { name: 'Synthetic Salary' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText('Jumlah (Rp)'), '1700000');
  await user.click(within(dialog).getByRole('button', { name: 'Simpan gaji' }));
  expect(await within(dialog).findByText(/Hasil penyimpanan belum pasti. Periksa sebelum/)).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Simpan gaji' })).toBeDisabled();
  expect(within(dialog).getByLabelText('Jumlah (Rp)')).toBeDisabled();
  await user.click(within(dialog).getByRole('button', { name: 'Periksa data tersimpan' }));
  expect(await within(dialog).findByRole('status')).toHaveTextContent('Gaji tersimpan.');
  expect(writes).toHaveLength(1);
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

test('non-HR accounts get no Gaji link and never request amounts', async () => {
  const { fetcher } = setup({ hr: false });
  expect(await screen.findByRole('heading', { name: 'Akses tidak diizinkan' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Gaji' })).toBeNull();
  await waitFor(() => expect(fetcher).toHaveBeenCalled());
  expect(fetcher.mock.calls.some(([path]) => String(path).includes('compensation'))).toBe(false);
});

test('amounts accept plain digits and Indonesian thousand separators only', () => {
  expect(parseAmount('1700000')).toBe('1700000');
  expect(parseAmount('1.700.000')).toBe('1700000');
  expect(parseAmount('1.700.000,5')).toBe('1700000.5');
  for (const value of ['', '-1', '1,700,000', '1.70.000', '1e6', '1.700.000,123', '123456789012345']) expect(parseAmount(value)).toBeNull();
});
