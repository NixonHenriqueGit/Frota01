export type UserRole = 'admin' | 'manobrista';

export type OcrConfidence = 'high' | 'medium' | 'low';

export interface OcrReading {
  detectedValue: number | null;
  rawText: string;
  confidence: OcrConfidence;
  notes: string;
}

export type FieldMatchStatus = 'match' | 'mismatch' | 'unreadable' | 'pending';

export type OverallStatus = 'conferido' | 'divergente' | 'revisao';

export interface AuthUser {
  id: string;
  name: string;
  role: UserRole;
}

export interface AuthStatusResponse {
  needsSetup: boolean;
  envControlled: {
    admin: boolean;
    manobrista: boolean;
  };
  hasManobristaPassword: boolean;
  hasAdminPassword?: boolean;
  staticMode?: boolean;
}

export interface FuelRecord {
  id: string;
  code: string;
  createdAt: string;
  plate: string;
  driverName: string;
  operatorName: string;
  operatorRole: UserRole;
  startTime: string | null;
  endTime: string | null;
  kmTyped: number;
  kmDetected: number | null;
  kmRawText: string;
  kmConfidence: OcrConfidence | null;
  kmNotes: string;
  kmDiff: number | null;
  kmStatus: FieldMatchStatus;
  litersTyped: number;
  litersDetected: number | null;
  litersRawText: string;
  litersConfidence: OcrConfidence | null;
  litersNotes: string;
  litersDiff: number | null;
  litersStatus: FieldMatchStatus;
  previousKm: number | null;
  kmBelowPrevious: boolean;
  overallStatus: OverallStatus;
  observation: string;
  hasKmPhoto: boolean;
  hasLitersPhoto: boolean;
  hasPlatePhoto?: boolean;
}

export interface RecordsSummary {
  totalRecords: number;
  totalLiters: number;
  conferidosCount: number;
  divergentesCount: number;
  revisaoCount: number;
  lastKmByPlate: Record<string, number>;
}

