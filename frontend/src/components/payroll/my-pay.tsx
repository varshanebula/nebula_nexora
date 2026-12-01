"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Banknote, ChevronRight, Download, Loader2, Printer, ReceiptText, ReceiptIndianRupee } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { useDownload } from "@/lib/download";
import { formatDate } from "@/lib/format";
import { money, moneyExact, monthName, type Breakdown, type Line, type LoanView, type Payslip } from "@/lib/payroll";
import { cn } from "@/lib/utils";
import { TaxWorkingView } from "./tax"; // shown on each payslip

interface MyPay {
  linked: boolean;
  salary?: (Breakdown & { effectiveFrom: string }) | null;
  payslips?: { id: string; month: string; net: number; gross: number; payableDays: number; lopDays: number; paid: boolean }[];
  loans?: LoanView[];
}
interface MySettlementSummary { status: "APPROVED" | "PAID"; net: number; lastWorkingDay: string }

export const ESTIMATE_NOTE = "Tax and statutory deductions are calculated from the rates your organisation has set. They are estimates until confirmed by payroll.";

/** Earnings on one side, deductions on the other, the way a payslip or settlement is read. */
export function Lines({ title, lines, total, totalLabel }: { title: string; lines: Line[]; total: number; totalLabel: string }) {
  return (
    <div>
      <h3 className="mb-2 text-xs font-semibold text-muted-foreground">{title}</h3>
      <table className="w-full text-sm">
        <tbody>
          {lines.length ? lines.map((l, i) => (
            <tr key={`${l.code}-${i}`} className="border-b">
              <th scope="row" className="py-2 pr-3 text-left font-normal">{l.label}</th>
              <td className="py-2 text-right tabular-nums">{moneyExact(l.amount)}</td>
            </tr>
          )) : <tr className="border-b"><td className="py-2 text-muted-foreground" colSpan={2}>None</td></tr>}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" className="pt-2.5 pr-3 text-left font-semibold">{totalLabel}</th>
            <td className="pt-2.5 text-right font-semibold tabular-nums">{moneyExact(total)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function MyPay() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "me"], queryFn: () => api<MyPay>("/payroll/me") });
  const settlement = useQuery({ queryKey: ["payroll", "settlement", "mine"], queryFn: () => api<MySettlementSummary | null>("/payroll/settlements/mine") });
  if (isPending) return <><PageHeader title="My pay" /><Skeleton className="h-64 rounded-2xl" /></>;
  if (error) return <><PageHeader title="My pay" /><div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;
  if (!data.linked) return <><PageHeader title="My pay" /><div className="panel"><EmptyState icon={Banknote} title="This login has no pay record" description="Pay belongs to an employee record, and this account is not linked to one." /></div></>;
  const s = data.salary;
  const openLoans = data.loans!.filter((l) => l.status === "OPEN");
  return (
    <>
      <PageHeader title="My pay" description="Your salary, payslips and any loans. Only you and payroll can see this." actions={<Button variant="outline" nativeButton={false} render={<Link href="/pay/tax" />}><ReceiptIndianRupee aria-hidden />Tax declaration</Button>} />
      {settlement.data ? (
        <Link href="/pay/settlement" className="panel mb-5 flex items-center gap-4 p-5 transition-colors duration-150 hover:border-primary/40">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary"><Banknote className="size-5" aria-hidden /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">Your full-and-final settlement is ready</span>
            <span className="block text-sm text-muted-foreground">{settlement.data.net < 0 ? `You owe ${money(-settlement.data.net)}` : `${money(settlement.data.net)} ${settlement.data.status === "PAID" ? "was paid" : "is payable"}`} · last working day {formatDate(settlement.data.lastWorkingDay)}</span>
          </span>
          <ChevronRight className="size-5 text-muted-foreground" aria-hidden />
        </Link>
      ) : null}
      <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-3">
        <div className="flex flex-col gap-5 lg:col-span-2">
          <Panel title="Payslips" bodyClassName="px-0 pb-0">
            {data.payslips!.length ? (
              <ul className="divide-y">
                {data.payslips!.map((p) => (
                  <li key={p.id}>
                    <Link href={`/pay/payslips/${p.id}`} className="flex items-center gap-4 px-5 py-3.5 transition-colors duration-150 hover:bg-accent/60">
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><ReceiptText className="size-4" aria-hidden /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">{monthName(p.month)}</span>
                        <span className="block text-xs text-muted-foreground">{p.payableDays} days paid{p.lopDays ? ` · ${p.lopDays} unpaid` : ""} · {p.paid ? "paid" : "approved, payment pending"}</span>
                      </span>
                      <span className="text-right">
                        <span className="block text-sm font-semibold tabular-nums">{money(p.net)}</span>
                        <span className="block text-xs text-muted-foreground">take-home</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState compact icon={ReceiptText} title="No payslips yet" description="A payslip appears here once that month's payroll is approved." />
            )}
          </Panel>
          {openLoans.length || data.loans!.length ? (
            <Panel title="Loans and advances" bodyClassName="px-0 pb-0">
              <ul className="divide-y">
                {data.loans!.map((l) => (
                  <li key={l.id} className="px-5 py-3.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <p className="text-sm font-medium">{l.label}</p>
                      <p className="text-sm tabular-nums">{l.status === "OPEN" ? <><span className="font-semibold">{money(l.outstanding)}</span> <span className="text-muted-foreground">left</span></> : <span className="text-status-ready">Repaid</span>}</p>
                    </div>
                    <div role="progressbar" aria-label={`${l.label} repaid`} aria-valuemin={0} aria-valuemax={l.principal} aria-valuenow={l.repaid} className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${(l.repaid / l.principal) * 100}%` }} /></div>
                    <p className="mt-1.5 text-xs text-muted-foreground">{money(l.repaid)} of {money(l.principal)} repaid{l.status === "OPEN" ? ` · ${money(l.emi)} deducted each month` : ""}</p>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
        </div>
        <Panel title="Current salary" description={s ? `From ${formatDate(s.effectiveFrom)}` : undefined}>
          {s ? (
            <>
              <p className="text-3xl font-semibold tracking-tight tabular-nums">{money(s.monthlyGross)}<span className="ml-1 text-sm font-medium text-muted-foreground">gross a month</span></p>
              <dl className="mt-4 flex flex-col text-sm">
                {[["Basic pay", s.components.basic], ["House rent allowance", s.components.hra], ["Special allowance", s.components.special]].map(([label, value]) => (
                  <div key={String(label)} className="flex justify-between gap-3 border-b py-2"><dt className="text-muted-foreground">{label}</dt><dd className="tabular-nums">{money(Number(value))}</dd></div>
                ))}
                {s.deductions.map((d) => <div key={d.code} className="flex justify-between gap-3 border-b py-2"><dt className="text-muted-foreground">{d.label}</dt><dd className="tabular-nums">− {money(d.amount)}</dd></div>)}
                <div className="flex justify-between gap-3 pt-2.5"><dt className="font-semibold">Take-home in a full month</dt><dd className="font-semibold tabular-nums">{money(s.net)}</dd></div>
              </dl>
              <p className="mt-4 text-xs text-muted-foreground">{ESTIMATE_NOTE}</p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Your salary has not been entered yet. Payroll will add it.</p>
          )}
        </Panel>
      </div>
    </>
  );
}

/** One payslip, laid out to print cleanly on a single page. */
export function PayslipView({ backHref = "/pay", backLabel = "My pay" }: { backHref?: string; backLabel?: string }) {
  const { id } = useParams<{ id: string }>();
  const { data: p, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "payslip", id], queryFn: () => api<Payslip>(`/payroll/payslips/${id}`) });
  const pdf = useDownload();
  const back = <Link href={backHref} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground print:hidden"><ArrowLeft className="size-4" aria-hidden />{backLabel}</Link>;
  if (isPending) return <>{back}<Skeleton className="h-96 rounded-2xl" /></>;
  if (error) return <>{back}<div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;
  return (
    <>
      {back}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <h1 className="text-2xl font-semibold tracking-tight">Payslip for {monthName(p.month)}</h1>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => window.print()}><Printer aria-hidden />Print</Button>
          <Button disabled={!!pdf.busy} onClick={() => pdf.run(`/payroll/payslips/${p.id}/pdf`)}>{pdf.busy ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}Download PDF</Button>
        </div>
      </div>
      <article className={cn("panel mx-auto max-w-3xl p-6 sm:p-8", "print:max-w-none print:border-0 print:bg-white print:p-0 print:text-black print:shadow-none")}>
        <header className="flex flex-wrap items-start justify-between gap-4 border-b pb-5">
          <div>
            <p className="text-lg font-semibold">{p.organization}</p>
            <p className="text-sm text-muted-foreground">Payslip · {monthName(p.month)}</p>
          </div>
          <p className="text-sm text-muted-foreground">{p.runStatus === "PAID" && p.paidAt ? `Paid on ${formatDate(p.paidAt)}` : p.released ? "Approved, payment pending" : "Draft, not yet approved"}</p>
        </header>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-b py-5 text-sm sm:grid-cols-4">
          {[["Employee", p.employee.name], ["Employee ID", p.employee.code], ["Job title", p.employee.jobTitle], ["Department", p.employee.department ?? "—"], ["Location", p.employee.location], ["Joined", formatDate(p.employee.joiningDate)], ["Days paid", `${p.payableDays} of ${p.calendarDays}`], ["Unpaid days", String(p.lopDays)]].map(([label, value]) => (
            <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-0.5">{value}</dd></div>
          ))}
        </dl>
        <div className="grid grid-cols-1 gap-8 py-5 sm:grid-cols-2">
          <Lines title="Earnings" lines={p.earnings} total={p.gross} totalLabel="Gross pay" />
          <Lines title="Deductions" lines={p.deductions} total={p.totalDeductions} totalLabel="Total deductions" />
        </div>
        <div className="flex items-baseline justify-between gap-4 rounded-xl bg-muted/60 px-5 py-4 print:border print:bg-white">
          <p className="text-sm font-semibold">Take-home pay</p>
          <p className="text-2xl font-semibold tracking-tight tabular-nums">{moneyExact(p.net)}</p>
        </div>
        {p.employer.length ? (
          <p className="mt-4 text-xs text-muted-foreground">
            Paid by your employer on top of this, not part of take-home pay: {p.employer.map((l) => `${l.label.replace(" (employer)", "")} ${moneyExact(l.amount)}`).join(" · ")}.
          </p>
        ) : null}
        {p.tax ? <TaxWorkingView tax={p.tax} thisMonth={p.deductions.find((l) => l.code === "TDS")?.amount ?? 0} /> : null}
        <p className="mt-4 text-xs text-muted-foreground">{ESTIMATE_NOTE} This is a system-generated payslip.</p>
      </article>
    </>
  );
}
