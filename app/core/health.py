"""Expose process liveness and bounded PostgreSQL readiness checks."""

import asyncio

import asyncpg
from fastapi import APIRouter, Request, status
from fastapi.responses import JSONResponse

from app.core.config import Settings

router = APIRouter(tags=["health"])

EXPECTED_DATABASE_REVISION = "0022_outbox_notify"

SCHEMA_READINESS_QUERY = r"""
    SELECT
        (SELECT count(*) = 1 AND min(version_num) = $1
         FROM alembic_version) AS revision_ready,
        to_regclass('public.forbidden_words') IS NOT NULL
        AND EXISTS (SELECT 1 FROM pg_attribute a
            JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
            WHERE a.attrelid = to_regclass('public.servers')
            AND a.attname = 'forbidden_words_version' AND a.atttypid = 'bigint'::regtype
            AND a.attnotnull AND NOT a.attisdropped
            AND pg_get_expr(d.adbin, d.adrelid) IN ('1', '''1''::bigint'))
        AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.servers')
            AND conname = 'ck_servers_forbidden_words_version' AND convalidated
            AND pg_get_constraintdef(oid) = 'CHECK ((forbidden_words_version > 0))')
        AND EXISTS (SELECT 1 FROM pg_constraint
            WHERE conrelid = to_regclass('public.forbidden_words')
            AND contype = 'p' AND convalidated
            AND pg_get_constraintdef(oid) = 'PRIMARY KEY (server_id, word)')
        AND (SELECT count(*) = 2 FROM pg_attribute
            WHERE attrelid = to_regclass('public.forbidden_words') AND NOT attisdropped
            AND attnotnull AND ((attname = 'server_id' AND atttypid = 'uuid'::regtype)
            OR (attname = 'word' AND atttypid = 'varchar'::regtype AND atttypmod = 68)))
        AND EXISTS (SELECT 1 FROM pg_constraint
            WHERE conrelid = to_regclass('public.forbidden_words')
            AND contype = 'f' AND convalidated
            AND pg_get_constraintdef(oid) =
                'FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT')
        AND to_regclass('public.servers') IS NOT NULL
        AND to_regclass('public.memberships') IS NOT NULL
        AND to_regclass('public.invitations') IS NOT NULL
        AND to_regclass('public.categories') IS NOT NULL
        AND to_regclass('public.channels') IS NOT NULL
        AND to_regclass('public.roles') IS NOT NULL
        AND to_regclass('public.role_permissions') IS NOT NULL
        AND to_regclass('public.membership_roles') IS NOT NULL
        AND to_regclass('public.server_bans') IS NOT NULL
        AND to_regclass('public.member_mutes') IS NOT NULL
        AND to_regclass('public.ownership_transfers') IS NOT NULL
        AND to_regclass('public.channel_deletions') IS NOT NULL
        AND to_regclass('public.server_deletions') IS NOT NULL
        AND to_regclass('public.community_outbox') IS NOT NULL
        AND to_regclass('public.server_first_joins') IS NOT NULL
        AND to_regclass('public.server_metrics_state') IS NOT NULL
        AND to_regclass('public.server_membership_days') IS NOT NULL
        AND to_regclass('public.moderation_reports') IS NOT NULL
        AND to_regclass('public.moderation_audit_entries') IS NOT NULL
        AND (SELECT count(*) = 9 FROM pg_attribute
             WHERE attrelid = to_regclass('public.moderation_audit_entries')
               AND NOT attisdropped AND (
                   (attname IN ('id', 'server_id', 'actor_user_id', 'target_user_id')
                    AND atttypid = 'uuid'::regtype AND attnotnull)
                   OR (attname = 'action' AND atttypid = 'varchar'::regtype
                       AND atttypmod = 44 AND attnotnull)
                   OR (attname = 'occurred_at' AND atttypid = 'timestamptz'::regtype
                       AND attnotnull)
                   OR (attname IN ('channel_id', 'message_id', 'source_event_id')
                       AND atttypid = 'uuid'::regtype AND NOT attnotnull)
               ))
        AND EXISTS (
            SELECT 1 FROM pg_index
            WHERE indexrelid = to_regclass(
                'public.ix_moderation_audit_entries_server_occurred_at_id'
            )
              AND indisvalid AND NOT indisunique
              AND pg_get_indexdef(indexrelid) LIKE
                  '% USING btree (server_id, occurred_at, id)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = to_regclass('public.moderation_audit_entries')
              AND conname = 'ck_moderation_audit_entries_source_shape'
              AND contype = 'c' AND convalidated
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = to_regclass('public.moderation_audit_entries')
              AND conname = 'uq_moderation_audit_entries_source_event_id'
              AND contype = 'u' AND convalidated
        )
        AND (SELECT count(*) = 3 FROM pg_attribute
             WHERE attrelid = to_regclass('public.server_membership_days')
               AND NOT attisdropped AND attnotnull AND (
                   (attname = 'server_id' AND atttypid = 'uuid'::regtype)
                   OR (attname = 'day' AND atttypid = 'date'::regtype)
                   OR (attname = 'member_count' AND atttypid = 'bigint'::regtype)
               ))
        AND EXISTS (
            SELECT 1 FROM pg_attribute
            WHERE attrelid = to_regclass('public.server_metrics_state')
              AND attname = 'membership_started_at' AND NOT attisdropped
              AND atttypid = 'timestamptz'::regtype AND attnotnull
        )
        AND EXISTS (
            SELECT 1 FROM pg_index
            WHERE indrelid = to_regclass('public.server_membership_days')
              AND indisprimary AND indisunique AND indisvalid
              AND pg_get_indexdef(indexrelid) LIKE '% USING btree (server_id, day)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = to_regclass('public.server_membership_days')
              AND conname = 'ck_server_membership_days_nonnegative'
              AND contype = 'c' AND convalidated
              AND pg_get_constraintdef(oid) = 'CHECK ((member_count >= 0))'
        )
        AND EXISTS (
            SELECT 1 FROM pg_index
            WHERE indexrelid = to_regclass('public.ix_server_first_joins_server_joined')
              AND indisvalid AND NOT indisunique
              AND pg_get_indexdef(indexrelid) LIKE
                '% USING btree (server_id, joined_at)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_index
            WHERE indrelid = to_regclass('public.server_first_joins')
              AND indisprimary AND indisunique AND indisvalid
              AND pg_get_indexdef(indexrelid) LIKE
                '% USING btree (server_id, user_id)'
        ) AS schema_ready,
        EXISTS (
            SELECT 1
            FROM pg_class
            WHERE oid = to_regclass('public.ix_channels_server_text_created_at_id')
              AND relkind = 'i'
        ) AS visibility_index_ready,
        EXISTS (
            SELECT 1
            FROM pg_constraint
            WHERE conname = 'uq_categories_server_id_name'
        ) AS category_name_unique_ready,
        EXISTS (
            SELECT 1
            FROM pg_class
            WHERE oid = to_regclass(
                'public.ix_member_mutes_server_membership_expires_at'
            )
              AND relkind = 'i'
        ) AS member_mutes_index_ready,
        (SELECT count(*) = 2
         FROM pg_constraint
         WHERE conname IN (
             'uq_categories_server_id_position',
             'uq_channels_server_id_category_id_position'
         )) AS ordering_constraints_ready,
        (SELECT count(*) = 2
         FROM pg_attribute a
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
         WHERE a.attrelid = to_regclass('public.servers') AND NOT a.attisdropped
           AND (
               (a.attname = 'banner_url' AND a.atttypid = 'text'::regtype
                AND NOT a.attnotnull
                AND COALESCE(pg_get_expr(d.adbin, d.adrelid), 'NULL::text') = 'NULL::text')
               OR
               (a.attname = 'settings_version' AND a.atttypid = 'bigint'::regtype
                AND a.attnotnull AND pg_get_expr(d.adbin, d.adrelid) = '1')
           )) AS settings_columns_ready,
        EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = to_regclass('public.servers')
              AND conname = 'ck_servers_settings_version'
              AND contype = 'c' AND convalidated
              AND pg_get_expr(conbin, conrelid) = '(settings_version > 0)'
        ) AS settings_version_ready,
        EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = to_regclass('public.community_outbox')
              AND conname = 'ck_community_outbox_event_type'
              AND contype = 'c' AND convalidated
              AND regexp_replace(pg_get_expr(conbin, conrelid), '\s', '', 'g') =
                  regexp_replace($$((event_type)::text = ANY ((ARRAY[
                      'servers.membership_changed.v1'::character varying,
                      'servers.permissions_changed.v1'::character varying,
                      'servers.channel_deleted.v1'::character varying,
                      'servers.access_changed.v1'::character varying,
                      'servers.server_deleted.v1'::character varying,
                      'servers.settings_changed.v1'::character varying,
                      'servers.live_dispatch.v1'::character varying
                  ])::text[]))$$, '\s', '', 'g')
        ) AS settings_events_ready,
        EXISTS (
            SELECT 1 FROM pg_attribute a
            JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
            WHERE a.attrelid = to_regclass('public.servers') AND NOT a.attisdropped
              AND a.attname = 'live_seq' AND a.atttypid = 'bigint'::regtype
              AND a.attnotnull AND pg_get_expr(d.adbin, d.adrelid) = '1'
        ) AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = to_regclass('public.servers')
              AND conname = 'ck_servers_live_seq'
              AND contype = 'c' AND convalidated
              AND pg_get_expr(conbin, conrelid) = '(live_seq > 0)'
        ) AS live_seq_ready,
        EXISTS (
            SELECT 1 FROM pg_trigger
            WHERE tgrelid = to_regclass('public.community_outbox')
              AND tgname = 'community_outbox_notify' AND NOT tgisinternal AND tgenabled = 'O'
        ) AS outbox_notify_ready,
        EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = to_regclass('public.role_permissions')
              AND conname = 'ck_role_permissions_permission'
              AND contype = 'c' AND convalidated
              AND regexp_replace(pg_get_expr(conbin, conrelid), '\s', '', 'g') =
                  regexp_replace($$((permission)::text = ANY ((ARRAY[
                      'view_channels'::character varying,
                      'send_messages'::character varying,
                      'connect_voice'::character varying,
                      'speak'::character varying,
                      'create_invites'::character varying,
                      'manage_channels'::character varying,
                      'manage_roles'::character varying,
                      'ban_members'::character varying,
                      'manage_messages'::character varying,
                      'administrator'::character varying,
                      'add_reactions'::character varying,
                      'mention_everyone'::character varying,
                      'manage_emojis'::character varying
                  ])::text[]))$$, '\s', '', 'g')
        ) AS role_permissions_ready,
        (SELECT count(*) = 4 FROM pg_constraint
         WHERE conrelid = to_regclass('public.custom_emojis') AND convalidated
           AND pg_get_constraintdef(oid) IN (
               'PRIMARY KEY (id)',
               'UNIQUE (server_id, name)',
               'FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT',
               'CHECK (((name)::text ~ ''^[A-Za-z0-9_]{2,32}$''::text))'
           )) AS custom_emojis_constraints_ready,
        (SELECT count(*) = 5 FROM pg_attribute
         WHERE attrelid = to_regclass('public.custom_emojis') AND NOT attisdropped
           AND attnotnull
           AND ((attname IN ('id', 'server_id', 'created_by') AND atttypid = 'uuid'::regtype)
                OR (attname = 'name' AND atttypid = 'varchar'::regtype AND atttypmod = 36)
                OR (attname = 'image_url' AND atttypid = 'text'::regtype))
        ) AS custom_emojis_columns_ready,
        true
        AND to_regclass('public.channel_role_overrides') IS NOT NULL
        AND EXISTS (
            SELECT 1 FROM pg_attribute a
            JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
            WHERE a.attrelid = to_regclass('public.channels') AND NOT a.attisdropped
              AND a.attname = 'permissions_version' AND a.atttypid = 'bigint'::regtype
              AND a.attnotnull AND pg_get_expr(d.adbin, d.adrelid) = '1'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = to_regclass('public.channels')
              AND conname = 'ck_channels_permissions_version' AND contype = 'c' AND convalidated
              AND pg_get_expr(conbin, conrelid) = '(permissions_version > 0)'
        )
        AND (SELECT count(*) = 4 FROM pg_constraint
             WHERE conrelid = to_regclass('public.channel_role_overrides') AND convalidated
               AND pg_get_constraintdef(oid) IN (
                   'PRIMARY KEY (server_id, channel_id, role_id, permission)',
                   'FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT',
                   'FOREIGN KEY (server_id, channel_id) ' ||
                   'REFERENCES channels(server_id, id) ON DELETE CASCADE',
                   'FOREIGN KEY (server_id, role_id) ' ||
                   'REFERENCES roles(server_id, id) ON DELETE CASCADE'
               ))
        AND (SELECT count(*) = 5 FROM pg_attribute
             WHERE attrelid = to_regclass('public.channel_role_overrides')
               AND NOT attisdropped AND attnotnull
               AND ((attname IN ('server_id', 'channel_id', 'role_id')
                     AND atttypid = 'uuid'::regtype)
                    OR (attname = 'permission' AND atttypid = 'varchar'::regtype AND atttypmod = 36)
                    OR (attname = 'effect' AND atttypid = 'varchar'::regtype AND atttypmod = 9)))
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = to_regclass('public.channel_role_overrides')
              AND conname = 'ck_channel_role_overrides_permission'
              AND contype = 'c' AND convalidated
              AND regexp_replace(pg_get_expr(conbin, conrelid), '\s', '', 'g') =
                  regexp_replace($$((permission)::text = ANY ((ARRAY[
                      'view_channels'::character varying, 'send_messages'::character varying,
                      'manage_messages'::character varying, 'add_reactions'::character varying,
                      'connect_voice'::character varying, 'speak'::character varying
                  ])::text[]))$$, '\s', '', 'g')
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = to_regclass('public.channel_role_overrides')
              AND conname = 'ck_channel_role_overrides_effect' AND contype = 'c' AND convalidated
              AND regexp_replace(pg_get_expr(conbin, conrelid), '\s', '', 'g') =
                  regexp_replace($$((effect)::text = ANY ((ARRAY[
                      'allow'::character varying, 'deny'::character varying
                  ])::text[]))$$, '\s', '', 'g')
        )
        AND EXISTS (
            SELECT 1 FROM pg_index
            WHERE indexrelid = to_regclass('public.ix_channel_role_overrides_server_role_channel')
              AND indisvalid AND indrelid = to_regclass('public.channel_role_overrides')
              AND pg_get_indexdef(indexrelid) LIKE '%(server_id, role_id, channel_id)'
        ) AS channel_overrides_ready,
        (SELECT count(*) = 3 FROM pg_index
         WHERE indexrelid IN (
             to_regclass('public.uq_moderation_reports_pending_user'),
             to_regclass('public.uq_moderation_reports_pending_message'),
             to_regclass('public.ix_moderation_reports_server_status_created_at_id')
         ) AND indisvalid) AS moderation_report_indexes_ready,
        EXISTS (
            SELECT 1 FROM pg_index
            WHERE indexrelid = to_regclass('public.ix_moderation_reports_target_created_at_id')
              AND indisvalid AND NOT indisunique
              AND pg_get_indexdef(indexrelid) LIKE
                  '% USING btree (target_user_id, created_at, id)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_index
            WHERE indexrelid = to_regclass(
                'public.ix_moderation_audit_entries_target_occurred_at_id'
            )
              AND indisvalid AND NOT indisunique
              AND pg_get_indexdef(indexrelid) LIKE
                  '% USING btree (target_user_id, occurred_at, id)'
        ) AS investigation_indexes_ready,
        (SELECT count(*) = 5 FROM pg_constraint
         WHERE conrelid = to_regclass('public.moderation_reports')
           AND conname IN (
               'ck_moderation_reports_different_users',
               'ck_moderation_reports_reason_normalized',
               'ck_moderation_reports_target_shape',
               'ck_moderation_reports_resolution_state',
               'ck_moderation_reports_resolution_time'
           ) AND contype = 'c' AND convalidated) AS moderation_report_checks_ready
    """


