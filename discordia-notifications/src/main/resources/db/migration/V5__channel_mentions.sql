CREATE TABLE channel_mentions (
    membership_id uuid NOT NULL,
    server_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    mention_sequence bigint NOT NULL CHECK (mention_sequence > 0),
    CONSTRAINT pk_channel_mentions PRIMARY KEY (membership_id, channel_id),
    CONSTRAINT fk_channel_mentions_membership FOREIGN KEY (membership_id, server_id)
        REFERENCES membership_read_scopes (membership_id, server_id) ON DELETE CASCADE,
    CONSTRAINT fk_channel_mentions_channel FOREIGN KEY (channel_id, server_id)
        REFERENCES channel_activity (channel_id, server_id)
);
CREATE INDEX ix_channel_mentions_cleanup ON channel_mentions (server_id, channel_id, membership_id);
DO $$
DECLARE runtime_role text := '${runtime_role}';
BEGIN
    IF runtime_role IS NULL OR runtime_role = '' THEN
        RAISE EXCEPTION 'runtime_role Flyway placeholder is required';
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.channel_mentions TO %I', runtime_role);
END $$;
