"use client";

import { useQuery } from "@tanstack/react-query";
import { Banknote, CreditCard, Fingerprint, MapPin, Phone, type LucideIcon } from "lucide-react";
import { api } from "./api";
import type { DocumentRef } from "./transitions";

export type DetailKind = "AADHAAR" | "PAN" | "BANK_ACCOUNT" | "ADDRESS" | "PHONE";
export type DetailStatus = "NOT_SUBMITTED" | "SUBMITTED" | "VERIFIED" | "REJECTED";

export interface DetailItem {
  id: string | null;
  kind: DetailKind;
  label: string;
  required: boolean;
  needsDocument: boolean;
  status: DetailStatus;
  awaitingDocument: boolean;
  masked: Record<string, string> | null;
  rejectionReason: string | null;
  submittedAt: string | null;
  verifiedAt: string | null;
  verifiedBy: string | null;
  documents: DocumentRef[];
}

export interface DetailsData {
  employee: { id: string; fullName: string };
  items: DetailItem[];
  summary: { required: number; submitted: number; verified: number; sentBack: number };
  can: { see: boolean; edit: boolean; verify: boolean; reveal: boolean };
}

interface FieldDef {
  name: string;
  label: string;
  placeholder?: string;
  hint?: string;
  inputMode?: "numeric" | "tel" | "text";
  multiline?: boolean;
  optional?: boolean;
  wide?: boolean;
  /** Mirrors the server rule, so mistakes are caught while typing. The server checks again. */
  check?: (value: string) => string | undefined;
}

const digits = (v: string) => v.replace(/[\s-]/g, "");
const mobile = (v: string) => (/^(\+91)?[6-9]\d{9}$/.test(digits(v)) ? undefined : "Enter a 10-digit mobile number.");

export const DETAIL: Record<DetailKind, { icon: LucideIcon; intro: string; proof?: string; fields: FieldDef[]; maskedLabels: Record<string, string> }> = {
  AADHAAR: {
    icon: Fingerprint,
    intro: "We check the number, then keep only its last four digits.",
    proof: "Upload a masked Aadhaar (first eight digits hidden), as a photo or PDF.",
    fields: [{ name: "number", label: "Aadhaar number", placeholder: "1234 5678 9012", inputMode: "numeric", wide: true, check: (v) => (/^[2-9]\d{11}$/.test(digits(v)) ? undefined : "Enter the 12-digit Aadhaar number.") }],
    maskedLabels: { number: "Number" },
  },
  PAN: {
    icon: CreditCard,
    intro: "Needed for tax deduction on your salary.",
    proof: "Upload a photo or PDF of your PAN card.",
    fields: [{ name: "number", label: "PAN", placeholder: "ABCDE1234F", wide: true, check: (v) => (/^[A-Za-z]{5}\d{4}[A-Za-z]$/.test(v.trim()) ? undefined : "Enter the PAN as on the card, e.g. ABCDE1234F.") }],
    maskedLabels: { number: "Number" },
  },
  BANK_ACCOUNT: {
    icon: Banknote,
    intro: "The account your salary is paid into. It must be in your own name.",
    proof: "Upload a cancelled cheque or the first page of your passbook.",
    fields: [
      { name: "holderName", label: "Account holder name", hint: "Exactly as the bank has it.", check: (v) => (v.trim().length >= 2 ? undefined : "Enter the account holder name.") },
      { name: "bankName", label: "Bank", check: (v) => (v.trim().length >= 2 ? undefined : "Enter the bank name.") },
      { name: "accountNumber", label: "Account number", inputMode: "numeric", check: (v) => (/^\d{9,18}$/.test(digits(v)) ? undefined : "Enter the account number (9 to 18 digits).") },
      { name: "ifsc", label: "IFSC", placeholder: "HDFC0001234", check: (v) => (/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(v.trim()) ? undefined : "Enter the 11-character IFSC.") },
    ],
    maskedLabels: { holderName: "Holder", bankName: "Bank", accountNumber: "Account", ifsc: "IFSC" },
  },
  ADDRESS: {
    icon: MapPin,
    intro: "Where you live now, and your permanent address if it is different.",
    proof: "Upload any address proof: utility bill, rental agreement, passport or similar.",
    fields: [
      { name: "current", label: "Current address", multiline: true, wide: true, check: (v) => (v.trim().length >= 10 ? undefined : "Enter the full current address.") },
      { name: "city", label: "City", check: (v) => (v.trim().length >= 2 ? undefined : "Enter the city.") },
      { name: "state", label: "State", check: (v) => (v.trim().length >= 2 ? undefined : "Enter the state.") },
      { name: "pincode", label: "PIN code", inputMode: "numeric", check: (v) => (/^[1-9]\d{5}$/.test(digits(v)) ? undefined : "Enter the 6-digit PIN code.") },
      { name: "permanent", label: "Permanent address", multiline: true, wide: true, optional: true, hint: "Leave blank if it is the same." },
    ],
    maskedLabels: { city: "City", state: "State", pincode: "PIN" },
  },
  PHONE: {
    icon: Phone,
    intro: "Your personal mobile, and someone we can call in an emergency.",
    fields: [
      { name: "mobile", label: "Your mobile number", inputMode: "tel", placeholder: "98450 12345", wide: true, check: mobile },
      { name: "emergencyName", label: "Emergency contact name", check: (v) => (v.trim().length >= 2 ? undefined : "Enter a name.") },
      { name: "emergencyRelation", label: "Relationship", optional: true, placeholder: "e.g. Parent, Spouse" },
      { name: "emergencyPhone", label: "Emergency contact number", inputMode: "tel", wide: true, check: mobile },
    ],
    maskedLabels: { mobile: "Mobile", emergencyName: "Emergency contact", emergencyPhone: "Their number" },
  },
};

export const DETAIL_STATUS: Record<DetailStatus, { label: string; className: string }> = {
  NOT_SUBMITTED: { label: "To do", className: "bg-muted text-muted-foreground" },
  SUBMITTED: { label: "Awaiting verification", className: "bg-status-progress/12 text-status-progress" },
  VERIFIED: { label: "Verified", className: "bg-status-ready/12 text-status-ready" },
  REJECTED: { label: "Needs correcting", className: "bg-status-blocked/12 text-status-blocked" },
};

// Keyed under "employees" so every employee-related mutation refreshes it.
export const useDetails = (employeeId: string | null | undefined) =>
  useQuery({ queryKey: ["employees", "details", employeeId], queryFn: () => api<DetailsData>(`/employees/${employeeId}/details`), enabled: !!employeeId });
