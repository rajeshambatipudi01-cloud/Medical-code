import type { SyntheticCase } from '../types';

export const SYNTHETIC_CASES: SyntheticCase[] = [
  {
    id: 'case-us-dm-hf',
    patientRef: 'SYN-US-1042',
    label: 'Diabetes, Chronic Heart Failure & Sacral Ulcer',
    jurisdiction: 'US',
    serviceDate: '2027-01-01',
    setting: 'US Home Health · OASIS-E2 Start of Care',
    noteText: `[Page 1]
Visit Date: 2027-01-01
Setting: Skilled nursing start-of-care home visit (synthetic chart)
Assessment: Type 2 diabetes mellitus with hyperglycemia; Chronic systolic heart failure; Essential (primary) hypertension; Chronic kidney disease stage 3
Wound Assessment: Pressure ulcer of sacral region, stage 2, partial thickness skin loss noted. Skilled nursing performing daily dressing change and wound care.
Cardiopulmonary: Patient reports mild dyspnea and lower extremity edema. Denies chest pain. No fever.
History: Past medical history of stroke (resolved 2022) and prior urinary tract infection.
Medication: Metformin 1000 mg PO BID, Furosemide 40 mg PO daily, Lisinopril 10 mg PO daily.
Vitals: BP 142/86 mmHg, HR 78 bpm, SpO2 95%, Temp 98.4 F, Weight 184 lbs.
Plan: Skilled nursing 2x/week for wound care and medication management; physical therapy evaluation ordered.`,
  },
  {
    id: 'case-us-copd-hip',
    patientRef: 'SYN-US-2089',
    label: 'COPD Exacerbation & Hip Fracture Recovery',
    jurisdiction: 'US',
    serviceDate: '2026-11-18',
    setting: 'US Home Health · Recertification',
    noteText: `[Page 1]
Visit Date: 2026-11-18
Primary Diagnosis: Chronic obstructive pulmonary disease with acute exacerbation
Secondary Diagnosis: Atrial fibrillation; Hypothyroidism; Osteoarthritis
Patient is recovering post discharge following hip fracture with partial weight bearing. Receiving physical therapy and occupational therapy 3x/week for gait stability.
Symptoms: Increased shortness of breath and cough with fatigue; denies fever. No wound noted on exam.
Medication: Albuterol inhaler PRN, Apixaban 5 mg PO BID, Levothyroxine 75 mcg PO daily.
Vitals: BP 128/74 mmHg, HR 88 bpm, RR 20, SpO2 92%.
Plan: Continue oxygen therapy at 2L nasal cannula and home safety training.`,
  },
  {
    id: 'case-in-isolated',
    patientRef: 'SYN-IN-3015',
    label: 'India Home Health Sample (Jurisdiction Isolation)',
    jurisdiction: 'IN',
    serviceDate: '2027-01-01',
    setting: 'India Home Care · Unpinned ICD-11 MMS',
    noteText: `[Page 1]
Visit Date: 2027-01-01
Assessment: Type 2 diabetes mellitus; Essential hypertension; Urinary tract infection
Symptoms: Fever and weakness for 3 days. Denies dyspnea.
Medication: Glimepiride 2 mg PO daily, Telmisartan 40 mg PO daily.
Vitals: BP 136/82 mmHg, HR 84 bpm, Temp 100.2 F.
Plan: Skilled nursing review and repeat urine culture.`,
  },
];
