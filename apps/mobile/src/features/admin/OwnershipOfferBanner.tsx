import {
  ownershipOfferAnswerText,
  ownershipOfferText,
  useActionToastMessage,
  useActionToasts,
  useOwnershipTransferOffers,
  type OwnershipTransfer,
  type OwnershipTransferDecision,
} from '@discordia/shared';
import { StyleSheet, View } from 'react-native';

import { Button } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { useNames } from './DangerSection';

type OfferProps = {
  text: string;
  /** This offer's answer is in flight. */
  busy: boolean;
  /** Some answer is in flight; only one is sent at a time. */
  disabled: boolean;
  onAnswer: (decision: OwnershipTransferDecision) => void;
};

/** One offer: what is offered and by whom, then the two answers side by side. */
function Offer({ text, busy, disabled, onAnswer }: OfferProps) {
  const { colors, spacing } = useTheme();
  return (
    <View
      accessibilityRole="alert"
      style={{
        gap: spacing.sm,
        padding: spacing.md,
        backgroundColor: colors.surface2,
        borderBottomWidth: 2,
        borderBottomColor: colors.accent,
      }}>
      <Text style={{ color: colors.textStrong, fontWeight: '600' }}>{text}</Text>
      <View style={[styles.actions, { gap: spacing.sm }]}>
        <View style={styles.action}>
          <Button
            variant="ghost"
            label="Rechazar"
            disabled={disabled}
            onPress={() => onAnswer('rejected')}
          />
        </View>
        <View style={styles.action}>
          <Button
            label="Aceptar"
            busy={busy}
            disabled={disabled}
            onPress={() => onAnswer('accepted')}
          />
        </View>
      </View>
    </View>
  );
}

/**
 * Ownership transfers offered to the signed-in member, above every tab, so the
 * recipient learns about an offer and can answer it without opening a server's
 * administration. The shared session owner finds the offers; this only words
 * them. A confirmed answer is acknowledged with a toast, a failed one with a
 * persistent error, and the offer stays while Servers still reports it pending.
 */
export function OwnershipOfferBanner() {
  const { offers, serverNames, answering, error, answer } = useOwnershipTransferOffers();
  const names = useNames(offers.map(offer => offer.fromUserId));
  const publish = useActionToasts()?.publish;
  useActionToastMessage(error?.message);

  async function decide(offer: OwnershipTransfer, decision: OwnershipTransferDecision) {
    const server = serverNames.get(offer.serverId);
    if (await answer(offer, decision))
      publish?.(ownershipOfferAnswerText(decision, server));
  }

  return offers.map(offer => (
    <Offer
      key={offer.id}
      text={ownershipOfferText(
        names.get(offer.fromUserId),
        serverNames.get(offer.serverId),
      )}
      busy={answering === offer.id}
      disabled={answering !== null}
      onAnswer={decision => void decide(offer, decision)}
    />
  ));
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row' },
  action: { flex: 1 },
});
