"use client";

import { useQuery } from "@tanstack/react-query";
import { Loader2, Pencil, Plus, Scale } from "lucide-react";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { ConfirmDialog } from "@/components/shared/dialogs";
import { Panel } from "@/components/shared/panel";
import { ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, api, errorMessage } from "@/lib/api";
import { days, useTimeAction, type Balance, type Holiday, type WorkPolicy } from "@/lib/time";
import { HolidayList } from "./leave";

interface LeaveType {
  id: string;
  name: string;
  code: string;
  annualDays: number;
  accrual: "UPFRONT" | "MONTHLY";
  carryForwardMax: number;
  isPaid: boolean;
  tracksBalance: boolean;
  allowHalfDay: boolean;
  encashable: boolean;
  isActive: boolean;
}
type TypeForm = Omit<LeaveType, "id"> & { id?: string };
const BLANK_TYPE: TypeForm = { name: "", code: "", annualDays: 12, accrual: "UPFRONT", carryForwardMax: 0, isPaid: true, tracksBalance: true, allowHalfDay: true, encashable: false, isActive: true };
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const fieldsOf = (err: unknown) => (err instanceof ApiError ? (err.fields ?? {}) : {});
const Check = ({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) => (
  <label className="flex items-center gap-2.5 text-sm">
    <input type="checkbox" className="size-4 accent-primary" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    {label}
  </label>
);

/** Leave types (including which are paid out on leaving), holidays, working hours and manual balance corrections. People operations only. */
export function LeaveSetup({ year }: { year: number }) {
  return (
    <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-2">
      <Types />
      <Holidays year={year} />
      <Policy />
      <Adjust />
    </div>
  );
}

function Types() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["leave", "types"], queryFn: () => api<LeaveType[]>("/leave/types") });
  const [editing, setEditing] = useState<TypeForm | null>(null);
  return (
    <Panel
      title="Leave types"
      description="Changes to days per year apply to grants from now on"
      className="lg:col-span-2"
      bodyClassName="px-0 pb-0"
      action={<Button size="sm" variant="outline" onClick={() => setEditing(BLANK_TYPE)}><Plus aria-hidden />Add type</Button>}
    >
      {isPending ? <Skeleton className="mx-5 mb-5 h-32" /> : error ? <ErrorState message={errorMessage(error)} onRetry={() => refetch()} /> : (
        <ul className="divide-y">
          {data.map((t) => (
            <li key={t.id} className="flex items-center gap-4 px-5 py-3.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{t.name} <span className="ml-1 text-xs font-normal text-muted-foreground">{t.code}</span>{t.isActive ? null : <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">Not in use</span>}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t.tracksBalance ? `${days(t.annualDays)} a year, ${t.accrual === "MONTHLY" ? "added monthly" : "granted in January"} · ${t.carryForwardMax ? `up to ${days(t.carryForwardMax)} carried over` : "unused days lapse"}` : "No balance; each request is approved on its own"}
                  {" · "}{t.isPaid ? "paid" : "unpaid"}{t.allowHalfDay ? "" : " · whole days only"}{t.encashable ? " · paid out on leaving" : ""}
                </p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => setEditing(t)}><Pencil aria-hidden />Edit</Button>
            </li>
          ))}
        </ul>
      )}
      <TypeDialog value={editing} onClose={() => setEditing(null)} />
    </Panel>
  );
}

