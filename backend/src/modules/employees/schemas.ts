import { z } from 'zod';

const optionalId = z
  .string()
  .trim()
  .nullish()
  .transform((v) => v || null);

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date.')
  .transform((v) => new Date(`${v}T00:00:00Z`))
  .refine((d) => !Number.isNaN(d.getTime()), 'Enter a valid date.');

export const employeeInput = z.object({
  /** Generated when left blank. */
  employeeCode: z.string().trim().max(20).optional(),
  fullName: z.string().trim().min(2, 'Enter the full name.').max(120),
  email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address.')),
  personalEmail: z.union([z.literal(''), z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address.'))]).nullish().transform((v) => v || null),
  jobTitle: z.string().trim().min(2, 'Enter a job title.').max(120),
  departmentId: z.string().min(1, 'Choose a department.'),
  roleId: optionalId,
  managerId: optionalId,
  employmentType: z.enum(['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN']),
  location: z.string().trim().min(2, 'Enter a location.').max(80),
  workMode: z.enum(['ONSITE', 'HYBRID', 'REMOTE']),
  joiningDate: dateOnly,
  status: z.enum(['PRE_JOINING', 'ACTIVE', 'ON_NOTICE', 'DEPARTED']),
  skills: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
});
export type EmployeeInput = z.infer<typeof employeeInput>;

export const SORT_FIELDS = ['fullName', 'joiningDate', 'department', 'status', 'employeeCode'] as const;

export const listQuery = z.object({
  q: z.string().trim().max(80).optional(),
  departmentId: z.string().optional(),
  status: z.enum(['PRE_JOINING', 'ACTIVE', 'ON_NOTICE', 'DEPARTED']).optional(),
  location: z.string().trim().max(80).optional(),
  sort: z.enum(SORT_FIELDS).default('fullName'),
  order: z.enum(['asc', 'desc']).default('asc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(12),
});
export type ListQuery = z.infer<typeof listQuery>;
