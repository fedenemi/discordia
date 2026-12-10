const databaseName = process.env.MONGO_INITDB_DATABASE;
const adminUser = process.env.MONGO_INITDB_ROOT_USERNAME;
const runtimeRole = process.env.APP_MONGODB_ROLE;
const runtimeUser = process.env.APP_MONGODB_USER;
const runtimePassword = process.env.APP_MONGODB_PASSWORD;
const migrationUser = process.env.MIGRATION_MONGODB_USER;
const migrationPassword = process.env.MIGRATION_MONGODB_PASSWORD;
const existingUsersAuthenticated = process.env.MONGODB_EXISTING_USERS_AUTHENTICATED;

const requiredValues = {
  databaseName,
  adminUser,
  runtimeRole,
  runtimeUser,
  runtimePassword,
  migrationUser,
  migrationPassword,
  existingUsersAuthenticated,
};

for (const [name, value] of Object.entries(requiredValues)) {
  if (!value) {
    throw new Error(`Required MongoDB bootstrap variable is missing: ${name}`);
  }
}

if (existingUsersAuthenticated !== "true") {
  throw new Error("Existing MongoDB service users must be authenticated before reconciliation");
}

if (new Set([adminUser, runtimeUser, migrationUser]).size !== 3) {
  throw new Error("Administrator, migration, and runtime MongoDB users must be distinct");
}

const serviceDatabase = db.getSiblingDB(databaseName);
const legacyBusinessCollections = ["channel_streams", "message_outbox", "messages"];
const businessCollections = [...legacyBusinessCollections, "server_streams"];
const businessPrivileges = (collections) =>
  collections.map((collection) => ({
    resource: { db: databaseName, collection },
    actions: ["find", "insert", "remove", "update"],
  }));
const migrationHistoryPrivilege = {
  resource: { db: databaseName, collection: "_schema_migrations" },
  actions: ["find"],
};
const readinessPrivilege = {
  resource: { db: databaseName, collection: "" },
  actions: ["listCollections"],
};
const oldestRuntimePrivileges = [
  ...businessPrivileges(legacyBusinessCollections),
  migrationHistoryPrivilege,
];
const previousRuntimePrivileges = [...oldestRuntimePrivileges, readinessPrivilege];
const serverRuntimePrivileges = [
  ...businessPrivileges(businessCollections),
  migrationHistoryPrivilege,
  readinessPrivilege,
];
// Aggregate history is not removable by a runtime process or a scoped purge.
const globalRuntimePrivileges = [
  ...serverRuntimePrivileges,
  {
    resource: { db: databaseName, collection: "usage_metric_days" },
    actions: ["find", "insert", "update"],
  },
  {
    resource: { db: databaseName, collection: "usage_metrics_state" },
    actions: ["find"],
  },
];

const scopedMetricRuntimePrivileges = [
  ...globalRuntimePrivileges,
  ...businessPrivileges(["server_metric_days", "server_activity_days"]),
  { resource: { db: databaseName, collection: "server_metrics_state" }, actions: ["find"] },
];

// Reactions add collection-scoped CRUD without widening retained aggregate privileges.
const reactionRuntimePrivileges = [
  ...scopedMetricRuntimePrivileges,
  ...businessPrivileges(["message_reactions"]),
];

// Private messages retain tombstones; the runtime never removes private history.
const directRuntimePrivileges = [
  ...reactionRuntimePrivileges,
  ...["direct_conversations", "direct_messages"].map((collection) => ({
    resource: { db: databaseName, collection },
    actions: ["find", "insert", "update"],
  })),
];

// Call readiness verifies the exact partial reservation index, hence scoped listIndexes.
const callRuntimePrivileges = [
  ...directRuntimePrivileges,
  {
    resource: { db: databaseName, collection: "private_calls" },
    actions: ["find", "insert", "update", "listIndexes"],
  },
];

