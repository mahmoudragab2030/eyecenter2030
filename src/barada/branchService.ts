// Single-branch compatibility layer built on the single clinic_locations record.
// Multi-branch assignments, filters, scope restrictions, and cross-branch comparisons
// have been removed so the entire system operates as one unified clinic.
import {
  generateSlotsForShifts,
  getLocationShiftsForDate,
  isLocationOpenOnDate,
  type ClinicLocation,
  type LocationShift,
  type WeeklySchedule,
} from './clinicLocations';
import { upcomingDates } from './dateUtils';
import type { StaffActor } from './patientsService';
import type { PermissionUser } from './permissions';

export type BranchFilterValue = 'all' | string;

export interface StaffBranchAssignment {
  id: string;
  userId: string;
  branchId: string;
  isPrimary: boolean;
  isBranchManager: boolean;
  createdAt?: string;
}

export interface DoctorBranchAssignment {
  id: string;
  doctorId: string;
  branchId: string;
  isPrimary: boolean;
  isActive: boolean;
  customFee?: number | null;
  availableDates?: string[] | null;
  weeklySchedule?: WeeklySchedule | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface DoctorBranchAssignmentDraft {
  branchId: string;
  isPrimary?: boolean;
  isActive: boolean;
  customFee?: number | null;
  availableDates?: string[] | null;
  weeklySchedule?: WeeklySchedule | null;
}

export interface ServiceBranchAssignment {
  id: string;
  serviceId: string;
  branchId: string;
  isAvailable: boolean;
  customPrice?: number | null;
  createdAt?: string;
}

export interface BranchAssignmentsBundle {
  staffAssignments: StaffBranchAssignment[];
  doctorAssignments: DoctorBranchAssignment[];
  serviceAssignments: ServiceBranchAssignment[];
}

export interface BranchComparisonRow {
  branchId: string;
  branchName: string;
  branchCode?: string;
  isMain: boolean;
  isActive: boolean;
  totalBookings: number;
  confirmedBookings: number;
  cancelledBookings: number;
  uniquePatients: number;
  totalOperations: number;
  revenue: number;
  expenses: number;
  netProfit: number;
  employeesCount: number;
  doctorsCount: number;
  avgRating: number | null;
}

/** Extracts branch_id or location_id from either DB rows or mapped frontend objects. */
export function recordBranchIdOf(row: unknown): string | null {
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  const val = r.branch_id ?? r.branchId ?? r.location_id ?? r.locationId;
  return typeof val === 'string' && val.trim() ? val.trim() : null;
}

/** Always returns the single active main clinic location (if configured). */
export function resolveMainBranch(branches: ClinicLocation[]): ClinicLocation | null {
  if (!branches || branches.length === 0) return null;
  return (
    branches.find((b) => b.isMain) ||
    branches.find((b) => b.isActive) ||
    branches[0] ||
    null
  );
}

/** Single-branch mode: returns at most the single main clinic location. */
export function getAccessibleBranches(
  branches: ClinicLocation[],
  _user?: PermissionUser,
): ClinicLocation[] {
  const main = resolveMainBranch(branches);
  return main ? [main] : [];
}

/** Single-branch mode: always returns 'all' (unified clinic). */
export function resolveInitialBranchSelection(
  _branches: ClinicLocation[],
  _user?: PermissionUser,
): BranchFilterValue {
  return 'all';
}

/** Single-branch mode: every clinic record belongs to the unified clinic. */
export function matchesBranchFilter(
  _recordBranchId: string | null | undefined,
  _selectedBranchId: BranchFilterValue | null | undefined,
  _user?: PermissionUser,
): boolean {
  return true;
}

/** Multi-branch assignments removed: returns empty assignment sets without querying DB. */
export async function loadBranchAssignments(): Promise<BranchAssignmentsBundle> {
  return {
    staffAssignments: [],
    doctorAssignments: [],
    serviceAssignments: [],
  };
}

/** Single-branch mode: every active staff account has unified clinic scope. */
export async function loadUserBranchScope(_userId: string): Promise<{
  branchScope: 'all' | 'assigned';
  defaultBranchId: string | null;
  assignedBranchIds: string[];
}> {
  return { branchScope: 'all', defaultBranchId: null, assignedBranchIds: [] };
}

export async function setStaffBranchAssignments(_params: {
  userId: string;
  branchScope: 'all' | 'assigned';
  branchIds: string[];
  primaryBranchId?: string | null;
  managerBranchIds?: string[];
  actor?: StaffActor;
}): Promise<void> {
  // Multi-branch staff assignments disabled in single-branch mode
}

export function dispatchDoctorBranchesChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('barada-doctors-changed'));
  }
}

export function canManageBranchDoctors(
  user: PermissionUser,
  _branchId: string | null | undefined,
  _staffAssignments: StaffBranchAssignment[] = [],
  _userId?: string | null,
): boolean {
  if (!user) return false;
  return user.role === 'admin' || (user.permissions || []).includes('manage_settings');
}

