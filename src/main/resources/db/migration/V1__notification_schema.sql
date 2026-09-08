CREATE TABLE channel_activity (
    channel_id uuid NOT NULL,
    server_id uuid NOT NULL,
    latest_message_sequence bigint NOT NULL DEFAULT 0,
    latest_message_at timestamptz,
    is_deleted boolean NOT NULL DEFAULT false,
    deleted_at timestamptz,
    deletion_event_id uuid,
    CONSTRAINT pk_channel_activity PRIMARY KEY (channel_id),
    CONSTRAINT uq_channel_activity_channel_server UNIQUE (channel_id, server_id),
    CONSTRAINT ck_channel_activity_sequence_nonnegative
        CHECK (latest_message_sequence >= 0),
    CONSTRAINT ck_channel_activity_deletion_state
        CHECK (
            (NOT is_deleted AND deleted_at IS NULL AND deletion_event_id IS NULL)
            OR (is_deleted AND deleted_at IS NOT NULL AND deletion_event_id IS NOT NULL)
        )
);

CREATE TABLE membership_read_scopes (
    membership_id uuid NOT NULL,
    server_id uuid NOT NULL,
    user_id uuid NOT NULL,
    access_version bigint NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    changed_at timestamptz NOT NULL,
    removed_at timestamptz,
    CONSTRAINT pk_membership_read_scopes PRIMARY KEY (membership_id),
    CONSTRAINT uq_membership_read_scopes_membership_server
        UNIQUE (membership_id, server_id),
    CONSTRAINT ck_membership_read_scopes_access_version_positive
        CHECK (access_version > 0),
    CONSTRAINT ck_membership_read_scopes_lifecycle
        CHECK (
            (is_active AND removed_at IS NULL)
            OR (NOT is_active AND removed_at IS NOT NULL)
        )
);

CREATE TABLE channel_reads (
    membership_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    server_id uuid NOT NULL,
    read_sequence bigint NOT NULL DEFAULT 0,
    read_at timestamptz NOT NULL,
    CONSTRAINT pk_channel_reads PRIMARY KEY (membership_id, channel_id),
    CONSTRAINT ck_channel_reads_sequence_nonnegative
        CHECK (read_sequence >= 0),
    CONSTRAINT fk_channel_reads_membership_server
        FOREIGN KEY (membership_id, server_id)
        REFERENCES membership_read_scopes (membership_id, server_id)
        ON DELETE RESTRICT,
    CONSTRAINT fk_channel_reads_activity_server
        FOREIGN KEY (channel_id, server_id)
        REFERENCES channel_activity (channel_id, server_id)
        ON DELETE RESTRICT
);

CREATE TABLE recovery_email_jobs (
    source_event_id uuid NOT NULL,
    reset_id uuid NOT NULL,
    user_id uuid NOT NULL,
    envelope_fingerprint bytea NOT NULL,
    protected_payload bytea,
    encryption_key_id varchar(128),
    expires_at timestamptz NOT NULL,
    status varchar(32) NOT NULL DEFAULT 'pending',
    attempt_count smallint NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL,
    lease_id uuid,
    lease_expires_at timestamptz,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_recovery_email_jobs PRIMARY KEY (source_event_id),
    CONSTRAINT uq_recovery_email_jobs_reset UNIQUE (reset_id),
    CONSTRAINT ck_recovery_email_jobs_fingerprint_length
        CHECK (octet_length(envelope_fingerprint) = 32),
    CONSTRAINT ck_recovery_email_jobs_status
        CHECK (status IN ('pending', 'sending', 'sent', 'expired', 'failed')),
    CONSTRAINT ck_recovery_email_jobs_attempt_count
        CHECK (attempt_count BETWEEN 0 AND 5),
    CONSTRAINT ck_recovery_email_jobs_payload_key_pair
        CHECK ((protected_payload IS NULL) = (encryption_key_id IS NULL)),
    CONSTRAINT ck_recovery_email_jobs_lease_pair
        CHECK ((lease_id IS NULL) = (lease_expires_at IS NULL)),
    CONSTRAINT ck_recovery_email_jobs_lease_state
        CHECK (
            (status = 'sending' AND lease_id IS NOT NULL AND lease_expires_at IS NOT NULL)
            OR (status <> 'sending' AND lease_id IS NULL AND lease_expires_at IS NULL)
        ),
    CONSTRAINT ck_recovery_email_jobs_terminal_payload_erased
        CHECK (
            status NOT IN ('sent', 'expired', 'failed')
            OR (protected_payload IS NULL AND encryption_key_id IS NULL)
        )
);

