import { describe, expect, it } from 'vitest';
import type { ServerMemberRef } from '../roles/memberRoles';
import {
  ownershipOfferAnswerText,
  ownershipOfferText,
  ownershipProposalConfirmationText,
  ownershipTransferCandidates,
  parseOwnershipTransfer,
} from './ownershipTransfers';
import {
  commonUserId,
  ownerMembershipId,
  ownerUserId,
  replacementMembershipId,
  targetMembershipId,
  targetUserId,
  transfer,
  wireTransfer,
} from './testFixtures';

describe('ownership transfer contract', () => {
  it.each(['pending', 'accepted', 'rejected', 'cancelled'] as const)(
    'parses the complete %s audit without losing membership identity',
    (status) => {
      expect(parseOwnershipTransfer(wireTransfer(status))).toEqual(
        transfer(status),
      );
    },
  );

  it.each([
    ['id', 'not-a-uuid'],
    ['server_id', 'not-a-uuid'],
    ['from_user_id', 'not-a-uuid'],
    ['to_user_id', 'not-a-uuid'],
    ['target_membership_id', 'not-a-uuid'],
    ['created_at', 'not-a-timestamp'],
  ])('rejects an invalid %s', (field, value) => {
    expect(() =>
      parseOwnershipTransfer({ ...wireTransfer(), [field]: value }),
    ).toThrow();
  });

  it.each([
    { ...wireTransfer(), status: 'unknown' },
    { ...wireTransfer(), resolved_at: '2026-10-14T12:05:00Z' },
    { ...wireTransfer('accepted'), resolved_at: null },
    { ...wireTransfer('rejected'), created_at: null },
    { ...wireTransfer('cancelled'), to_user_id: null },
  ])('rejects an inconsistent or incomplete audit', (value) => {
    expect(() => parseOwnershipTransfer(value)).toThrow();
  });
});

describe('ownership transfer wording', () => {
  it('names the proposer and the server, or stays neutral without them', () => {
    expect(ownershipOfferText('Beto', 'Ajedrez')).toBe(
      'Beto quiere transferirte el servidor Ajedrez.',
    );
    expect(ownershipOfferText()).toBe(
      'Un miembro quiere transferirte un servidor.',
    );
  });

  it('acknowledges the answer Servers confirmed', () => {
    expect(ownershipOfferAnswerText('accepted', 'Ajedrez')).toBe(
      'Ahora sos propietario de Ajedrez.',
    );
    expect(ownershipOfferAnswerText('rejected')).toBe(
      'Rechazaste la propiedad de ese servidor.',
    );
  });

  it('warns the owner that a proposal cannot be cancelled', () => {
    expect(ownershipProposalConfirmationText('Beto', 'Ajedrez')).toBe(
      'Vas a proponerle a Beto que sea propietario de Ajedrez. No podés cancelar la propuesta y, si la acepta, dejás de ser propietario.',
    );
    expect(ownershipProposalConfirmationText(undefined, 'Ajedrez')).toContain(
      'a este miembro',
    );
  });
});

describe('ownership transfer candidates', () => {
  const currentMembers: readonly ServerMemberRef[] = [
    { membershipId: ownerMembershipId, userId: ownerUserId },
    { membershipId: targetMembershipId, userId: targetUserId },
    {
      membershipId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      userId: commonUserId,
    },
  ];

  it('excludes the exact current owner and never manufactures an external user', () => {
    const candidates = ownershipTransferCandidates(
      ownerMembershipId,
      currentMembers,
    );
    expect(candidates).toEqual(currentMembers.slice(1));
    expect(candidates).not.toContainEqual(
      expect.objectContaining({ userId: 'external-user' }),
    );
  });

  it('uses the current membership incarnation after leave and rejoin', () => {
    const candidates = ownershipTransferCandidates(ownerMembershipId, [
      currentMembers[0],
      { membershipId: replacementMembershipId, userId: targetUserId },
    ]);
    expect(candidates).toEqual([
      { membershipId: replacementMembershipId, userId: targetUserId },
    ]);
    expect(candidates).not.toContainEqual(
      expect.objectContaining({ membershipId: targetMembershipId }),
    );
  });

  it('does not use a display name or role as ownership authority', () => {
    const disguised = [
      ...currentMembers,
      {
        membershipId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        userId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        displayName: 'Propietario',
        role: 'owner',
      },
    ];
    expect(
      ownershipTransferCandidates(ownerMembershipId, disguised),
    ).toContainEqual(
      expect.objectContaining({
        membershipId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      }),
    );
  });
});