export async function setBranchDoctors(_params: {
  branchId: string;
  doctorIds: string[];
  actor?: StaffActor;
}): Promise<void> {
  // Multi-branch doctor assignments disabled in single-branch mode
}

export async function setDoctorBranchAssignments(_params: {
  doctorId: string;
  assignments: DoctorBranchAssignmentDraft[];
  allowedBranchIds?: string[] | null;
  actor?: StaffActor;
}): Promise<DoctorBranchAssignment[]> {
  return [];
}

export async function removeDoctorBranchAssignment(_params: {
  doctorId: string;
  branchId: string;
  actor?: StaffActor;
}): Promise<void> {
  // Multi-branch doctor assignments disabled in single-branch mode
}

export async function setBranchServices(_params: {
  branchId: string;
  serviceIds: string[];
  actor?: StaffActor;
}): Promise<void> {
  // Multi-branch service assignments disabled in single-branch mode
}

export async function assignServiceToBranch(_params: {
  serviceId: string;
  branchId: string;
  actor?: StaffActor;
}): Promise<void> {
  // Multi-branch service assignments disabled in single-branch mode
}

export function mapDoctorBranchAssignmentRows(
  _rows: unknown[] | null | undefined,
): DoctorBranchAssignment[] {
  return [];
}

export function getDoctorAssignedBranches(
  _doctorUuid: string | null | undefined,
  branches: ClinicLocation[],
  _assignments: DoctorBranchAssignment[],
  _options?: { activeOnly?: boolean },
): ClinicLocation[] {
  const main = resolveMainBranch(branches);
  return main ? [main] : [];
}

/** Single-branch mode: all doctors work at the unified clinic. */
export function isDoctorAssignedToBranch(
  _doctorUuid: string | null | undefined,
  _branchId: string | null | undefined,
  _assignments: DoctorBranchAssignment[],
): { assigned: boolean; active: boolean; enforced: boolean; assignment?: DoctorBranchAssignment } {
  return { assigned: true, active: true, enforced: false };
}

/** Single-branch mode: all doctors are always returned. */
export function filterDoctorsByBranch<T extends { id?: string | number }>(
  doctors: T[],
  _branchId: BranchFilterValue | null | undefined,
  _assignments: DoctorBranchAssignment[],
  _doctorUuidById?: (doc: T) => string | undefined,
): T[] {
  return doctors;
}

/** Single-branch mode: uses the unified clinic's operating schedule. */
export function resolveDoctorBranchShiftsForDate(
  branch: ClinicLocation | null | undefined,
  _assignment: DoctorBranchAssignment | null | undefined,
  dateStr: string,
): LocationShift[] {
  if (!branch || !dateStr) return [];
  return getLocationShiftsForDate(branch, dateStr);
}

/** Returns bookable time slots for the unified clinic on a given date. */
export function getDoctorBranchSlotsForDate(
  branch: ClinicLocation | null | undefined,
  _assignment: DoctorBranchAssignment | null | undefined,
  dateStr: string,
  stepMinutes = 15,
): string[] {
  const shifts = resolveDoctorBranchShiftsForDate(branch, null, dateStr);
  if (shifts.length === 0) return [];
  return generateSlotsForShifts(shifts, stepMinutes);
}

/** Resolves upcoming available dates using the doctor's schedule and single clinic working days. */
export function resolveDoctorDatesForBranch(params: {
  doctorAvailableDates: string[];
  branch: ClinicLocation | null | undefined;
  assignment?: DoctorBranchAssignment | null;
  todayStr: string;
  allowSameDay?: boolean;
  preserveDate?: string;
}): string[] {
  const { doctorAvailableDates, branch, todayStr, allowSameDay = false, preserveDate } = params;
  const upcoming = upcomingDates(doctorAvailableDates || [], todayStr, allowSameDay);
  const withPreserve =
    allowSameDay && preserveDate && preserveDate === todayStr && !upcoming.includes(todayStr)
      ? [todayStr, ...upcoming]
      : upcoming;

  return withPreserve.filter((d) => {
    if (preserveDate && d === preserveDate) return true;
    if (branch && branch.isActive && !isLocationOpenOnDate(branch, d)) return false;
    return true;
  });
}

/** Single-branch mode: all services are available at the unified clinic. */
export function filterServicesByBranch<T extends { id?: string | number }>(
  services: T[],
  _branchId: BranchFilterValue | null | undefined,
  _assignments: ServiceBranchAssignment[],
  _serviceUuidById?: (srv: T) => string | undefined,
): T[] {
  return services;
}

/** Cross-branch comparison removed in single-branch mode. */
export function computeBranchComparisonMetrics(_params: {
  branches: ClinicLocation[];
  bookings: any[];
  operations: any[];
  revenues?: any[];
  expenses?: any[];
  employees?: any[];
  doctorAssignments?: DoctorBranchAssignment[];
  evaluations?: any[];
}): BranchComparisonRow[] {
  return [];
}