function TypeDialog({ value, onClose }: { value: TypeForm | null; onClose: () => void }) {
  const [form, setForm] = useState<TypeForm>(BLANK_TYPE);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<TypeForm | null>(null);
  if (value && value !== shown) { setShown(value); setForm(value); setErrors({}); }
  const save = useTimeAction(() => {
    const { id, ...body } = form;
    return api(id ? `/leave/types/${id}` : "/leave/types", { method: id ? "PUT" : "POST", body });
  }, form.id ? "Leave type updated." : "Leave type added. Everyone has been granted it.");
  const set = (patch: Partial<TypeForm>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  const number = (v: string) => (v === "" ? 0 : Number(v));
  return (
    <Dialog open={!!value} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); save.mutate(undefined, { onSuccess: onClose, onError: (err) => setErrors(fieldsOf(err)) }); }}>
          <DialogHeader>
            <DialogTitle>{form.id ? "Edit leave type" : "Add a leave type"}</DialogTitle>
            <DialogDescription>Existing balances are never rewritten. Past grants stay as they were.</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem]">
            <Field label="Name" required error={errors.name}><Input className="h-10" maxLength={60} value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
            <Field label="Code" required error={errors.code}><Input className="h-10 uppercase" maxLength={8} value={form.code} onChange={(e) => set({ code: e.target.value })} /></Field>
          </div>
          <Check label="Has a yearly balance" checked={form.tracksBalance} onChange={(v) => set({ tracksBalance: v })} />
          {form.tracksBalance ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Field label="Days a year" required error={errors.annualDays}><Input className="h-10" type="number" min={0} max={366} step={0.5} value={form.annualDays} onChange={(e) => set({ annualDays: number(e.target.value) })} /></Field>
              <Field label="Granted" required>
                <NativeSelect value={form.accrual} onChange={(e) => set({ accrual: e.target.value as "UPFRONT" | "MONTHLY" })}>
                  <option value="UPFRONT">In January</option>
                  <option value="MONTHLY">Monthly</option>
                </NativeSelect>
              </Field>
              <Field label="Carry over, up to" error={errors.carryForwardMax} hint="0 = unused days lapse"><Input className="h-10" type="number" min={0} max={366} step={0.5} value={form.carryForwardMax} onChange={(e) => set({ carryForwardMax: number(e.target.value) })} /></Field>
            </div>
          ) : null}
          <div className="flex flex-col gap-2">
            <Check label="Paid" checked={form.isPaid} onChange={(v) => set({ isPaid: v })} />
            <Check label="Can be taken as a half day" checked={form.allowHalfDay} onChange={(v) => set({ allowHalfDay: v })} />
            {form.tracksBalance ? <Check label="Unused days are paid out when someone leaves" checked={form.encashable} onChange={(v) => set({ encashable: v })} /> : null}
            <Check label="In use (can be requested)" checked={form.isActive} onChange={(v) => set({ isActive: v })} />
          </div>
          {save.error && !Object.keys(errors).length ? <p role="alert" className="text-sm text-destructive">{errorMessage(save.error)}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Holidays({ year }: { year: number }) {
  const [shown, setShown] = useState(year);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["holidays", shown], queryFn: () => api<{ items: (Holiday & { id: string })[]; locations: string[] }>("/holidays", { query: { year: shown } }) });
  const [form, setForm] = useState({ date: "", name: "", location: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [removing, setRemoving] = useState<Holiday | null>(null);
  const add = useTimeAction(() => api("/holidays", { method: "POST", body: form }), "Holiday added.");
  const remove = useTimeAction((id: string) => api(`/holidays/${id}`, { method: "DELETE" }), "Holiday removed.");
  return (
    <Panel
      title="Holidays"
      description="Holidays do not use leave and are not counted as absence"
      action={
        <NativeSelect aria-label="Year" className="h-8 w-24" value={shown} onChange={(e) => setShown(Number(e.target.value))}>
          {[year - 1, year, year + 1].map((y) => <option key={y} value={y}>{y}</option>)}
        </NativeSelect>
      }
    >
      {isPending ? <Skeleton className="h-32" /> : error ? <ErrorState message={errorMessage(error)} onRetry={() => refetch()} /> : (
        <>
          <HolidayList items={data.items} onRemove={setRemoving} />
          <form
            className="mt-5 grid grid-cols-1 gap-3 border-t pt-4 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!form.date) return setErrors({ date: "Choose a date." });
              add.mutate(undefined, { onSuccess: () => { setForm({ date: "", name: "", location: "" }); setErrors({}); }, onError: (err) => setErrors(fieldsOf(err)) });
            }}
          >
            <Field label="Date" required error={errors.date}><Input type="date" className="h-10" value={form.date} onChange={(e) => { setForm({ ...form, date: e.target.value }); setErrors({}); }} /></Field>
            <Field label="Name" required error={errors.name}><Input className="h-10" maxLength={80} value={form.name} onChange={(e) => { setForm({ ...form, name: e.target.value }); setErrors({}); }} /></Field>
            <Field label="Applies to">
              <NativeSelect value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })}>
                <option value="">Every location</option>
                {data.locations.map((l) => <option key={l} value={l}>{l} only</option>)}
              </NativeSelect>
            </Field>
            <Button type="submit" variant="outline" className="h-10 self-end" disabled={add.isPending}>{add.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Plus aria-hidden />}Add holiday</Button>
          </form>
        </>
      )}
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} title={`Remove ${removing?.name}?`} description="Leave already approved across this date keeps the days it was charged." confirmLabel="Remove" destructive pending={remove.isPending} onConfirm={() => remove.mutate(removing!.id!, { onSuccess: () => setRemoving(null) })} />
    </Panel>
  );
}

