CREATE TABLE notification_preferences (
    membership_id uuid NOT NULL,
    server_id uuid NOT NULL,
    scope_type varchar(7) NOT NULL,
    scope_id uuid NOT NULL,
    mode varchar(8) NOT NULL,
    CONSTRAINT pk_notification_preferences PRIMARY KEY (membership_id, scope_type, scope_id),
    CONSTRAINT ck_notification_preferences_scope CHECK (
        scope_type IN ('server', 'channel') AND (scope_type <> 'server' OR scope_id = server_id)
    ),
    CONSTRAINT ck_notification_preferences_mode CHECK (mode IN ('all', 'mentions', 'none')),
    CONSTRAINT fk_notification_preferences_membership FOREIGN KEY (membership_id, server_id)
        REFERENCES membership_read_scopes (membership_id, server_id) ON DELETE CASCADE
);
CREATE INDEX ix_notification_preferences_channel ON notification_preferences (server_id, scope_id)
    WHERE scope_type = 'channel';
CREATE INDEX ix_notification_preferences_server ON notification_preferences (server_id, membership_id);
DO $$
DECLARE runtime_role text := '${runtime_role}';
BEGIN
    IF runtime_role IS NULL OR runtime_role = '' THEN
        RAISE EXCEPTION 'runtime_role Flyway placeholder is required';
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notification_preferences TO %I', runtime_role);
END $$;