async def _database_is_ready(request: Request) -> bool:
    """Check the migration and required schema on a disposable bounded connection.

    A revision stamp alone cannot prove compatible columns or validated checks.
    Catalog checks keep forged or partially provisioned settings schemas and
    missing, unvalidated, or incompatible role-permission checks unready.
    Coverage is queried only after catalogs prove its table exists.
    Dependency failures become a safe 503; terminating the probe connection in
    every path also bounds cleanup when PostgreSQL is unresponsive.
    """
    settings: Settings = request.app.state.settings
    timeout = settings.health.readiness_timeout_seconds
    database = settings.database
    connection: asyncpg.Connection | None = None

    try:
        async with asyncio.timeout(timeout):
            connection = await asyncpg.connect(
                host=database.host,
                port=database.port,
                database=database.name,
                user=database.user,
                password=database.password.get_secret_value(),
                timeout=min(database.connect_timeout_seconds, timeout),
                command_timeout=timeout,
                server_settings={"statement_timeout": str(max(1, int(timeout * 1000)))},
            )
            result = await connection.fetchrow(SCHEMA_READINESS_QUERY, EXPECTED_DATABASE_REVISION)
            if result is None or not all(result):
                return False
            return bool(
                await connection.fetchval(
                    "SELECT EXISTS (SELECT 1 FROM server_metrics_state "
                    "WHERE id = 1 AND membership_started_at IS NOT NULL)"
                )
            )
    except Exception:
        # Readiness intentionally turns dependency failures into a bounded 503.
        return False
    finally:
        if connection is not None:
            # A synchronous abort cannot wait on an unresponsive server and
            # cancels asyncpg's pending command-cancellation task, if present.
            connection.terminate()


@router.get("/livez")
async def livez() -> dict[str, str]:
    """Report process liveness without consulting external dependencies."""
    return {"status": "ok"}


@router.get("/readyz")
async def readyz(request: Request) -> JSONResponse:
    """Report whether PostgreSQL has the exact schema expected by this process."""
    if await _database_is_ready(request):
        return JSONResponse(content={"status": "ok"})

    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={"status": "unavailable"},
    )
