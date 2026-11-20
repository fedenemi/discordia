import type { AdminSection } from './ServerSettings';
import { MembersSection } from './sections/people/MembersSection';
import {
  AuditSection,
  ModerationSection,
} from './sections/people/ModerationSection';
import { RolesSection } from './sections/people/RolesSection';

/** Sections about people: roles, members and moderation. */
export const PEOPLE_SECTIONS: readonly AdminSection[] = [
  { id: 'roles', label: 'Roles', component: RolesSection },
  { id: 'members', label: 'Miembros', component: MembersSection },
  { id: 'moderation', label: 'Moderación', component: ModerationSection },
  { id: 'audit', label: 'Registro de auditoría', component: AuditSection },
];