function Policy() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["work-policy"], queryFn: () => api<WorkPolicy>("/work-policy") });
  const [draft, setDraft] = useState<WorkPolicy | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const form = draft ?? data;
  const save = useTimeAction(() => api<WorkPolicy>("/work-policy", { method: "PUT", body: form }), "Working time updated.");
  const set = (patch: Partial<WorkPolicy>) => { setDraft({ ...form!, ...patch }); setErrors({}); };
  return (
    <Panel title="Working time" description="Used to count leave days and to judge a full or half day of attendance">
      {isPending ? <Skeleton className="h-40" /> : error || !form ? <ErrorState message={errorMessage(error)} onRetry={() => refetch()} /> : (
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: () => setDraft(null), onError: (err) => setErrors(fieldsOf(err)) }); }}>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Working days</legend>
            <div className="flex flex-wrap gap-2">
              {WEEKDAYS.map((d, i) => {
                const on = form.workdays.includes(i);
                return (
                  <button key={d} type="button" aria-pressed={on} onClick={() => set({ workdays: on ? form.workdays.filter((x) => x !== i) : [...form.workdays, i].sort() })} className={`h-9 rounded-lg border px-3 text-sm font-medium transition-colors duration-150 pointer-coarse:h-11 ${on ? "border-primary bg-primary/12 text-foreground" : "text-muted-foreground hover:bg-accent"}`}>
                    {d}
                  </button>
                );
              })}
            </div>
            {errors.workdays ? <p role="alert" className="mt-1.5 text-xs text-destructive">{errors.workdays}</p> : null}
          </fieldset>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Full day, hours" error={errors.minFullDayMinutes}><Input className="h-10" type="number" min={1} max={16} step={0.5} value={form.minFullDayMinutes / 60} onChange={(e) => set({ minFullDayMinutes: Math.round(Number(e.target.value) * 60) })} /></Field>
            <Field label="Half day, hours" error={errors.minHalfDayMinutes}><Input className="h-10" type="number" min={0.5} max={15} step={0.5} value={form.minHalfDayMinutes / 60} onChange={(e) => set({ minHalfDayMinutes: Math.round(Number(e.target.value) * 60) })} /></Field>
            <Field label="Time zone" error={errors.timezone} hint="e.g. Asia/Kolkata"><Input className="h-10" maxLength={60} value={form.timezone} onChange={(e) => set({ timezone: e.target.value.trim() })} /></Field>
          </div>
          <div><Button type="submit" disabled={!draft || save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save working time</Button></div>
        </form>
      )}
    </Panel>
  );
}

interface Found { id: string; fullName: string; jobTitle: string }
interface EmployeeLeave { balances: Balance[] }

