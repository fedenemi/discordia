import {
  ownershipOfferAnswerText,
  ownershipOfferText,
  useActionToastMessage,
  useActionToasts,
  useOwnershipTransferOffers,
  type OwnershipTransfer,
  type OwnershipTransferDecision,
} from '@discordia/shared';

import { Button } from '../../design/primitives';
import { useNames } from './sections/general/Danger';
import './ownership-offer.css';

/**
 * Ownership transfers offered to the signed-in member, above the workspace, so
 * the recipient learns about an offer and can answer it from any server or
 * conversation. The shared session owner finds the offers; this only words
 * them. A confirmed answer is acknowledged with a toast, a failed one with a
 * persistent error, and the offer stays while Servers still reports it pending.
 */
export function OwnershipOfferBanner() {
  const { offers, serverNames, answering, error, answer } =
    useOwnershipTransferOffers();
  const names = useNames(offers.map((offer) => offer.fromUserId));
  const publish = useActionToasts()?.publish;
  useActionToastMessage(error?.message);

  async function decide(
    offer: OwnershipTransfer,
    decision: OwnershipTransferDecision,
  ) {
    const server = serverNames.get(offer.serverId);
    if (await answer(offer, decision))
      publish?.(ownershipOfferAnswerText(decision, server));
  }

  return offers.map((offer) => (
    <section
      key={offer.id}
      className="ownership-offer"
      role="alert"
      aria-label="Transferencia de propiedad"
    >
      <p>
        {ownershipOfferText(
          names.get(offer.fromUserId),
          serverNames.get(offer.serverId),
        )}
      </p>
      <Button
        variant="ghost"
        busy={answering === offer.id}
        disabled={answering !== null}
        onClick={() => void decide(offer, 'rejected')}
      >
        Rechazar
      </Button>
      <Button
        busy={answering === offer.id}
        disabled={answering !== null}
        onClick={() => void decide(offer, 'accepted')}
      >
        Aceptar
      </Button>
    </section>
  ));
}
