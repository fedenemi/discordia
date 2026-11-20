-- Private-call ringing notices reuse the pending push queue. A call uses message_id for the call,
-- conversation_id for its direct conversation and author_id for the caller. A ringing row carries
-- the ring deadline in expires_at and is never sent after it; the row that replaces it when ringing
-- stops carries the outcome instead.
ALTER TABLE push_deliveries
    ADD COLUMN call_outcome varchar(21),
    ADD COLUMN expires_at timestamptz;
ALTER TABLE push_deliveries DROP CONSTRAINT ck_push_deliveries_kind;
ALTER TABLE push_deliveries ADD CONSTRAINT ck_push_deliveries_kind CHECK (
    (kind = 'mention' AND server_id IS NOT NULL AND channel_id IS NOT NULL
        AND membership_id IS NOT NULL AND conversation_id IS NULL AND author_id IS NULL
        AND call_outcome IS NULL AND expires_at IS NULL)
    OR (kind = 'direct_message' AND conversation_id IS NOT NULL AND author_id IS NOT NULL
        AND server_id IS NULL AND channel_id IS NULL AND membership_id IS NULL
        AND call_outcome IS NULL AND expires_at IS NULL)
    OR (kind = 'call' AND conversation_id IS NOT NULL AND author_id IS NOT NULL
        AND server_id IS NULL AND channel_id IS NULL AND membership_id IS NULL
        AND call_outcome IS NULL AND expires_at IS NOT NULL)
    OR (kind = 'call_ended' AND conversation_id IS NOT NULL AND author_id IS NOT NULL
        AND server_id IS NULL AND channel_id IS NULL AND membership_id IS NULL
        AND expires_at IS NULL AND call_outcome IN (
            'answered', 'rejected', 'cancelled', 'no_answer', 'disconnected',
            'transport_unavailable'))
);
