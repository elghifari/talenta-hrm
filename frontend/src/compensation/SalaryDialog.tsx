import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, errorText, isAbort } from '../api/client';
import { useSession } from '../auth/SessionProvider';
import type { Employee } from '../employees/types';
import { componentLabel, components, currentAmounts, decodeHistory, formatAmount, parseAmount, today, type Amounts, type ComponentCode, type Period } from './types';
import '../employees/branch-dialog.css';
import './salary.css';

type Props = { employee: Employee; amounts: Amounts; reportDirty(value: boolean): void; saved(amounts: Amounts): void; close(uncertain: boolean): void };
type Errors = Partial<Record<'amount' | 'effective_from', string>>;
type Input = { component_code: ComponentCode; amount: string; effective_from: string };
const dateFormat = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
function formatDate(value: string, offset = 0) { const date = new Date(value + 'T12:00:00'); date.setDate(date.getDate() + offset); return dateFormat.format(date); }

export function SalaryDialog({ employee, amounts, reportDirty, saved, close }: Props) {
  const { request } = useSession();
  const path = '/api/employees/' + encodeURIComponent(employee.id) + '/compensation/';
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef(new AbortController());
  const pending = useRef<Input | null>(null);
  const [history, setHistory] = useState<Period[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [component, setComponent] = useState<ComponentCode>('GAJI_POKOK');
  const [amount, setAmount] = useState('');
  const [start, setStart] = useState(today);
  const [errors, setErrors] = useState<Errors>({});
  const [message, setMessage] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [checking, setChecking] = useState(false);
  const current = history ? currentAmounts(history) : amounts;
  const dirty = amount.trim() !== '' || busy || uncertain;
  useEffect(() => { reportDirty(dirty); return () => reportDirty(false); }, [dirty, reportDirty]);
  useEffect(() => {
    const control = new AbortController(); controller.current = control;
    const element = dialog.current; element?.showModal();
    return () => { control.abort(); element?.close(); };
  }, []);
  useEffect(() => {
    const signal = controller.current.signal;
    request<unknown>(path, { signal }).then(decodeHistory).then(setHistory, failure => { if (!signal.aborted && !isAbort(failure)) setLoadError(failure); });
  }, [request, path, attempt]);
  function requestClose() {
    if (busy || checking) return;
    if (!dirty || window.confirm(uncertain ? 'Hasil penyimpanan belum pasti. Tutup dan muat ulang daftar gaji?' : 'Batalkan perubahan yang belum disimpan?')) close(uncertain);
  }
  function finish(next: Period[]) {
    setHistory(next); setAmount(''); setUncertain(false); setMessage(''); setSuccess('Gaji tersimpan.');
    saved(currentAmounts(next));
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (busy || uncertain) return;
    const value = parseAmount(amount);
    const next: Errors = {};
    if (value === null) next.amount = 'Isi jumlah dalam rupiah, misalnya 1.700.000.';
    if (!start) next.effective_from = 'Tanggal berlaku wajib diisi.';
    setErrors(next); setMessage(''); setSuccess('');
    if (Object.keys(next).length) { document.getElementById(next.amount ? 'salary-amount' : 'salary-from')?.focus(); return; }
    const input: Input = { component_code: component, amount: value!, effective_from: start };
    pending.current = input; setBusy(true);
    const signal = controller.current.signal;
    try {
      const response = await request<unknown>(path, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
      let saved: Period[];
      try { saved = decodeHistory(response); } catch { throw new ApiError('protocol', 200, null, 'uncertain'); }
      if (!signal.aborted) finish(saved);
    } catch (failure) {
      if (signal.aborted || isAbort(failure)) return;
      if (failure instanceof ApiError && failure.status === 400 && failure.body && typeof failure.body === 'object') {
        const fields: Errors = {}; const other: string[] = [];
        for (const [key, entry] of Object.entries(failure.body)) {
          const text = Array.isArray(entry) && entry.every(x => typeof x === 'string') ? entry.join(' ') : typeof entry === 'string' ? entry : 'Data tidak valid.';
          if (key === 'amount' || key === 'effective_from') fields[key] = text; else other.push(text);
        }
        setErrors(fields); setMessage(other.join(' '));
      } else { setMessage(errorText(failure)); if (failure instanceof ApiError && failure.writeOutcome === 'uncertain') setUncertain(true); }
    } finally { if (!signal.aborted) setBusy(false); }
  }
  async function checkSaved() {
    if (checking || !pending.current) return;
    const input = pending.current; const signal = controller.current.signal;
    setChecking(true); setMessage('');
    try {
      const next = decodeHistory(await request<unknown>(path, { signal }));
      if (next.some(row => row.component_code === input.component_code && row.effective_from === input.effective_from && Number(row.amount) === Number(input.amount))) finish(next);
      else { setHistory(next); setUncertain(false); setMessage('Perubahan ini belum tersimpan. Periksa riwayat, lalu simpan lagi bila perlu.'); }
    } catch (failure) { if (!isAbort(failure)) setMessage(errorText(failure)); }
    finally { if (!signal.aborted) setChecking(false); }
  }
  return <dialog ref={dialog} className="branch-dialog salary-dialog" aria-labelledby="salary-dialog-title" onCancel={event => { event.preventDefault(); requestClose(); }}>
    <form onSubmit={submit} noValidate>
      <header className="branch-dialog-header"><div><h2 id="salary-dialog-title">Gaji {employee.full_name}</h2><p className="salary-dialog-code">{employee.employee_code}</p></div><button type="button" onClick={requestClose} disabled={busy || checking} aria-label="Tutup"><svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="m4 4 10 10M14 4 4 14" stroke="currentColor" strokeWidth="1.5" /></svg></button></header>
      <div className="branch-dialog-body">
        {message && <p role="alert" className="error">{message}</p>}
        {success && <p role="status" className="success">{success}</p>}
        {uncertain && <div className="notice"><p>Hasil penyimpanan belum pasti. Periksa sebelum mencoba lagi.</p><button type="button" disabled={checking} onClick={checkSaved}>{checking ? 'Memeriksa…' : 'Periksa data tersimpan'}</button></div>}
        <section aria-labelledby="salary-current-title"><h3 id="salary-current-title">Berlaku hari ini</h3>
          <dl className="salary-current">{components.map(item => <Fragment key={item.code}><dt>{item.label}</dt><dd>{formatAmount(current[item.code])}</dd></Fragment>)}</dl>
        </section>
        <fieldset className="salary-form" disabled={busy || uncertain}><legend>Ubah komponen</legend>
          <div className="form-field"><label htmlFor="salary-component">Komponen</label><select id="salary-component" value={component} onChange={event => setComponent(event.target.value as ComponentCode)}>{components.map(item => <option key={item.code} value={item.code}>{item.label}</option>)}</select></div>
          <div className="form-field"><label htmlFor="salary-amount">Jumlah (Rp)</label><input id="salary-amount" inputMode="decimal" autoComplete="off" value={amount} aria-invalid={Boolean(errors.amount)} aria-describedby={errors.amount ? 'salary-amount-error' : undefined} onChange={event => setAmount(event.target.value)} />{errors.amount && <p className="error" id="salary-amount-error">{errors.amount}</p>}</div>
          <div className="form-field"><label htmlFor="salary-from">Berlaku mulai</label><input id="salary-from" type="date" required value={start} aria-invalid={Boolean(errors.effective_from)} aria-describedby={'salary-from-hint' + (errors.effective_from ? ' salary-from-error' : '')} onChange={event => setStart(event.target.value)} />{errors.effective_from && <p className="error" id="salary-from-error">{errors.effective_from}</p>}<p className="hint" id="salary-from-hint">Tanggal yang sama dengan periode terakhir mengoreksi jumlahnya.</p></div>
        </fieldset>
        <section aria-labelledby="salary-history-title"><h3 id="salary-history-title">Riwayat</h3>
          {history ? history.length ? <table className="salary-history"><thead><tr><th scope="col">Komponen</th><th scope="col">Jumlah</th><th scope="col">Berlaku</th></tr></thead><tbody>{history.map(row => <tr key={row.id}>
            <td><span className="mobile-label" aria-hidden="true">Komponen</span>{componentLabel(row.component_code)}</td>
            <td className="salary-amount"><span className="mobile-label" aria-hidden="true">Jumlah</span>{formatAmount(row.amount)}</td>
            <td><span className="mobile-label" aria-hidden="true">Berlaku</span>{formatDate(row.effective_from)} – {row.effective_until ? formatDate(row.effective_until, -1) : 'sekarang'}</td>
          </tr>)}</tbody></table> : <p className="hint">Belum ada riwayat gaji.</p>
            : loadError ? <div role="alert"><p>{errorText(loadError)}</p><button type="button" onClick={() => { setLoadError(null); setAttempt(value => value + 1); }}>Coba lagi</button></div>
            : <p role="status">Memuat riwayat…</p>}
        </section>
      </div>
      <footer className="branch-dialog-footer"><button type="button" onClick={requestClose} disabled={busy || checking}>Tutup</button><button type="submit" className="primary" disabled={busy || uncertain || !amount.trim()}>{busy ? 'Menyimpan…' : 'Simpan gaji'}</button></footer>
    </form>
  </dialog>;
}
