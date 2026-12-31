export const PRIMARY_VISIT_STATUSES = [
  'وصل المريض',
  'تم إنهاء الزيارة',
  'لم يحضر',
  'تم إلغاء الزيارة',
] as const;

export type QueuePrimaryStatus =
  | 'تم الحجز'
  | 'وصل المريض'
  | 'تم إنهاء الزيارة'
  | 'لم يحضر'
  | 'تم إلغاء الزيارة';

export const QUEUE_JOURNEY_STAGES = [
  'تم الحجز',
  'وصل المريض',
  'تم التسجيل والاستقبال',
  'في انتظار الطبيب',
  'داخل الكشف',
  'في انتظار الفحوصات',
  'داخل الفحوصات',
  'العودة للطبيب',
  'تم إنهاء الزيارة',
  'لم يحضر',
  'تم إلغاء الزيارة',
] as const;

export type QueueJourneyStage = (typeof QUEUE_JOURNEY_STAGES)[number];

/** Operational sub-stages available while the patient is present in clinic ('وصل المريض') */
export const ACTIVE_CLINIC_STAGES: QueueJourneyStage[] = [
  'وصل المريض',
  'تم التسجيل والاستقبال',
  'في انتظار الطبيب',
  'داخل الكشف',
  'في انتظار الفحوصات',
  'داخل الفحوصات',
  'العودة للطبيب',
];

export const WAITING_QUEUE_STAGES: ReadonlySet<QueueJourneyStage> = new Set([
  'وصل المريض',
  'تم التسجيل والاستقبال',
  'في انتظار الطبيب',
  'في انتظار الفحوصات',
  'العودة للطبيب',
]);

export const IN_EXAM_STAGES: ReadonlySet<QueueJourneyStage> = new Set([
  'داخل الكشف',
  'داخل الفحوصات',
]);

export const TERMINAL_PRIMARY_STATUSES: ReadonlySet<QueuePrimaryStatus> = new Set([
  'تم إنهاء الزيارة',
  'لم يحضر',
  'تم إلغاء الزيارة',
]);

export type QueueEventType =
  | 'status_change'
  | 'stage_change'
  | 'called_next'
  | 'recalled'
  | 'skipped'
  | 'priority_change'
  | 'stage_status_change'
  | 'correction'
  | 'note';

export const QUEUE_STAGE_STATUSES = [
  'pending',
  'in_progress',
  'completed',
  'skipped',
  'paused',
] as const;

export type QueueStageStatus = (typeof QUEUE_STAGE_STATUSES)[number];

export const QUEUE_STAGE_STATUS_LABELS: Record<QueueStageStatus, string> = {
  pending: 'منتظرة',
  in_progress: 'جارية',
  completed: 'مكتملة',
  skipped: 'متخطاة',
  paused: 'متوقفة',
};

export const QUEUE_STAGE_STATUS_BADGES: Record<QueueStageStatus, string> = {
  pending: 'bg-slate-50 text-slate-600 border-slate-200',
  in_progress: 'bg-sky-50 text-sky-800 border-sky-200',
  completed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  skipped: 'bg-amber-50 text-amber-800 border-amber-200',
  paused: 'bg-rose-50 text-rose-700 border-rose-200',
};

export const QUEUE_PRIORITY_LEVELS = [
  'normal',
  'priority',
  'urgent',
  'emergency',
] as const;

export type QueuePriorityLevel = (typeof QUEUE_PRIORITY_LEVELS)[number];

export const QUEUE_PRIORITY_LABELS: Record<QueuePriorityLevel, string> = {
  normal: 'عادي',
  priority: 'أولوية (كبار سن / احتياج)',
  urgent: 'مستعجل',
  emergency: 'طارئ',
};

export const QUEUE_PRIORITY_BADGES: Record<QueuePriorityLevel, string> = {
  normal: 'bg-slate-50 text-slate-600 border-slate-200',
  priority: 'bg-amber-50 text-amber-800 border-amber-200',
  urgent: 'bg-orange-50 text-orange-800 border-orange-300',
  emergency: 'bg-rose-100 text-rose-800 border-rose-300',
};

export const QUEUE_PRIORITY_WEIGHT: Record<QueuePriorityLevel, number> = {
  emergency: 0,
  urgent: 1,
  priority: 2,
  normal: 3,
};

export type QueueSortMode =
  | 'priority_then_arrival'
  | 'arrival_then_appointment'
  | 'appointment_time'
  | 'queue_number'
  | 'longest_wait';