// Preserve the exact previous lease-aware role for additive attachment upgrades.
const presenceRuntimePrivileges = [
  ...callRuntimePrivileges,
  {
    resource: { db: databaseName, collection: "presence_connections" },
    actions: ["find", "insert", "remove", "update", "listIndexes"],
  },
];

const runtimePrivileges = [
  ...presenceRuntimePrivileges,
  {
    resource: { db: databaseName, collection: "message_attachments" },
    actions: ["find", "insert", "update", "listIndexes"],
  },
];

function normalizedRoles(roles) {
  return roles
    .map((role) => `${role.db}:${role.role}`)
    .sort();
}

function normalizedPrivileges(privileges) {
  return privileges
    .map((privilege) => ({
      resource: {
        db: privilege.resource.db,
        collection: privilege.resource.collection,
      },
      actions: [...privilege.actions].sort(),
    }))
    .sort((left, right) => {
      const leftKey = `${left.resource.db}:${left.resource.collection}`;
      const rightKey = `${right.resource.db}:${right.resource.collection}`;
      return leftKey.localeCompare(rightKey);
    });
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function ensureRuntimeRole() {
  const result = serviceDatabase.runCommand({
    rolesInfo: { role: runtimeRole, db: databaseName },
    showPrivileges: true,
  });
  if (!result.ok) {
    throw new Error("Unable to inspect the configured MongoDB runtime role");
  }
  if (result.roles.length === 0) {
    serviceDatabase.createRole({
      role: runtimeRole,
      privileges: runtimePrivileges,
      roles: [],
    });
    return;
  }
  if (result.roles.length !== 1) {
    throw new Error("Configured MongoDB runtime role identity is ambiguous");
  }

  const existingRole = result.roles[0];
  const privilegesMatch = sameJson(
    normalizedPrivileges(existingRole.privileges),
    normalizedPrivileges(runtimePrivileges),
  );
  const inheritedRolesMatch = sameJson(normalizedRoles(existingRole.roles), []);
  if (privilegesMatch && inheritedRolesMatch) {
    return;
  }
  if (
    inheritedRolesMatch &&
    [
      oldestRuntimePrivileges,
      previousRuntimePrivileges,
      serverRuntimePrivileges,
      globalRuntimePrivileges,
      scopedMetricRuntimePrivileges,
      reactionRuntimePrivileges,
      directRuntimePrivileges,
      callRuntimePrivileges,
      presenceRuntimePrivileges,
    ].some((knownPrivileges) =>
      sameJson(
        normalizedPrivileges(existingRole.privileges),
        normalizedPrivileges(knownPrivileges),
      ),
    )
  ) {
    serviceDatabase.updateRole(runtimeRole, { privileges: runtimePrivileges, roles: [] });
    return;
  }
  if (!privilegesMatch) {
    throw new Error("Configured MongoDB runtime role has unexpected privileges");
  }
  throw new Error("Configured MongoDB runtime role has unexpected inherited roles");
}

function ensureUser(username, password, expectedRoles, legacyRoles = []) {
  const existingUser = serviceDatabase.getUser(username);
  if (existingUser === null) {
    serviceDatabase.createUser({ user: username, pwd: password, roles: expectedRoles });
    return;
  }

  const existingRoles = normalizedRoles(existingUser.roles);
  if (sameJson(existingRoles, normalizedRoles(expectedRoles))) {
    return;
  }
  if (legacyRoles.length > 0 && sameJson(existingRoles, normalizedRoles(legacyRoles))) {
    serviceDatabase.updateUser(username, { roles: expectedRoles });
    return;
  }
  throw new Error(`Configured MongoDB user has unexpected roles: ${username}`);
}

ensureRuntimeRole();
ensureUser(
  runtimeUser,
  runtimePassword,
  [{ role: runtimeRole, db: databaseName }],
  [{ role: "readWrite", db: databaseName }],
);
ensureUser(migrationUser, migrationPassword, [
  { role: "dbAdmin", db: databaseName },
  { role: "readWrite", db: databaseName },
]);
