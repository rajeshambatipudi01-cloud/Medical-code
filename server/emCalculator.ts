export type PatientStatus = 'new' | 'established';
export type SelectionMethod = 'mdm' | 'time';
export type MdmElement = 'minimal' | 'limited' | 'low' | 'moderate' | 'extensive' | 'high';

export interface EmInput {
  patient_status: PatientStatus;
  selection_method: SelectionMethod;
  problems?: MdmElement;
  data?: MdmElement;
  risk?: MdmElement;
  total_time_minutes?: number;
}

export interface EmResult {
  code: string;
  family: string;
  patient_status: PatientStatus;
  selection_method: 'medical_decision_making' | 'total_time';
  mdm_level: string | null;
  total_time_minutes: number | null;
  typical_time_range_minutes: string;
  rationale: string;
  disclaimer: string;
}

const MDM_ORDER: Record<MdmElement, number> = {
  minimal: 0,
  limited: 1,
  low: 1,
  moderate: 2,
  extensive: 3,
  high: 3,
};

const MDM_NAMES = ['straightforward', 'low', 'moderate', 'high'] as const;

const MDM_TABLE: Record<PatientStatus, Record<string, [string, string]>> = {
  new: {
    straightforward: ['99202', '15–29'],
    low: ['99203', '30–44'],
    moderate: ['99204', '45–59'],
    high: ['99205', '60–74'],
  },
  established: {
    straightforward: ['99212', '10–19'],
    low: ['99213', '20–29'],
    moderate: ['99214', '30–39'],
    high: ['99215', '40–54'],
  },
};

const TIME_RANGES: Record<PatientStatus, Array<[number, number, string]>> = {
  new: [
    [15, 29, '99202'],
    [30, 44, '99203'],
    [45, 59, '99204'],
    [60, 74, '99205'],
  ],
  established: [
    [10, 19, '99212'],
    [20, 29, '99213'],
    [30, 39, '99214'],
    [40, 54, '99215'],
  ],
};

export function calculateOfficeOutpatientEm(input: EmInput): EmResult {
  if (input.selection_method === 'mdm') {
    if (!input.problems || !input.data || !input.risk) {
      throw new Error('MDM selection requires problems, data, and risk levels.');
    }
    const levels = [MDM_ORDER[input.problems], MDM_ORDER[input.data], MDM_ORDER[input.risk]].sort(
      (a, b) => b - a,
    );
    const mdm = MDM_NAMES[levels[1]];
    const [code, timeRange] = MDM_TABLE[input.patient_status][mdm];
    return {
      code,
      family: 'Office / Outpatient E/M',
      patient_status: input.patient_status,
      selection_method: 'medical_decision_making',
      mdm_level: mdm,
      total_time_minutes: null,
      typical_time_range_minutes: timeRange,
      rationale: `2-of-3 MDM elements met at ${mdm} level (problems: ${input.problems}, data: ${input.data}, risk: ${input.risk}).`,
      disclaimer:
        'Decision-support estimator ported from backend/app/services/em_calculator.py. Excludes home/residence and inpatient E/M families.',
    };
  }

  const minutes = Number(input.total_time_minutes);
  if (!Number.isFinite(minutes) || minutes < 0 || minutes > 300) {
    throw new Error('Total time must be between 0 and 300 minutes.');
  }

  const table = TIME_RANGES[input.patient_status];
  const minThreshold = table[0][0];
  if (minutes < minThreshold) {
    throw new Error(
      `${minutes} minutes is below the minimum threshold (${minThreshold} min) for ${input.patient_status} office/outpatient E/M codes.`,
    );
  }

  let matched = table[table.length - 1];
  for (const row of table) {
    if (minutes >= row[0] && minutes <= row[1]) {
      matched = row;
      break;
    }
  }
  const extra = minutes > matched[1] ? ' (Consider prolonged service rules if applicable.)' : '';
  return {
    code: matched[2],
    family: 'Office / Outpatient E/M',
    patient_status: input.patient_status,
    selection_method: 'total_time',
    mdm_level: null,
    total_time_minutes: minutes,
    typical_time_range_minutes: `${matched[0]}–${matched[1]}`,
    rationale: `${minutes} total minutes on date of service maps to ${matched[2]} (${matched[0]}–${matched[1]} min range).${extra}`,
    disclaimer:
      'Decision-support estimator ported from backend/app/services/em_calculator.py. Excludes home/residence and inpatient E/M families.',
  };
}