export const QUEUE_SORT_LABELS: Record<QueueSortMode, string> = {
  priority_then_arrival: 'الأولوية الطبية ثم ترتيب الوصول',
  arrival_then_appointment: 'الحاضرون أولاً ثم ترتيب المواعيد',
  longest_wait: 'الأطول انتظاراً ثم الأولوية',
  appointment_time: 'حسب وقت الموعد',
  queue_number: 'حسب رقم الدور',
};

export interface QueueSettingsRecord {
  id: number;
  autoSyncTodayBookings: boolean;
  delayThresholdMinutes: number;
  delayWarningMinutes?: number;
  enableOperationalStages: boolean;
  defaultQueueSort: QueueSortMode;
  requireCancelReason: boolean;
  priorityOrderEnabled?: boolean;
  displayEnabled?: boolean;
  displayWelcomeMessage?: string;
  displayRefreshSeconds?: number;
  displayPageSize?: number;
  displayPageIntervalSeconds?: number;
  displayShowDoctor?: boolean;
  displayShowRoom?: boolean;
  displayShowStage?: boolean;
  displayAudioEnabled?: boolean;
  displayVoiceAnnouncement?: boolean;
  displayFullscreenHint?: boolean;
  doctorRooms?: Record<string, string>;
  updatedByStaffId?: string;
  updatedByStaffName?: string;
  updatedAt?: string;
}

