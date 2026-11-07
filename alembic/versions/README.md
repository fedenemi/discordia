# Revisions

Alembic revisions generated for `discordia-servers` belong in this directory.
The initial community schema is `0001_community_schema`; later revisions are
additive and must leave already-applied revisions unchanged.

The current feature head is `0015_moderation_reports`, following the no-op
`0014_merge_channel_overrides` reconciliation revision. Its report table is empty
on upgrade and refuses downgrade after any retained moderation report exists.
