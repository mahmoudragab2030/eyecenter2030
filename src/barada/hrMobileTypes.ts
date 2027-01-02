// Types and Arabic labels for Mobile Biometric Attendance & Employee Self-Service Portal.

export type HrDeviceStatus = 'pending' | 'approved' | 'revoked';

export const HR_DEVICE_STATUS_LABELS: Record<HrDeviceStatus, string> = {
  pending: 'بانتظار اعتماد الموارد البشرية',
  approved: 'معتمد',
  revoked: 'ملغى / موقوف',
};

export type HrMobileEventType = 'check_in' | 'check_out';
export type HrMobileEventStatus = 'accepted' | 'rejected';

export const HR_MOBILE_EVENT_TYPE_LABELS: Record<HrMobileEventType, string> = {
  check_in: 'تسجيل حضور',
  check_out: 'تسجيل انصراف',
};

export const HR_MOBILE_EVENT_STATUS_LABELS: Record<HrMobileEventStatus, string> = {
  accepted: 'مقبول',
  rejected: 'مرفوض',
};

export type HrAttendanceRequestType = 'leave' | 'advance' | 'correction';
export type HrAttendanceRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export const HR_ATTENDANCE_REQUEST_TYPE_LABELS: Record<HrAttendanceRequestType, string> = {
  leave: 'طلب إجازة',
  advance: 'طلب سلفة',
  correction: 'طلب تصحيح حضور',
};

export const HR_ATTENDANCE_REQUEST_STATUS_LABELS: Record<HrAttendanceRequestStatus, string> = {
  pending: 'بانتظار المراجعة',
  approved: 'معتمد',
  rejected: 'مرفوض',
  cancelled: 'ملغى',
};

export interface HrMobileAttendanceSettingsRecord {
  id: number;
  enabled: boolean;
  requireWebauthn: boolean;
  requireGps: boolean;
  enforceSingleDevice: boolean;
  workplaceName: string;
  workplaceMapsUrl?: string | null;
  workplaceLatitude: number | null;
  workplaceLongitude: number | null;
  allowedRadiusMeters: number;
  maxGpsAccuracyMeters: number;
  locationRetentionDays: number;
  duplicateWindowSeconds: number;
  allowLeaveRequests: boolean;
  allowAdvanceRequests: boolean;
  allowCorrectionRequests: boolean;
  updatedByName?: string;
  updatedAt: string;
}

export interface HrEmployeeDeviceRecord {
  id: string;
  employeeId: string;
  userId: string;
  deviceKey: string;
  deviceName: string;
  devicePlatform?: string;
  userAgent?: string;
  status: HrDeviceStatus;
  isPrimary: boolean;
  approvedByName?: string;
  approvedAt?: string;
  revokedByName?: string;
  revokedAt?: string;
  revocationReason?: string;
  lastSeenAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** Public key metadata ONLY — never stores fingerprint or face biometric templates. */
export interface HrEmployeeAuthenticatorRecord {
  id: string;
  employeeId: string;
  deviceId?: string;
  userId: string;
  credentialId: string;
  publicKeySpki: string;
  algorithm: string;
  signCount: number;
  transports: string[];
  aaguid?: string;
  label?: string;
  isActive: boolean;
  lastUsedAt?: string;
  revokedByName?: string;
  revokedAt?: string;
  createdAt: string;
}

export interface HrMobileAttendanceEventRecord {
  id: string;
  employeeId: string;
  userId?: string;
  deviceId?: string;
  authenticatorId?: string;
  attendanceRecordId?: string;
  eventType: HrMobileEventType;
  eventStatus: HrMobileEventStatus;
  rejectionCode?: string;
  rejectionReason?: string;
  attendanceDate?: string;
  serverHhmm?: string;
  serverTimestamp: string;
  latitude?: number | null;
  longitude?: number | null;
  accuracyMeters?: number | null;
  distanceMeters?: number | null;
  allowedRadiusMeters?: number | null;
  webauthnVerified: boolean;
  deviceInfo: Record<string, unknown>;
  createdAt: string;
}

export interface HrAttendanceLocationLogRecord {
  id: string;
  mobileEventId?: string;
  employeeId: string;
  eventType: HrMobileEventType;
  eventStatus: HrMobileEventStatus;
  latitude?: number | null;
  longitude?: number | null;
  accuracyMeters?: number | null;
  distanceMeters?: number | null;
  isWithinRadius: boolean;
  retentionExpiresAt?: string;
  recordedAt: string;
}

export interface HrAttendanceRequestRecord {
  id: string;
  employeeId: string;
  userId: string;
  requestType: HrAttendanceRequestType;
  status: HrAttendanceRequestStatus;
  leaveType?: string;
  startDate?: string;
  endDate?: string;
  requestedAmount?: number | null;
  repaymentMethod?: string;
  attendanceDate?: string;
  requestedArrivalTime?: string;
  requestedDepartureTime?: string;
  reason: string;
  linkedAdvanceId?: string;
  linkedAttendanceId?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  decisionNote?: string;
  createdAt: string;
  updatedAt: string;
}

export interface HrGpsValidationResult {
  valid: boolean;
  distanceMeters: number | null;
  code?: string;
  reason?: string;
}

export interface HrMobilePunchPayload {
  eventType: HrMobileEventType;
  deviceKey: string;
  deviceName?: string;
  devicePlatform?: string;
  userAgent?: string;
  latitude?: number | null;
  longitude?: number | null;
  accuracyMeters?: number | null;
  webauthnAssertion?: {
    credentialId: string;
    challenge: string;
    authenticatorData?: string;
    signature?: string;
    verified?: boolean;
  } | null;
}

export interface HrMobileAdminBundle {
  settings: HrMobileAttendanceSettingsRecord;
  devices: HrEmployeeDeviceRecord[];
  authenticators: HrEmployeeAuthenticatorRecord[];
  events: HrMobileAttendanceEventRecord[];
  locationLogs: HrAttendanceLocationLogRecord[];
  requests: HrAttendanceRequestRecord[];
}
