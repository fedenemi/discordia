import type { AdminSection } from './ServerSettings';
import { EmojisSection, WordsSection } from './sections/general/Catalogs';
import {
  DeleteServerSection,
  OwnershipSection,
} from './sections/general/Danger';
import { InvitationsSection } from './sections/general/Invitations';
import { MetricsSection } from './sections/general/Metrics';
import { OverviewSection } from './sections/general/Overview';

/** Server-wide sections: overview, invitations, emojis, words, metrics, danger. */
export const GENERAL_SECTIONS: readonly AdminSection[] = [
  { id: 'overview', label: 'General', component: OverviewSection },
  { id: 'invitations', label: 'Invitaciones', component: InvitationsSection },
  { id: 'emojis', label: 'Emojis', component: EmojisSection },
  { id: 'words', label: 'Palabras prohibidas', component: WordsSection },
  { id: 'metrics', label: 'Métricas', component: MetricsSection },
  {
    id: 'ownership',
    label: 'Transferir propiedad',
    danger: true,
    component: OwnershipSection,
  },
  {
    id: 'delete',
    label: 'Eliminar servidor',
    danger: true,
    component: DeleteServerSection,
  },
];
