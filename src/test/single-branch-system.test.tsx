import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  BRANCH_PERMISSIONS,
  canAccessBranch,
  canViewAllBranches,
  filterRowsByBranchScope,
  isBranchRestrictedUser,
} from '@/barada/permissions';
import {
  computeBranchComparisonMetrics,
  filterDoctorsByBranch,
  filterServicesByBranch,
  getAccessibleBranches,
  isDoctorAssignedToBranch,
  matchesBranchFilter,
  resolveInitialBranchSelection,
} from '@/barada/branchService';
import { LocationsSettingsPanel } from '@/barada/LocationsSettingsPanel';
import { StaffManagement } from '@/barada/StaffManagement';
import type { ClinicLocation } from '@/barada/clinicLocations';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const mainLocation: ClinicLocation = {
  id: 'loc-main-1',
  name: 'مركز برادة للعيون - المقر الرئيسي',
  branchCode: 'MAIN',
  isMain: true,
  displayOrder: 1,
  governorate: 'الأقصر',
  city: 'الأقصر',
  address: 'شارع التلفزيون - الأقصر',
  phone: '01000000000',
  whatsappNumber: '01000000000',
  email: '',
  mapLocationUrl: '',
  branchSettings: {},
  isActive: true,
  weeklySchedule: {
    '0': { enabled: true, shifts: [{ start: '10:00', end: '18:00' }] },
    '1': { enabled: true, shifts: [{ start: '10:00', end: '18:00' }] },
    '2': { enabled: true, shifts: [{ start: '10:00', end: '18:00' }] },
    '3': { enabled: true, shifts: [{ start: '10:00', end: '18:00' }] },
    '4': { enabled: true, shifts: [{ start: '10:00', end: '18:00' }] },
    '5': { enabled: false, shifts: [] },
    '6': { enabled: true, shifts: [{ start: '10:00', end: '18:00' }] },
  },
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const legacyExtraLocation: ClinicLocation = {
  ...mainLocation,
  id: 'loc-extra-2',
  name: 'فرع قديم إضافي',
  branchCode: 'BR-2',
  isMain: false,
  displayOrder: 2,
};

describe('Single-Branch Clinic Architecture', () => {
  it('removes multi-branch permissions and disables per-branch staff restrictions', () => {
    const staffUser = {
      role: 'staff' as const,
      permissions: ['bookings', 'patients'],
    };

    expect(BRANCH_PERMISSIONS).toEqual([]);
    expect(isBranchRestrictedUser(staffUser)).toBe(false);
    expect(canViewAllBranches(staffUser)).toBe(true);
    expect(canAccessBranch(staffUser, 'loc-main-1')).toBe(true);
    expect(canAccessBranch(staffUser, 'loc-extra-2')).toBe(true);

    const rows = [
      { id: '1', branch_id: 'loc-main-1' },
      { id: '2', branch_id: 'loc-extra-2' },
    ];
    expect(filterRowsByBranchScope(rows, staffUser, (r) => r.branch_id)).toHaveLength(2);
  });

  it('unifies branchService helpers to single-branch mode without filtering doctors or services', () => {
    const user = { role: 'staff' as const, permissions: ['bookings'] };
    const branches = getAccessibleBranches([legacyExtraLocation, mainLocation], user);
    expect(branches).toHaveLength(1);
    expect(branches[0].id).toBe(mainLocation.id);

    expect(resolveInitialBranchSelection([mainLocation, legacyExtraLocation], user)).toBe('all');
    expect(matchesBranchFilter('loc-extra-2', 'loc-main-1')).toBe(true);
    expect(isDoctorAssignedToBranch('doc-1', 'loc-main-1', [])).toEqual({
      assigned: true,
      active: true,
      enforced: false,
    });

    const doctors = [
      { id: 'd1', name: 'د. أحمد' },
      { id: 'd2', name: 'د. محمود' },
    ];
    expect(filterDoctorsByBranch(doctors, 'loc-main-1', [])).toHaveLength(2);

    const services = [
      { id: 's1', name: 'كشف' },
      { id: 's2', name: 'فحص قاع عين' },
    ];
    expect(filterServicesByBranch(services, 'loc-main-1', [])).toHaveLength(2);
    expect(
      computeBranchComparisonMetrics({
        branches: [mainLocation, legacyExtraLocation],
        bookings: [],
        operations: [],
      }),
    ).toEqual([]);
  });

  it('renders LocationsSettingsPanel listing configured workplaces without multi-branch assign/delete/disable controls', () => {
    render(
      <LocationsSettingsPanel
        locations={[mainLocation, legacyExtraLocation]}
        currentUser={{ role: 'admin', permissions: [] }}
        actor={{ name: 'مدير النظام' }}
        inputClass="input"
        cardClass="card"
        onLocationsChanged={async () => {}}
      />,
    );

    expect(screen.getByText('مركز برادة للعيون - المقر الرئيسي')).toBeTruthy();
    expect(screen.getByText('فرع قديم إضافي')).toBeTruthy();
    expect(screen.queryByText(/إضافة فرع/i)).toBeNull();
    expect(screen.queryByText(/حذف الفرع/i)).toBeNull();
    expect(screen.queryByText(/تعطيل الفرع/i)).toBeNull();
    expect(screen.queryByText(/تعيين الأطباء/i)).toBeNull();
  });

  it('renders StaffManagement without multi-branch permission group or branch scope selectors', () => {
    render(
      <StaffManagement
        inputClass="input"
        cardClass="card"
        currentUserId="admin-uuid"
      />,
    );

    expect(screen.queryByText(/إدارة الفروع المتعددة/)).toBeNull();
    expect(screen.queryByText(/نطاق الفروع/)).toBeNull();
    expect(screen.queryByText(/توزيع الموظفين على فروع/)).toBeNull();
  });

  it('removes BranchSwitcherBar and DoctorBranchAssignmentsEditor files and has no references in app code', () => {
    expect(fs.existsSync(path.resolve('src/barada/BranchSwitcherBar.tsx'))).toBe(false);
    expect(fs.existsSync(path.resolve('src/barada/DoctorBranchAssignmentsEditor.tsx'))).toBe(false);

    const indexSrc = fs.readFileSync(path.resolve('src/barada/index.tsx'), 'utf8');
    expect(indexSrc).not.toContain('BranchSwitcherBar');
    expect(indexSrc).not.toContain('DoctorBranchAssignmentsEditor');
    expect(indexSrc).not.toContain('الفرع (لأرقام الهواتف والواتساب والعناوين) *');
    expect(indexSrc).not.toContain('الفرع (لروابط التواصل والموقع) *');
  });

  it('defines a safe, non-destructive migration 0056 that preserves clinic_locations and drops branch isolation policies', () => {
    const sqlPath = path.resolve('drizzle/migrations/0056_convert_to_single_branch_system.sql');
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sql).not.toMatch(/\bTRUNCATE\b/i);
    expect(sql).toMatch(/clinic_locations/i);
    expect(sql).toMatch(/Branch isolation scope/i);
    expect(sql).toMatch(/trg_validate_booking_doctor_branch/i);
    expect(sql).toMatch(/branch_scope\s*=\s*'all'/i);
  });
});