export interface QueueEntryRecord {
  id: string;
  queueDate: string;
  queueNumber: number;
  callOrder: number;
  bookingId?: string;
  branchId?: string;
  bookingRef?: string;
  patientId?: string;
  patientCode?: string;
  patientName: string;
  patientPhone: string;
  patientAddress?: string;
  patientAge?: number;
  doctorId?: string;
  doctorName: string;
  roomLabel?: string;
  serviceName?: string;
  appointmentDate: string;
  appointmentTime?: string;
  bookingStatusSnapshot: string;
  primaryStatus: QueuePrimaryStatus;
  currentStage: QueueJourneyStage;
  stageStatus?: QueueStageStatus;
  stageStatusReason?: string;
  stageStartedAt?: string;
  priorityLevel?: QueuePriorityLevel;
  priorityReason?: string;
  isCalled: boolean;
  calledAt?: string;
  calledByStaffId?: string;
  calledByName?: string;
  callCount?: number;
  lastRecalledAt?: string;
  skippedAt?: string;
  skippedByStaffId?: string;
  skippedByName?: string;
  skipReason?: string;
  skipCount?: number;
  examStartedAt?: string;
  /** Staff-only internal clinical preparation timer metadata. NEVER exposed to /queue-display. */
  dilationStartedAt?: string;
  dilationDurationMinutes?: number;
  clinicalPrepNote?: string;
  arrivedAt?: string;
  arrivedByStaffId?: string;
  arrivedByName?: string;
  completedAt?: string;
  completedByStaffId?: string;
  completedByName?: string;
  noShowAt?: string;
  noShowByStaffId?: string;
  noShowByName?: string;
  cancelledAt?: string;
  cancelledByStaffId?: string;
  cancelledByName?: string;
  cancellationReason?: string;
  lastUpdatedByStaffId?: string;
  lastUpdatedByName?: string;
  lastUpdatedAt: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface QueueJourneyEventRecord {
  id: string;
  queueEntryId: string;
  bookingId?: string;
  patientId?: string;
  eventType: QueueEventType;
  fromPrimaryStatus?: string;
  toPrimaryStatus: string;
  fromStage?: string;
  toStage: string;
  stageStatus?: QueueStageStatus;
  oldValue?: string;
  newValue?: string;
  actorStaffId?: string;
  actorStaffName: string;
  notes?: string;
  reason?: string;
  isCorrection: boolean;
  durationFromPreviousSeconds?: number | null;
  occurredAt: string;
  createdAt: string;
}

export interface QueueBookingInput {
  id: number;
  databaseId?: string;
  patientId?: string;
  patientName: string;
  phone: string;
  address?: string;
  age?: number;
  doctorId?: number;
  doctorName: string;
  service?: string;
  date: string;
  time?: string;
  status: string;
  instapayBookingRef?: string;
  paymobReference?: string;
}

export interface QueueDoctorStatsRow {
  doctorName: string;
  totalAppointments: number;
  arrivedCount: number;
  completedCount: number;
  noShowCount: number;
  cancelledCount: number;
  currentlyWaitingCount: number;
  delayedCount?: number;
  averageWaitingMinutes: number | null;
  averageVisitDurationMinutes: number | null;
  averageExamDurationMinutes?: number | null;
}

export interface QueueStageStatsRow {
  stage: string;
  currentCount: number;
  transitionCount: number;
  averageDurationMinutes: number | null;
}

export interface QueuePeakHourRow {
  hour: number;
  label: string;
  count: number;
}

export interface QueueStatisticsSummary {
  totalAppointments: number;
  arrivedCount: number;
  completedCount: number;
  noShowCount: number;
  cancelledCount: number;
  currentlyWaitingCount: number;
  inExamCount: number;
  delayedCount: number;
  averageWaitingMinutes: number | null;
  waitingSampleCount: number;
  averageVisitDurationMinutes: number | null;
  visitDurationSampleCount: number;
  averageExamDurationMinutes?: number | null;
  examDurationSampleCount?: number;
  byDoctor: QueueDoctorStatsRow[];
  byStage?: QueueStageStatsRow[];
  peakHours?: QueuePeakHourRow[];
}

export interface QueuePeriodMetricDelta {
  label: string;
  current: number | null;
  previous: number | null;
  delta: number | null;
  unit?: string;
}

export interface QueuePeriodComparison {
  currentLabel: string;
  previousLabel: string;
  metrics: QueuePeriodMetricDelta[];
}

/** Payload returned by public.get_public_queue_display RPC (names included, phones/medical data excluded) */
export interface PublicQueueDisplayItem {
  queueNumber: number;
  patientName?: string;
  calledAt?: string;
  callCount?: number;
  doctorName?: string;
  roomLabel?: string;
  publicStage?: string;
  isPriority?: boolean;
}

export interface PublicQueueDisplaySettings {
  welcomeMessage: string;
  refreshSeconds: number;
  pageSize: number;
  pageIntervalSeconds: number;
  showDoctor: boolean;
  showRoom: boolean;
  showStage: boolean;
  audioEnabled: boolean;
  voiceAnnouncement: boolean;
  fullscreenHint: boolean;
}

export interface PublicQueueDisplayPayload {
  displayEnabled: boolean;
  queueDate: string;
  serverTime: string;
  settings: PublicQueueDisplaySettings;
  stats: {
    waitingCount: number;
    inProgressCount: number;
    completedCount: number;
    totalActiveCount: number;
  };
  pagination: {
    totalUpcoming: number;
    limit: number;
    offset: number;
  };
  currentCalled: PublicQueueDisplayItem[];
  upcoming: PublicQueueDisplayItem[];
}

export const PRIMARY_STATUS_BADGES: Record<QueuePrimaryStatus, string> = {
  'تم الحجز': 'bg-slate-50 text-slate-700 border-slate-200',
  'وصل المريض': 'bg-sky-50 text-sky-800 border-sky-200',
  'تم إنهاء الزيارة': 'bg-emerald-50 text-emerald-700 border-emerald-200',
  'لم يحضر': 'bg-amber-50 text-amber-800 border-amber-200',
  'تم إلغاء الزيارة': 'bg-red-50 text-red-700 border-red-200',
};

export const JOURNEY_STAGE_BADGES: Record<QueueJourneyStage, string> = {
  'تم الحجز': 'bg-slate-50 text-slate-700 border-slate-200',
  'وصل المريض': 'bg-sky-50 text-sky-700 border-sky-200',
  'تم التسجيل والاستقبال': 'bg-cyan-50 text-cyan-700 border-cyan-200',
  'في انتظار الطبيب': 'bg-indigo-50 text-indigo-700 border-indigo-200',
  'داخل الكشف': 'bg-teal-50 text-teal-800 border-teal-200',
  'في انتظار الفحوصات': 'bg-purple-50 text-purple-700 border-purple-200',
  'داخل الفحوصات': 'bg-violet-50 text-violet-800 border-violet-200',
  'العودة للطبيب': 'bg-blue-50 text-blue-700 border-blue-200',
  'تم إنهاء الزيارة': 'bg-emerald-50 text-emerald-700 border-emerald-200',
  'لم يحضر': 'bg-amber-50 text-amber-800 border-amber-200',
  'تم إلغاء الزيارة': 'bg-red-50 text-red-700 border-red-200',
};
