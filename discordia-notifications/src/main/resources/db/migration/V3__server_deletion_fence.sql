CREATE TABLE server_deletions (
    server_id uuid NOT NULL,
    source_event_id uuid NOT NULL,
    access_version bigint NOT NULL,
    requested_by_user_id uuid NOT NULL,
    requested_at timestamptz NOT NULL,
    ack_event_id uuid NOT NULL,
    status varchar(32) NOT NULL DEFAULT 'cleaning',
    completed_at timestamptz,
    published_at timestamptz,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_server_deletions PRIMARY KEY (server_id),
    CONSTRAINT uq_server_deletions_source_event UNIQUE (source_event_id),
    CONSTRAINT uq_server_deletions_ack_event UNIQUE (ack_event_id),
    CONSTRAINT ck_server_deletions_access_version_positive CHECK (access_version > 0),
    CONSTRAINT ck_server_deletions_status
        CHECK (status IN ('cleaning', 'pending', 'published')),
    CONSTRAINT ck_server_deletions_completion_state
        CHECK (
            (status = 'cleaning' AND completed_at IS NULL AND published_at IS NULL)
            OR (status = 'pending' AND completed_at IS NOT NULL AND published_at IS NULL)
            OR (status = 'published' AND completed_at IS NOT NULL AND published_at IS NOT NULL)
        )
);

CREATE INDEX ix_server_deletions_cleanup
    ON server_deletions (requested_at, server_id)
    WHERE status = 'cleaning';

CREATE INDEX ix_server_deletions_publication
    ON server_deletions (updated_at, ack_event_id)
    WHERE status = 'pending';

DO $$
DECLARE
    runtime_role text := '${runtime_role}';
BEGIN
    IF runtime_role IS NULL OR runtime_role = '' THEN
        RAISE EXCEPTION 'runtime_role Flyway placeholder is required';
    END IF;

    EXECUTE format(
        'REVOKE ALL PRIVILEGES ON TABLE public.server_deletions FROM %I',
        runtime_role
    );
    EXECUTE format(
        'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.server_deletions TO %I',
        runtime_role
    );
END $$;