function Adjust() {
  const [q, setQ] = useState("");
  const [person, setPerson] = useState<Found | null>(null);
  const [form, setForm] = useState({ leaveTypeId: "", days: "", note: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const search = useQuery({ queryKey: ["employees", "pick", q], queryFn: () => api<{ items: Found[] }>("/employees", { query: { q, pageSize: 6 } }), enabled: q.trim().length >= 2 && !person });
  const leave = useQuery({ queryKey: ["leave", "employee", person?.id], queryFn: () => api<EmployeeLeave>(`/leave/employees/${person!.id}`), enabled: !!person });
  const tracked = leave.data?.balances.filter((b) => b.tracksBalance) ?? [];
  const adjust = useTimeAction(() => api("/leave/adjustments", { method: "POST", body: { employeeId: person!.id, leaveTypeId: form.leaveTypeId || tracked[0]?.leaveTypeId, days: Number(form.days), note: form.note } }), "Balance adjusted and recorded.");
  return (
    <Panel title="Adjust a balance" description="For corrections, such as days brought over from another system. Every adjustment is recorded with its reason.">
      {!person ? (
        <>
          <Field label="Employee"><Input className="h-10" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
          {search.data?.items.length ? (
            <ul className="mt-2 divide-y rounded-xl border">
              {search.data.items.map((e) => (
                <li key={e.id}><button type="button" className="flex w-full flex-col px-3 py-2 text-left text-sm hover:bg-accent/70" onClick={() => { setPerson(e); setForm({ leaveTypeId: "", days: "", note: "" }); setErrors({}); }}><span className="font-medium">{e.fullName}</span><span className="text-xs text-muted-foreground">{e.jobTitle}</span></button></li>
              ))}
            </ul>
          ) : q.trim().length >= 2 && search.data ? <p className="mt-2 text-sm text-muted-foreground">Nobody matches “{q}”.</p> : null}
        </>
      ) : (
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (!form.days || Number(form.days) === 0) return setErrors({ days: "Enter a number of days." }); adjust.mutate(undefined, { onSuccess: () => { setForm({ leaveTypeId: "", days: "", note: "" }); setErrors({}); }, onError: (err) => setErrors(fieldsOf(err)) }); }}>
          <div className="flex items-center justify-between gap-3 rounded-xl bg-muted/50 px-3.5 py-2.5">
            <div className="min-w-0"><p className="truncate text-sm font-medium">{person.fullName}</p><p className="truncate text-xs text-muted-foreground">{tracked.map((b) => `${b.code} ${b.balance}`).join(" · ") || "Loading balances…"}</p></div>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setPerson(null); setQ(""); }}>Change</Button>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem]">
            <Field label="Leave type" required error={errors.leaveTypeId}>
              <NativeSelect value={form.leaveTypeId || tracked[0]?.leaveTypeId || ""} onChange={(e) => setForm({ ...form, leaveTypeId: e.target.value })}>{tracked.map((b) => <option key={b.leaveTypeId} value={b.leaveTypeId}>{b.name}</option>)}</NativeSelect>
            </Field>
            <Field label="Days" required error={errors.days} hint="Negative to remove"><Input className="h-10" type="number" step={0.5} value={form.days} onChange={(e) => { setForm({ ...form, days: e.target.value }); setErrors({}); }} /></Field>
          </div>
          <Field label="Reason" required error={errors.note}><Input className="h-10" maxLength={300} value={form.note} onChange={(e) => { setForm({ ...form, note: e.target.value }); setErrors({}); }} /></Field>
          {adjust.error && !Object.keys(errors).length ? <p role="alert" className="text-sm text-destructive">{errorMessage(adjust.error)}</p> : null}
          <div><Button type="submit" disabled={adjust.isPending || !tracked.length}>{adjust.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Scale aria-hidden />}Record adjustment</Button></div>
        </form>
      )}
    </Panel>
  );
}
