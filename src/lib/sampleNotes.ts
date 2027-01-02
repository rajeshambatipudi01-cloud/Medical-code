export interface SampleNote {
  id: string;
  label: string;
  patientRef: string;
  text: string;
}

export const SAMPLE_NOTES: SampleNote[] = [
  {
    id: 'cardio-renal-dm',
    label: 'Cardio-Renal + Diabetes SOC',
    patientRef: 'SYN-1042',
    text: `Start of Care. Homebound due to taxing effort and gait instability requiring a rolling walker.
Skilled nursing ordered for disease management, medication teaching, and wound assessment.
Plan of care reviewed; physician face-to-face documented.

Assessment:
1. Essential hypertension.
2. Type 2 diabetes mellitus with hyperglycemia, no fever.
3. Chronic systolic heart failure, without edema.
4. Chronic kidney disease stage 3a.
5. Pressure ulcer of the sacral region, stage 2, without tunneling or signs of infection.

Medications:
- Metformin 500 mg twice daily
- Warfarin 3 mg daily
- Lisinopril 10 mg daily

Other notes:
Rule out pneumonia. History of sacral pressure ulcer stage 3, resolved.`,
  },
  {
    id: 'wound-copd',
    label: 'Sacral Wound + COPD Exacerbation',
    patientRef: 'SYN-2088',
    text: `Skilled nursing visit for wound care and dressing changes.
Homebound status documented due to dyspnea on exertion.

Assessment:
1. Pressure ulcer of the sacral region, stage 3, no eschar noted.
2. COPD with acute exacerbation, maintained on 2L supplemental oxygen via nasal cannula.
3. Essential hypertension.
4. Paroxysmal atrial fibrillation on Eliquis 5 mg twice daily.

Negatives: No pressure ulcer of heel. Denies chest pain.`,
  },
  {
    id: 't2dm-neuro-ckd4',
    label: 'T2DM + Polyneuropathy + CKD 4',
    patientRef: 'SYN-3115',
    text: `Home health reassessment. Skilled nursing for glycemic monitoring and insulin administration teaching.

Assessment:
- Essential hypertension
- Type 2 diabetes mellitus
- Diabetic polyneuropathy
- Chronic kidney disease stage 4
- Hyperlipidemia

Medications: Insulin glargine 22 units nightly.
History: Chronic kidney disease stage 3 a week ago noted in transfer summary.`,
  },
  {
    id: 'post-op-tka',
    label: 'Post-Op Right TKA Rehabilitation',
    patientRef: 'SYN-4091',
    text: `Start of Care. Physical therapy ordered for gait training and functional mobility transfers.
Homebound due to recent surgery requiring walker assistance.

Assessment:
1. Aftercare following right knee replacement.
2. Right total knee replacement (status).
3. Essential hypertension.
4. Osteoarthritis of left knee.

Medications: Aspirin 81 mg daily, Oxycodone PRN.`,
  },
];
