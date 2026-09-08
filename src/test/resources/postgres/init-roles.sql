CREATE ROLE discordia_notifications_test_migration
    LOGIN PASSWORD 'migration-password'
    NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE discordia_notifications_test_app
    LOGIN PASSWORD 'runtime-password'
    NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE TEMPORARY ON DATABASE discordia_notifications_test
    FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE discordia_notifications_test
    TO discordia_notifications_test_migration;
GRANT CONNECT ON DATABASE discordia_notifications_test
    TO discordia_notifications_test_app;
GRANT ALL PRIVILEGES ON SCHEMA public
    TO discordia_notifications_test_migration;
GRANT USAGE ON SCHEMA public
    TO discordia_notifications_test_app;

ALTER DEFAULT PRIVILEGES FOR ROLE discordia_notifications_test_migration
    IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES
    TO discordia_notifications_test_app;
ALTER DEFAULT PRIVILEGES FOR ROLE discordia_notifications_test_migration
    IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES
    TO discordia_notifications_test_app;
