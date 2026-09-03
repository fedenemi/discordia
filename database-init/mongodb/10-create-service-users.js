const databaseName = process.env.MONGO_INITDB_DATABASE;
const runtimeUser = process.env.APP_MONGODB_USER;
const runtimePassword = process.env.APP_MONGODB_PASSWORD;
const migrationUser = process.env.MIGRATION_MONGODB_USER;
const migrationPassword = process.env.MIGRATION_MONGODB_PASSWORD;

if (!databaseName || !runtimeUser || !runtimePassword || !migrationUser || !migrationPassword) {
  throw new Error("Required MongoDB initialization variables are missing");
}

const serviceDatabase = db.getSiblingDB(databaseName);

function ensureUser(username, password, roles) {
  if (serviceDatabase.getUser(username) === null) {
    serviceDatabase.createUser({ user: username, pwd: password, roles });
    return;
  }

  serviceDatabase.updateUser(username, { pwd: password, roles });
}

ensureUser(runtimeUser, runtimePassword, [{ role: "readWrite", db: databaseName }]);
ensureUser(migrationUser, migrationPassword, [
  { role: "readWrite", db: databaseName },
  { role: "dbAdmin", db: databaseName },
]);
