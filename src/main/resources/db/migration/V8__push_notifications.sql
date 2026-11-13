CREATE TABLE push_settings (
    user_id uuid NOT NULL,
    push_enabled boolean NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_push_settings PRIMARY KEY (user_id)
);
CREATE TABLE push_devices (
    installation_id uuid NOT NULL,
    user_id uuid NOT NULL,
    session_id uuid NOT NULL,
    platform varchar(7) NOT NULL,
    token varchar(4096) NOT NULL,
    registered_at timestamptz NOT NULL,
    CONSTRAINT pk_push_devices PRIMARY KEY (installation_id),
    CONSTRAINT uq_push_devices_token UNIQUE (token),
    CONSTRAINT uq_push_devices_installation_user UNIQUE (installation_id, user_id),
    CONSTRAINT ck_push_devices_platform CHECK (platform IN ('android', 'web'))
);
CREATE INDEX ix_push_devices_user ON push_devices (user_id, registered_at, installation_id);
CREATE INDEX ix_push_devices_session ON push_devices (session_id);
CREATE TABLE push_deliveries (
    installation_id uuid NOT NULL,
    message_id uuid NOT NULL,
    user_id uuid NOT NULL,
    kind varchar(14) NOT NULL,
    server_id uuid,
    channel_id uuid,
    membership_id uuid,
    conversation_id uuid,
    author_id uuid,
    occurred_at timestamptz NOT NULL,
    attempt_count integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL,
    CONSTRAINT pk_push_deliveries PRIMARY KEY (installation_id, message_id),
    CONSTRAINT fk_push_deliveries_device FOREIGN KEY (installation_id, user_id)
        REFERENCES push_devices (installation_id, user_id) ON DELETE CASCADE,
    CONSTRAINT fk_push_deliveries_membership FOREIGN KEY (membership_id, server_id)
        REFERENCES membership_read_scopes (membership_id, server_id) ON DELETE CASCADE,
    CONSTRAINT ck_push_deliveries_kind CHECK (
        (kind = 'mention' AND server_id IS NOT NULL AND channel_id IS NOT NULL
            AND membership_id IS NOT NULL AND conversation_id IS NULL AND author_id IS NULL)
        OR (kind = 'direct_message' AND conversation_id IS NOT NULL AND author_id IS NOT NULL
            AND server_id IS NULL AND channel_id IS NULL AND membership_id IS NULL)
    ),
    CONSTRAINT ck_push_deliveries_attempts CHECK (attempt_count BETWEEN 0 AND 4)
);
CREATE INDEX ix_push_deliveries_due ON push_deliveries (next_attempt_at, installation_id, message_id);
CREATE INDEX ix_push_deliveries_user ON push_deliveries (user_id);
CREATE INDEX ix_push_deliveries_membership ON push_deliveries (membership_id, server_id)
    WHERE membership_id IS NOT NULL;
CREATE INDEX ix_push_deliveries_channel ON push_deliveries (server_id, channel_id, installation_id, message_id)
    WHERE kind = 'mention';
DO $$
DECLARE runtime_role text := '${runtime_role}';
BEGIN
    IF runtime_role IS NULL OR runtime_role = '' THEN
        RAISE EXCEPTION 'runtime_role Flyway placeholder is required';
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE public.push_settings TO %I', runtime_role);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_devices TO %I', runtime_role);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_deliveries TO %I', runtime_role);
END $$;
