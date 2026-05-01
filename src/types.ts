export type User = 'Yaara' | 'Alon';

export interface DeviceState {
  id: string;
  name: string;
  currentUser: User | null;
  nextTurn: User | null;
  endTime: number | null; // Milliseconds timestamp
  lastUser: User | null;
  stopTime: number | null; // Milliseconds timestamp
  isResumed?: boolean;
}

export interface AppSettings {
  turnDuration: number; // in minutes
  isParentalBreak?: boolean;
  parentalBreakStartTime?: number | null;
}

export type DeviceId = 'pc' | 'tv' | 'vr';
