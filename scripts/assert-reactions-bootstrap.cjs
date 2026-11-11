// Verify exact legacy-role reconciliation without opening a database connection.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../database-init/mongodb/10-create-service-users.js'), 'utf8');
const names = ['MONGO_INITDB_DATABASE', 'MONGO_INITDB_ROOT_USERNAME', 'APP_MONGODB_ROLE',
  'APP_MONGODB_USER', 'APP_MONGODB_PASSWORD', 'MIGRATION_MONGODB_USER', 'MIGRATION_MONGODB_PASSWORD'];
const env = Object.fromEntries(names.map((name, i) => [name, `test-${i}`]));
env.MONGODB_EXISTING_USERS_AUTHENTICATED = 'true';
function run(role) {
  let installed;
  const database = {
    runCommand: () => ({ok: 1, roles: role ? [role] : []}),
    createRole: (value) => { const {role, ...definition} = value; installed = definition; },
    updateRole: (_, value) => { installed = value; },
    getUser: () => null,
    createUser: () => {},
  };
  const context = {process: {env}, db: {getSiblingDB: () => database}};
  vm.runInNewContext(source, context);
  return installed;
}
const fresh = run();
assert(fresh.privileges.some(p => p.resource.collection === 'message_reactions' && p.actions.includes('remove')));
const laterCollections = ['message_reactions', 'direct_conversations', 'direct_messages', 'private_calls', 'presence_connections', 'message_attachments'];
const prior = {privileges: fresh.privileges.filter(p => !laterCollections.includes(p.resource.collection)), roles: []};
const beforePresence = {privileges: fresh.privileges.filter(p => !['presence_connections', 'message_attachments'].includes(p.resource.collection)), roles: []};
assert.deepEqual(JSON.parse(JSON.stringify(run(beforePresence))), JSON.parse(JSON.stringify(fresh)));
const presence = fresh.privileges.find(p => p.resource.collection === 'presence_connections');
assert.deepEqual([...presence.actions].sort(), ['find', 'insert', 'listIndexes', 'remove', 'update']);
assert.deepEqual(JSON.parse(JSON.stringify(run(prior))), JSON.parse(JSON.stringify(fresh)));
const directPrior = {privileges: fresh.privileges.filter(p => !['private_calls', 'presence_connections', 'message_attachments'].includes(p.resource.collection)), roles: []};
assert.deepEqual(JSON.parse(JSON.stringify(run(directPrior))), JSON.parse(JSON.stringify(fresh)));
assert.equal(run(fresh), undefined);
const calls = fresh.privileges.find(p => p.resource.collection === 'private_calls');
assert.deepEqual(JSON.parse(JSON.stringify(calls.actions)).sort(), ['find', 'insert', 'listIndexes', 'update']);
const retained = fresh.privileges.find(p => p.resource.collection === 'usage_metric_days');
assert(!retained.actions.includes('remove'));
assert.throws(() => run({privileges: [...prior.privileges, {resource: {db: env.MONGO_INITDB_DATABASE, collection: 'unexpected'}, actions: ['find']}], roles: []}), /unexpected privileges/);
assert.throws(() => run({...prior, roles: [{db: 'admin', role: 'root'}]}), /unexpected/);
console.log('Fresh, previous and current call privileges; retained metrics and unexpected roles: passed');

const beforeAttachments = {privileges: fresh.privileges.filter(p => p.resource.collection !== 'message_attachments'), roles: []};
assert.deepEqual(JSON.parse(JSON.stringify(run(beforeAttachments))), JSON.parse(JSON.stringify(fresh)));
const attachments = fresh.privileges.find(p => p.resource.collection === 'message_attachments');
assert.deepEqual([...attachments.actions].sort(), ['find', 'insert', 'listIndexes', 'update']);
console.log('Exact previous presence role upgrades to private attachments without remove/schema privileges: passed');
