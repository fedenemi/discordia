const replicaSetName = process.env.MONGODB_REPLICA_SET_NAME;
const memberHost = process.env.MONGODB_REPLICA_SET_MEMBER_HOST;
const timeoutSeconds = Number(process.env.MONGODB_BOOTSTRAP_TIMEOUT_SECONDS || "30");

if (!replicaSetName || !memberHost) {
  throw new Error("Replica-set name and member host are required");
}
if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds > 300) {
  throw new Error("MongoDB bootstrap timeout must be between 1 and 300 seconds");
}

const adminDatabase = db.getSiblingDB("admin");

function readReplicaSetConfig() {
  try {
    const result = adminDatabase.runCommand({ replSetGetConfig: 1 });
    if (result.ok) {
      return result.config;
    }
  } catch (error) {
    if (error.code === 94 || error.codeName === "NotYetInitialized") {
      return null;
    }
    throw error;
  }
  throw new Error("Unable to inspect the MongoDB replica-set configuration");
}

function validateReplicaSetConfig(config) {
  const valid =
    config._id === replicaSetName &&
    config.members.length === 1 &&
    config.members[0]._id === 0 &&
    config.members[0].host === memberHost &&
    config.members[0].arbiterOnly !== true;
  if (!valid) {
    throw new Error("Existing MongoDB replica-set configuration does not match the configured identity");
  }
}

const existingConfig = readReplicaSetConfig();
if (existingConfig === null) {
  const initiation = adminDatabase.runCommand({
    replSetInitiate: {
      _id: replicaSetName,
      members: [{ _id: 0, host: memberHost }],
    },
  });
  if (!initiation.ok) {
    throw new Error("MongoDB replica-set initialization failed");
  }
} else {
  validateReplicaSetConfig(existingConfig);
}

const deadline = Date.now() + timeoutSeconds * 1000;
while (Date.now() < deadline) {
  const hello = adminDatabase.runCommand({ hello: 1 });
  if (hello.ok && hello.isWritablePrimary === true && hello.setName === replicaSetName) {
    validateReplicaSetConfig(readReplicaSetConfig());
    quit(0);
  }
  sleep(250);
}

throw new Error("MongoDB replica set did not elect the configured writable primary before the deadline");