CREATE TABLE email_delivery_attempts (
    attempt_id uuid NOT NULL,
    job_id uuid NOT NULL,
    attempt_number smallint NOT NULL,
    status varchar(32) NOT NULL,
    started_at timestamptz NOT NULL,
    completed_at timestamptz,
    outcome_code varchar(64),
    CONSTRAINT pk_email_delivery_attempts PRIMARY KEY (attempt_id),
    CONSTRAINT uq_email_delivery_attempts_job_attempt
        UNIQUE (job_id, attempt_number),
    CONSTRAINT ck_email_delivery_attempts_number
        CHECK (attempt_number BETWEEN 1 AND 5),
    CONSTRAINT ck_email_delivery_attempts_status
        CHECK (status IN ('started', 'sent', 'transient_failure', 'permanent_failure', 'unknown')),
    CONSTRAINT ck_email_delivery_attempts_completion
        CHECK (
            (status = 'started' AND completed_at IS NULL)
            OR (status <> 'started' AND completed_at IS NOT NULL)
        ),
    CONSTRAINT fk_email_delivery_attempts_job
        FOREIGN KEY (job_id)
        REFERENCES recovery_email_jobs (source_event_id)
        ON DELETE CASCADE
);

CREATE TABLE channel_deletion_acks (
    event_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    server_id uuid NOT NULL,
    publication_status varchar(32) NOT NULL DEFAULT 'pending',
    received_at timestamptz NOT NULL,
    published_at timestamptz,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_channel_deletion_acks PRIMARY KEY (event_id),
    CONSTRAINT uq_channel_deletion_acks_channel_server
        UNIQUE (channel_id, server_id),
    CONSTRAINT ck_channel_deletion_acks_status
        CHECK (publication_status IN ('pending', 'published', 'failed')),
    CONSTRAINT ck_channel_deletion_acks_publication_time
        CHECK (
            (publication_status = 'published' AND published_at IS NOT NULL)
            OR (publication_status <> 'published' AND published_at IS NULL)
        ),
    CONSTRAINT fk_channel_deletion_acks_activity_server
        FOREIGN KEY (channel_id, server_id)
        REFERENCES channel_activity (channel_id, server_id)
        ON DELETE RESTRICT
);

CREATE INDEX ix_channel_activity_cleanup
    ON channel_activity (deleted_at)
    WHERE is_deleted;

CREATE INDEX ix_membership_read_scopes_active_user
    ON membership_read_scopes (user_id, server_id)
    WHERE is_active;

CREATE INDEX ix_membership_read_scopes_removed_cleanup
    ON membership_read_scopes (server_id, removed_at)
    WHERE NOT is_active;

CREATE INDEX ix_channel_reads_channel_cleanup
    ON channel_reads (channel_id, membership_id);

CREATE INDEX ix_recovery_email_jobs_due
    ON recovery_email_jobs (next_attempt_at, created_at)
    WHERE status = 'pending';

CREATE INDEX ix_recovery_email_jobs_abandoned_leases
    ON recovery_email_jobs (lease_expires_at)
    WHERE status = 'sending';

CREATE INDEX ix_recovery_email_jobs_expiry
    ON recovery_email_jobs (expires_at)
    WHERE status IN ('pending', 'sending');

CREATE INDEX ix_recovery_email_jobs_retention
    ON recovery_email_jobs (expires_at)
    WHERE status IN ('sent', 'expired', 'failed');

CREATE INDEX ix_channel_deletion_acks_publication
    ON channel_deletion_acks (publication_status, updated_at);

DO $$
DECLARE
    runtime_role text := '${runtime_role}';
BEGIN
    IF runtime_role IS NULL OR runtime_role = '' THEN
        RAISE EXCEPTION 'runtime_role Flyway placeholder is required';
    END IF;

    EXECUTE format(
        'REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM %I',
        runtime_role
    );
    EXECUTE format(
        'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I, public.%I, public.%I, public.%I, public.%I, public.%I TO %I',
        'channel_activity',
        'membership_read_scopes',
        'channel_reads',
        'recovery_email_jobs',
        'email_delivery_attempts',
        'channel_deletion_acks',
        runtime_role
    );
    EXECUTE format(
        'GRANT SELECT ON TABLE public.flyway_schema_history TO %I',
        runtime_role
    );
END $$;
