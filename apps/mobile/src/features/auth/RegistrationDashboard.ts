import { createContext, useContext } from 'react';

export type DashboardPhase = 'idle' | 'waiting' | 'assembling' | 'complete';
// Presentation consumers need this state without loading the explosion renderer.
export const RegistrationDashboard = createContext({
  phase: 'idle' as DashboardPhase,
  skipSlide: false,
  cancel: () => {},
});
export const useRegistrationDashboardReveal = () => useContext(RegistrationDashboard);
