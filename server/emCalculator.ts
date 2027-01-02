export type MdmLevel = 'straightforward' | 'low' | 'moderate' | 'high';

export interface EmInput {
  patientType: 'new' | 'established';
  problems: MdmLevel;
  data: MdmLevel;
  risk: MdmLevel;
  totalMinutes?: number;
}

export interface EmResult {
  cptCode: string;
  mdmLevel: MdmLevel;
  chosenBy: 'mdm' | 'time';
  timeLevel: MdmLevel | null;
  rationale: string;
  homeHealthNote: string;
}

const RANK: Record<MdmLevel, number> = {
  straightforward: 0,
  low: 1,
  moderate: 2,
  high: 3,
};

const LEVEL_BY_RANK: MdmLevel[] = ['straightforward', 'low', 'moderate', 'high'];

const CPT_TABLE: Record<'new' | 'established', Record<MdmLevel, string>> = {
  new: {
    straightforward: '99202',
    low: '99203',
    moderate: '99204',
    high: '99205',
  },
  established: {
    straightforward: '99212',
    low: '99213',
    moderate: '99214',
    high: '99215',
  },
};

function timeToLevel(patientType: 'new' | 'established', minutes: number): MdmLevel {
  if (patientType === 'new') {
    if (minutes >= 60) return 'high';
    if (minutes >= 45) return 'moderate';
    if (minutes >= 30) return 'low';
    return 'straightforward';
  }
  if (minutes >= 40) return 'high';
  if (minutes >= 30) return 'moderate';
  if (minutes >= 20) return 'low';
  return 'straightforward';
}

/**
 * 2023+ AMA Office/Outpatient E/M estimator (2-of-3 MDM elements or total time).
 * Strictly for reference on outpatient physician encounters — not for OASIS/PDGM home health claims.
 */
export function calculateEmEstimate(input: EmInput): EmResult {
  const ranks = [RANK[input.problems], RANK[input.data], RANK[input.risk]].sort((a, b) => b - a);
  // 2 of 3 elements determine overall MDM level (the middle element when sorted descending)
  const mdmLevel = LEVEL_BY_RANK[ranks[1]];

  const hasTime = typeof input.totalMinutes === 'number' && Number.isFinite(input.totalMinutes) && input.totalMinutes > 0;
  const timeLevel = hasTime ? timeToLevel(input.patientType, Math.round(input.totalMinutes!)) : null;

  const chosenBy = timeLevel && RANK[timeLevel] > RANK[mdmLevel] ? 'time' : 'mdm';
  const finalLevel = chosenBy === 'time' && timeLevel ? timeLevel : mdmLevel;

  return {
    cptCode: CPT_TABLE[input.patientType][finalLevel],
    mdmLevel,
    chosenBy,
    timeLevel,
    rationale:
      chosenBy === 'time'
        ? `Total time (${Math.round(input.totalMinutes!)} min) supports ${finalLevel} (${CPT_TABLE[input.patientType][finalLevel]}), exceeding MDM (${mdmLevel}).`
        : `Two of three MDM elements (Problems: ${input.problems}, Data: ${input.data}, Risk: ${input.risk}) support ${mdmLevel} (${CPT_TABLE[input.patientType][mdmLevel]}).`,
    homeHealthNote: 'Office/outpatient E/M reference only. Home health agency episodes use OASIS/PDGM, not 99202–99215.',
  };
}
