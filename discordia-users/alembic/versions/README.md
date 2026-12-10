# Revisions

Alembic revisions generated for `discordia-users` belong in this directory.
`0001_identity_schema` is the frozen initial snapshot. Add later model changes as
new forward revisions; do not rewrite the initial schema after it has shipped.

`0003_merge_identity_heads` joins the independently developed federation and
user-block revisions. It changes only Alembic's revision graph; both parent
migrations still run, and existing database rows are untouched by the merge step.

`0004_merge_pin_identity_heads` then joins that integrated head with the independently
developed device-PIN revision. It also changes only the revision graph; all three
capability migrations retain their original ancestry and schema operations.
