import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { setActiveSession } from '@discordia/shared';
import {
  commonUserId,
  completeRosterPage,
  denyRoster,
  firstRosterPage,
  ownerMembershipId,
  ownerSession,
  ownershipPanelFixture,
  pendingTransfer,
  replacementMembershipId,
  serverId,
  targetMembershipId,
  targetSession,
  type OwnershipPanelFixture,
} from './ownershipTransferPanel.fixtures';
import { deferred } from '../packages/shared/src/ownershipTransfers/testFixtures';

export type OwnershipTransferPanelView = {
  text(): string;
  errors(): string;
  press(label: string): Promise<void>;
  pressTwice(label: string): Promise<void>;
  chooseCandidate(membershipId: string): Promise<void>;
  hasCandidate(membershipId: string): boolean;
  hasButton(label: string): boolean;
  disabled(label: string): boolean;
  back(): Promise<void>;
  unmount(): Promise<void>;
};

export type CreateOwnershipTransferPanelView = (
  fixture: OwnershipPanelFixture,
) => Promise<OwnershipTransferPanelView>;

/** Register observable parity requirements without implementing panel state in tests. */
export function ownershipTransferPanelContract(
  platform: string,
  show: CreateOwnershipTransferPanelView,
) {
  describe(`${platform} DIS-211 ownership transfer panel`, () => {
    it('shows the current owner, excludes that membership, and pages current candidates', async () => {
      const fixture = ownershipPanelFixture();
      vi.mocked(fixture.membersAdapter.listMembers)
        .mockResolvedValueOnce(firstRosterPage)
        .mockResolvedValueOnce(completeRosterPage);
      const view = await show(fixture);
      expect(view.text()).toContain('Propietario actual');
      expect(view.text()).toContain(ownerMembershipId);
      expect(view.text()).toContain(targetMembershipId);
      expect(view.hasCandidate(ownerMembershipId)).toBe(false);
      await view.press('Cargar más miembros');
      expect(fixture.membersAdapter.listMembers).toHaveBeenNthCalledWith(
        2,
        serverId,
        firstRosterPage.nextCursor,
        expect.any(AbortSignal),
      );
      await act(async () => {
        await vi.waitFor(() => {
          expect(view.text()).toContain(replacementMembershipId);
          expect(view.hasCandidate(targetMembershipId)).toBe(true);
        });
      });
    });

    it('keeps a nameless member selectable with its membership identity', async () => {
      const fixture = ownershipPanelFixture();
      vi.mocked(fixture.profileNamesReader).mockRejectedValue(new Error());
      const view = await show(fixture);
      expect(view.text()).toContain('Nombre no disponible');
      expect(view.text()).toContain(targetMembershipId);
      await view.chooseCandidate(targetMembershipId);
      expect(view.disabled('Proponer transferencia')).toBe(false);
    });

    it('requires explicit proposal confirmation and sends the membership ID once', async () => {
      const fixture = ownershipPanelFixture();
      const result = deferred<typeof pendingTransfer>();
      vi.mocked(fixture.adapter.propose).mockReturnValue(result.promise);
      const view = await show(fixture);
      await view.chooseCandidate(targetMembershipId);
      await view.press('Proponer transferencia');
      expect(fixture.adapter.propose).not.toHaveBeenCalled();
      await view.pressTwice('Confirmar propuesta');
      expect(fixture.adapter.propose).toHaveBeenCalledExactlyOnceWith(
        serverId,
        targetMembershipId,
        expect.any(AbortSignal),
      );
      await act(async () => result.resolve(pendingTransfer));
      expect(view.text()).toMatch(/solicitud pendiente/i);
    });

    it.each([
      ['Aceptar transferencia', 'Confirmar aceptación', 'accepted'],
      ['Rechazar transferencia', 'Confirmar rechazo', 'rejected'],
    ] as const)(
      'lets only the target confirm %s',
      async (action, confirmation, decision) => {
        setActiveSession(targetSession);
        const fixture = ownershipPanelFixture();
        vi.mocked(fixture.adapter.pending).mockResolvedValue(pendingTransfer);
        const view = await show(fixture);
        expect(view.hasButton('Proponer transferencia')).toBe(false);
        await view.press(action);
        expect(fixture.adapter.resolve).not.toHaveBeenCalled();
        await view.press(confirmation);
        expect(fixture.adapter.resolve).toHaveBeenCalledExactlyOnceWith(
          serverId,
          pendingTransfer.id,
          decision,
          expect.any(AbortSignal),
        );
        if (decision === 'accepted') {
          expect(fixture.refreshServer).toHaveBeenCalledOnce();
        } else {
          expect(fixture.refreshServer).not.toHaveBeenCalled();
        }
      },
    );

    it('shows no mutation controls to an unrelated member', async () => {
      setActiveSession({
        ...ownerSession,
        identity: { ...ownerSession.identity, userId: commonUserId },
      });
      const fixture = ownershipPanelFixture();
      vi.mocked(fixture.adapter.pending).mockResolvedValue(null);
      const view = await show(fixture);
      expect(view.text()).toContain('Propietario actual');
      expect(view.hasButton('Proponer transferencia')).toBe(false);
      expect(view.hasButton('Aceptar transferencia')).toBe(false);
      expect(view.hasButton('Rechazar transferencia')).toBe(false);
    });

    it('clears protected candidates on denied roster access and can recover explicitly', async () => {
      const fixture = ownershipPanelFixture();
      denyRoster(fixture);
      const view = await show(fixture);
      await act(async () => {
        await vi.waitFor(() => {
          expect(view.errors()).toMatch(/permiso|disponible|sesión/i);
          expect(view.text()).not.toContain(targetMembershipId);
        });
      });
      vi.mocked(fixture.membersAdapter.listMembers).mockResolvedValue(
        firstRosterPage,
      );
      await view.press('Reintentar miembros');
      await act(async () => {
        await vi.waitFor(() =>
          expect(view.text()).toContain(targetMembershipId),
        );
      });
    });
  });
}
