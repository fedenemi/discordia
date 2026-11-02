CREATE TABLE notification_mutes (
    membership_id uuid NOT NULL,
    server_id uuid NOT NULL,
    scope_type varchar(7) NOT NULL,
    scope_id uuid NOT NULL,
    CONSTRAINT pk_notification_mutes PRIMARY KEY (membership_id, scope_type, scope_id),
    CONSTRAINT ck_notification_mutes_scope CHECK (
        scope_type IN ('server', 'channel') AND (scope_type <> 'server' OR scope_id = server_id)
    ),
    CONSTRAINT fk_notification_mutes_membership FOREIGN KEY (membership_id, server_id)
        REFERENCES membership_read_scopes (membership_id, server_id) ON DELETE CASCADE
);
CREATE INDEX ix_notification_mutes_channel ON notification_mutes (server_id, scope_id)
    WHERE scope_type = 'channel';
DO $$
DECLARE runtime_role text := '${runtime_role}';
BEGIN
    IF runtime_role IS NULL OR runtime_role = '' THEN
        RAISE EXCEPTION 'runtime_role Flyway placeholder is required';
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, DELETE ON TABLE public.notification_mutes TO %I', runtime_role);
END $$;
