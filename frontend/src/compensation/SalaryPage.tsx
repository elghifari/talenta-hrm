import { useEffect, useMemo, useRef, useState } from 'react';
import { useOutletContext } from 'react-router';
import { errorText } from '../api/client';
import { PageTitle } from '../app/PageTitle';
import { useSession } from '../auth/SessionProvider';
import { EmployeeTable } from '../employees/EmployeeTable';
import type { Employee } from '../employees/types';
import { useEmployeeRead } from '../employees/useEmployeeRead';
import { useUnsavedChanges } from '../employees/useUnsavedChanges';
import { SalaryDialog } from './SalaryDialog';
import { components, decodeSalaryRows, formatAmount, type Amounts } from './types';

function Salary() {
  const resource = useEmployeeRead('/api/employees/compensation/', decodeSalaryRows);
  const [overrides, setOverrides] = useState<Record<string, Amounts>>({});
  const [open, setOpen] = useState<Employee | null>(null);
  const [dirty, setDraftDirty] = useState(false);
  const { setDirty } = useOutletContext<{ setDirty(value: boolean): void }>();
  const allowLeave = useRef(false); const blocker = useUnsavedChanges(dirty, allowLeave);
  useEffect(() => { setDirty(dirty); return () => setDirty(false); }, [dirty, setDirty]);
  const listed = useMemo(() => new Map(resource.data?.map(row => [row.id, row.amounts])), [resource.data]);
  const amountsOf = (id: string) => overrides[id] ?? listed.get(id) ?? {};
  const columns = components.map(({ code, label }) => ({ key: code, label, value: (employee: Employee) => formatAmount(amountsOf(employee.id)[code]) }));
  function close(uncertain: boolean) { setOpen(null); setDraftDirty(false); if (uncertain) { setOverrides({}); resource.retry(); } }
  return <><div className="page-heading"><div><PageTitle>Gaji</PageTitle><p>Komponen gaji yang berlaku hari ini. Pilih nama pegawai untuk mengubah gaji atau melihat riwayat.</p></div></div>
    {blocker.state === 'blocked' && <section className="notice" role="alertdialog" aria-label="Perubahan gaji belum disimpan" onKeyDown={event => { if (event.key === 'Escape') blocker.reset(); }}><p>Perubahan gaji belum disimpan. Tinggalkan halaman?</p><div className="form-actions"><button autoFocus onClick={() => blocker.reset()}>Tetap di halaman</button><button onClick={() => blocker.proceed()}>Tinggalkan halaman</button></div></section>}
    {resource.loading && <p role="status">Memuat data gaji…</p>}
    {Boolean(resource.error) && <div role="alert"><p>{errorText(resource.error)}</p><button onClick={resource.retry}>Coba lagi</button></div>}
    {resource.data && (resource.data.length ? <EmployeeTable employees={resource.data} showPrivate={false} extraColumns={columns} openEmployee={setOpen} /> : <section className="empty"><h2>Belum ada pegawai</h2><p>Tambahkan pegawai terlebih dahulu di Data pegawai.</p></section>)}
    {open && <SalaryDialog key={open.id} employee={open} amounts={amountsOf(open.id)} reportDirty={setDraftDirty} saved={amounts => setOverrides(previous => ({ ...previous, [open.id]: amounts }))} close={close} />}
  </>;
}
export function SalaryPage() {
  const { identity } = useSession();
  return identity?.capabilities.employees_write ? <Salary /> : <PageTitle>Akses tidak diizinkan</PageTitle>;
}
