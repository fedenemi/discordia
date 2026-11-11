# Revisions

Alembic revisions generated for `discordia-servers` belong in this directory.
The initial community schema is `0001_community_schema`; later revisions are
additive and must leave already-applied revisions unchanged.

The current integrated head is `0018_merge_moderation_audit`. It joins the
independent `0015_moderation_audit` history to `0017_mention_everyone`, which
follows `0016_merge_reports_words`. That earlier merge reconciles the
independent `0015_moderation_reports` and `0015_forbidden_words` histories without
rewriting either applied migration. Report storage is empty on upgrade and refuses
downgrade after retained evidence exists; forbidden-word rollback independently
refuses retained words or an advanced edit revision.
