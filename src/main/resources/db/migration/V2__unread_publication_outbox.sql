CREATE TABLE unread_publication_outbox (
    change varchar(32) NOT NULL,
    server_id uuid NOT NULL,
    channel_id uuid,
    recipient_user_id uuid,
    membership_id uuid,
    scope_epoch uuid NOT NULL,
    scope_revision bigint NOT NULL,
    publication_id uuid NOT NULL,
    occurred_at timestamptz NOT NULL,
    published_revision bigint NOT NULL DEFAULT 0,
    published_at timestamptz,
    pending_since timestamptz,
    attempt_count bigint NOT NULL DEFAULT 0,
    serialization_failure_count smallint NOT NULL DEFAULT 0,
    next_attempt_at timestamptz,
    dead_lettered_revision bigint,
    dead_letter_checkpoint_seq bigint,
    dead_lettered_at timestamptz,
    CONSTRAINT ck_unread_publication_change_scope CHECK (
        (change = 'channel_activity' AND channel_id IS NOT NULL
            AND recipient_user_id IS NULL AND membership_id IS NULL)
        OR (change = 'channel_read' AND channel_id IS NOT NULL
            AND recipient_user_id IS NOT NULL AND membership_id IS NOT NULL)
        OR (change IN ('mark_all_batch', 'membership') AND channel_id IS NULL
            AND recipient_user_id IS NOT NULL AND membership_id IS NOT NULL)
        OR (change = 'channel_fenced' AND channel_id IS NOT NULL
            AND recipient_user_id IS NULL AND membership_id IS NULL)
    ),
    CONSTRAINT ck_unread_publication_revision_positive CHECK (scope_revision > 0),
    CONSTRAINT ck_unread_publication_confirmed_revision CHECK (
        published_revision BETWEEN 0 AND scope_revision
    ),
    CONSTRAINT ck_unread_publication_published_at CHECK (
        (published_revision = 0 AND published_at IS NULL)
        OR (published_revision > 0 AND published_at IS NOT NULL)
    ),
    CONSTRAINT ck_unread_publication_retry_count CHECK (attempt_count >= 0),
    CONSTRAINT ck_unread_publication_serialization_failures CHECK (
        serialization_failure_count BETWEEN 0 AND 5
    ),
    CONSTRAINT ck_unread_publication_pending_state CHECK (
        (
            scope_revision > GREATEST(published_revision, COALESCE(dead_lettered_revision, 0))
            AND pending_since IS NOT NULL
            AND next_attempt_at IS NOT NULL
        )
        OR (
            scope_revision <= GREATEST(published_revision, COALESCE(dead_lettered_revision, 0))
            AND pending_since IS NULL
            AND next_attempt_at IS NULL
        )
    ),
    CONSTRAINT ck_unread_publication_dead_letter_state CHECK (
        (
            dead_lettered_revision IS NULL
            AND dead_letter_checkpoint_seq IS NULL
            AND dead_lettered_at IS NULL
        )
        OR (
            dead_lettered_revision IS NOT NULL
            AND dead_letter_checkpoint_seq IS NOT NULL
            AND dead_lettered_at IS NOT NULL
            AND dead_lettered_revision BETWEEN 1 AND scope_revision
            AND dead_letter_checkpoint_seq > 0
        )
    ),
    CONSTRAINT uq_unread_publication_logical_scope
        UNIQUE NULLS NOT DISTINCT (
            change, server_id, channel_id, recipient_user_id, membership_id
        )
);

CREATE INDEX ix_unread_publication_pending
    ON unread_publication_outbox (next_attempt_at, pending_since, change, server_id)
    WHERE scope_revision > GREATEST(published_revision, COALESCE(dead_lettered_revision, 0));

CREATE INDEX ix_unread_publication_retention
    ON unread_publication_outbox (COALESCE(dead_lettered_at, published_at, occurred_at), change, server_id)
    WHERE scope_revision <= GREATEST(published_revision, COALESCE(dead_lettered_revision, 0));

DO $$
DECLARE
    runtime_role text := '${runtime_role}';
BEGIN
    IF runtime_role IS NULL OR runtime_role = '' THEN
        RAISE EXCEPTION 'runtime_role Flyway placeholder is required';
    END IF;

    EXECUTE format(
        'REVOKE ALL PRIVILEGES ON TABLE public.unread_publication_outbox FROM %I',
        runtime_role
    );
    EXECUTE format(
        'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.unread_publication_outbox TO %I',
        runtime_role
    );
END $$;
