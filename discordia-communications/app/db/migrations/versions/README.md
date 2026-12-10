# MongoDB migrations

Add one module per change using names such as `v0001_message_indexes.py`.
Each module must export a unique string `VERSION`, a `DESCRIPTION`, and an
asynchronous `upgrade(database)` function. Operations must be idempotent because
MongoDB does not provide cross-collection transactional DDL.

No business collection or index is defined during service initialization.
