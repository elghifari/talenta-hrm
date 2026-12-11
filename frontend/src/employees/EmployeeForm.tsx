import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useOutletContext } from 'react-router';
import { PageTitle } from '../app/PageTitle';
import { ApiError, errorText, isAbort } from '../api/client';
import { useSession } from '../auth/SessionProvider';
import { changedFields, saveEmployee } from './api';
import { decodeEmployee, type Employee, type EmployeeInput } from './types';
import { useUnsavedChanges } from './useUnsavedChanges';
import { EmployeeGroupingFields } from './EmployeeGroupingFields';
import { employeeFields } from './fields';
import { classificationFields, type EmploymentStatus, type PkwtType } from './classification';
type Errors = Partial<Record<keyof EmployeeInput, string>>;
export function EmployeeForm({ employee }: { employee?: Employee }) {
  const original = employee ?? { employee_code: '', full_name: '' };
  const [values, setValues] = useState<EmployeeInput>({ employee_code: original.employee_code, full_name: original.full_name, branch: employee?.branch ?? null, division: employee?.division ?? null, date_of_birth: employee?.date_of_birth ?? null, job_title: employee?.job_title ?? '', level: employee?.level ?? '', start_date: employee?.start_date ?? null, contract_expiry: employee?.employment_status === 'permanen' ? null : employee?.contract_expiry ?? null, employment_status: employee?.employment_status ?? '', pkwt_type: employee?.employment_status === 'magang' ? 'yayasan' : employee?.employment_status === 'kontrak' ? employee.pkwt_type ?? '' : '' });
  const [errors, setErrors] = useState<Errors>({}); const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false); const [confirmed, setConfirmed] = useState(false); const [uncertain, setUncertain] = useState(false);
  const { request } = useSession(); const navigate = useNavigate();
  const { setDirty } = useOutletContext<{ setDirty(value: boolean): void }>();
  const alive = useRef(true); const controller = useRef(new AbortController()); const allowLeave = useRef(false);
  const changes = changedFields(original, values); const dirty = !confirmed && Object.keys(changes).length > 0;
  const blocker = useUnsavedChanges(dirty || busy, allowLeave);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => { setDirty(dirty); return () => setDirty(false); }, [setDirty, dirty]);
  useEffect(() => () => { alive.current = false; controller.current.abort(); }, []);
  const focusField = useRef<string | null>(null);
  // Focus after the render that re-enables the fields; a disabled input ignores focus().
  useEffect(() => {
    if (busy || !focusField.current) return;
    (form.current?.elements.namedItem(focusField.current) as HTMLElement | null)?.focus(); focusField.current = null;
  }, [busy, errors]);
  function showErrors(next: Errors) {
    setErrors(next); focusField.current = Object.keys(next)[0] ?? null;
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (busy || confirmed || uncertain) return;
    const next: Errors = {};
    const input: EmployeeInput = { employee_code: values.employee_code.trim(), full_name: values.full_name.trim(), ...(employee || values.branch ? { branch: values.branch ?? null } : {}), ...(employee || values.division ? { division: values.division ?? null } : {}) };
    for (const field of ['date_of_birth', 'start_date', 'contract_expiry'] as const) if (employee || values[field]) input[field] = values[field] || null;
    for (const field of ['job_title', 'level'] as const) if (employee || values[field]?.trim()) input[field] = values[field]?.trim() ?? '';
    if (employee || values.employment_status) input.employment_status = values.employment_status ?? '';
    if (employee || values.employment_status || values.pkwt_type) input.pkwt_type = values.pkwt_type ?? '';
    if (!input.employee_code) next.employee_code = 'Kode pegawai wajib diisi.';
    else if (input.employee_code.length > 64) next.employee_code = 'Kode pegawai maksimal 64 karakter.';
    if (!input.full_name) next.full_name = 'Nama lengkap wajib diisi.';
    else if (input.full_name.length > 200) next.full_name = 'Nama lengkap maksimal 200 karakter.';
    if (values.employment_status === 'kontrak' && !values.pkwt_type) next.pkwt_type = 'Tipe PKWT wajib diisi untuk status Kontrak.';
    if (Object.keys(next).length) { showErrors(next); return; }
    const payload = employee ? changedFields(original, input) : input;
    if ('employment_status' in payload) payload.pkwt_type = payload.employment_status === 'kontrak' ? input.pkwt_type ?? '' : payload.employment_status === 'magang' ? 'yayasan' : '';
    if (employee && !Object.keys(payload).length) return;
    setBusy(true); setErrors({}); setSummary('');
    try {
      const saved = await saveEmployee(request, payload, employee?.id, controller.current.signal);
      if (!alive.current) return;
      allowLeave.current = true; setConfirmed(true); setDirty(false);
      try {
        decodeEmployee(await request('/api/employees/' + saved.id + '/', { signal: controller.current.signal }));
      } catch (e) {
        if (isAbort(e) || !alive.current) return;
        setSummary('Data tersimpan, tetapi belum dapat dimuat ulang. Buka detail untuk memeriksa data terbaru.');
        return;
      }
      if (alive.current) navigate('/employees/' + saved.id, { replace: true, state: { saved: true } });
    } catch (error) {
      if (!alive.current || isAbort(error)) return;
      if (error instanceof ApiError && error.status === 400 && error.body && typeof error.body === 'object') {
        const fields: Errors = {}; const other: string[] = [];
        for (const [key, value] of Object.entries(error.body)) {
          const text = Array.isArray(value) && value.every(x => typeof x === 'string') ? value.join(' ') : typeof value === 'string' ? value : 'Data tidak valid.';
          if ([...employeeFields, ...classificationFields].some(field => field.key === key) || key === 'branch' || key === 'division') fields[key as keyof EmployeeInput] = text; else other.push(text);
        }
        showErrors(fields); setSummary(other.join(' '));
      } else { setSummary(errorText(error)); if (error instanceof ApiError && error.writeOutcome === 'uncertain') setUncertain(true); }
    } finally { if (alive.current) setBusy(false); }
  }
  return <><Link className="back" to={employee ? '/employees/' + employee.id : '/employees'}>Kembali ke {employee ? 'detail pegawai' : 'data pegawai'}</Link>
    <div className="page-heading"><div><PageTitle>{employee ? 'Ubah data pegawai' : 'Tambah pegawai'}</PageTitle><p>{employee ? 'Perbarui identitas pegawai.' : 'Buat identitas pegawai. Penugasan unit dilakukan terpisah.'}</p></div></div>
    {blocker.state === 'blocked' && <section className="notice" role="alertdialog" aria-label="Perubahan belum disimpan"><p>Perubahan belum disimpan. Tinggalkan halaman ini?</p><div className="form-actions"><button autoFocus onClick={() => blocker.reset()}>Tetap mengedit</button><button onClick={() => blocker.proceed()}>Tinggalkan halaman</button></div></section>}
    {summary && <div className={confirmed ? 'notice' : 'error'} role="alert"><p>{summary}</p>{(confirmed || uncertain) && <Link to={employee ? '/employees/' + employee.id : '/employees'}>Periksa data tersimpan</Link>}</div>}
    {confirmed ? <Link to={employee ? '/employees/' + employee.id : '/employees'}>Buka data pegawai</Link> : <form ref={form} className="record" onSubmit={submit} noValidate>
      <div className="form-field"><label htmlFor="employee-code">Kode pegawai</label><input id="employee-code" name="employee_code" value={values.employee_code} maxLength={64} required aria-invalid={Boolean(errors.employee_code)} aria-describedby={errors.employee_code ? 'code-error' : undefined} disabled={busy || uncertain} onChange={e => setValues(v => ({ ...v, employee_code: e.target.value }))} />{errors.employee_code && <p className="error" id="code-error">{errors.employee_code}</p>}</div>
      <div className="form-field"><label htmlFor="employee-name">Nama lengkap</label><input id="employee-name" name="full_name" value={values.full_name} maxLength={200} required aria-invalid={Boolean(errors.full_name)} aria-describedby={errors.full_name ? 'name-error' : undefined} disabled={busy || uncertain} onChange={e => setValues(v => ({ ...v, full_name: e.target.value }))} />{errors.full_name && <p className="error" id="name-error">{errors.full_name}</p>}</div>
      <EmployeeGroupingFields values={values} employee={employee} disabled={busy || uncertain} errors={errors} change={(key, value) => setValues(previous => key === 'branch' && previous.branch !== value ? { ...previous, branch: value, division: null } : { ...previous, [key]: value })} />
      <fieldset className="employee-profile-fields"><legend>Data kepegawaian</legend>
        {classificationFields.filter(field => field.key !== 'pkwt_type' || values.employment_status === 'kontrak').map(field => <div className="form-field" key={field.key}>
          <label htmlFor={'employee-' + field.key}>{field.label}</label>
          <select id={'employee-' + field.key} name={field.key} value={values[field.key] ?? ''} disabled={busy || uncertain} required={field.key === 'pkwt_type'} aria-invalid={Boolean(errors[field.key])} aria-describedby={errors[field.key] ? field.key + '-error' : undefined} onChange={event => {
            const value = event.target.value;
            setValues(previous => field.key === 'employment_status' ? { ...previous, employment_status: value as EmploymentStatus, pkwt_type: value === 'magang' ? 'yayasan' : value === 'kontrak' && previous.employment_status === 'kontrak' ? previous.pkwt_type : '', contract_expiry: value === 'permanen' ? null : previous.contract_expiry } : { ...previous, pkwt_type: value as PkwtType });
            if (field.key === 'employment_status') setErrors(previous => ({ ...previous, pkwt_type: undefined }));
            if (field.key === 'employment_status' && value === 'permanen') setErrors(previous => ({ ...previous, contract_expiry: undefined }));
          }}>{field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
          {errors[field.key] && <p className="error" id={field.key + '-error'}>{errors[field.key]}</p>}
        </div>)}
        {employeeFields.filter(field => field.key !== 'employee_code' && field.key !== 'full_name').map(field => <div className="form-field" key={field.key}><label htmlFor={'employee-' + field.key}>{field.label}</label><input id={'employee-' + field.key} name={field.key} type={field.type} maxLength={'maxLength' in field ? field.maxLength : undefined} value={values[field.key] ?? ''} disabled={busy || uncertain || (field.key === 'contract_expiry' && values.employment_status === 'permanen')} aria-invalid={Boolean(errors[field.key])} aria-describedby={errors[field.key] ? field.key + '-error' : undefined} onChange={event => { const value = event.target.value; setValues(previous => ({ ...previous, [field.key]: field.type === 'date' ? value || null : value })); }} />{errors[field.key] && <p className="error" id={field.key + '-error'}>{errors[field.key]}</p>}</div>)}
      </fieldset>
      <div className="form-actions"><button className="primary" disabled={busy || uncertain || (Boolean(employee) && !dirty)} type="submit">{busy ? 'Menyimpan…' : employee ? 'Simpan perubahan' : 'Simpan pegawai'}</button><button type="button" disabled={busy} onClick={() => navigate(employee ? '/employees/' + employee.id : '/employees')}>Batal</button></div>
    </form>}
  </>;
}
