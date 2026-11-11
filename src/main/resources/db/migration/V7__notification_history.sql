CREATE TABLE notification_history (
    user_id uuid NOT NULL,
    membership_id uuid NOT NULL,
    server_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    message_id uuid NOT NULL,
    source_event_id uuid NOT NULL,
    sequence bigint NOT NULL CHECK (sequence > 0),
    occurred_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    CONSTRAINT pk_notification_history PRIMARY KEY (membership_id, message_id),
    CONSTRAINT uq_notification_history_user_message UNIQUE (user_id, message_id),
    CONSTRAINT fk_notification_history_membership FOREIGN KEY (membership_id, server_id)
        REFERENCES membership_read_scopes (membership_id, server_id) ON DELETE CASCADE,
    CONSTRAINT fk_notification_history_channel FOREIGN KEY (channel_id, server_id)
        REFERENCES channel_activity (channel_id, server_id)
);
CREATE INDEX ix_notification_history_user ON notification_history (user_id, occurred_at DESC, message_id DESC);
CREATE INDEX ix_notification_history_channel ON notification_history (server_id, channel_id, membership_id, message_id);
CREATE INDEX ix_notification_history_expiry ON notification_history (expires_at, membership_id, message_id);
DO $$
DECLARE runtime_role text := '${runtime_role}';
BEGIN
    IF runtime_role IS NULL OR runtime_role = '' THEN
        RAISE EXCEPTION 'runtime_role Flyway placeholder is required';
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notification_history TO %I', runtime_role);
END $$;
