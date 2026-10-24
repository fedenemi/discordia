import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativePickerPatches } from './native-picker-patches.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);

const patches = [
  {
    name: 'braces',
    version: '3.0.3',
    file: 'lib/parse.js',
    replacements: [
      {
        before: "} = require('./constants');\n\n/**\n * parse\n */",
        after:
          "} = require('./constants');\n\n" +
          '// Recursive AST walkers need a finite parser nesting limit to avoid stack exhaustion.\n' +
          'const MAX_NESTING_DEPTH = 100;\n\n/**\n * parse\n */',
      },
      {
        before: '    if (value === CHAR_LEFT_CURLY_BRACE) {\n      depth++;',
        after:
          '    if (value === CHAR_LEFT_CURLY_BRACE) {\n' +
          '      if (stack.length >= MAX_NESTING_DEPTH + 1) {\n' +
          "        throw new SyntaxError('Nesting depth exceeds the maximum of ' + MAX_NESTING_DEPTH);\n" +
          '      }\n\n' +
          '      depth++;',
      },
    ],
  },
  {
    name: 'node-forge',
    version: '1.4.0',
    file: 'lib/rsa.js',
    replacements: [
      {
        before:
          '          // validate DigestInfo structure and element count\n' +
          '          var capture = {};\n' +
          '          var errors = [];\n' +
          '          if(!asn1.validate(obj, digestInfoValidator, capture, errors) ||\n' +
          '            obj.value.length !== 2) {',
        after:
          '          // asn1.validate ignores extra children, so validate both DigestInfo sequences.\n' +
          '          var capture = {};\n' +
          '          var errors = [];\n' +
          '          if(!asn1.validate(obj, digestInfoValidator, capture, errors) ||\n' +
          '            obj.value.length !== 2 ||\n' +
          '            obj.value[0].value.length !==\n' +
          "              (('parameters' in capture) ? 2 : 1)) {",
      },
    ],
  },
  ...nativePickerPatches,
];

function packageDirectory(name) {
  return join(root, 'node_modules', name);
}

function assertExpectedVersion(patch) {
  const manifest = JSON.parse(
    readFileSync(join(packageDirectory(patch.name), 'package.json'), 'utf8'),
  );
  if (manifest.version !== patch.version) {
    throw new Error(
      `${patch.name} backport expects ${patch.name}@${patch.version}, ` +
        `but found ${manifest.version}; review the upstream release and update the patch.`,
    );
  }
}

export function applyNpmSecurityPatches() {
  for (const patch of patches) {
    assertExpectedVersion(patch);
    const path = join(packageDirectory(patch.name), patch.file);
    let source = readFileSync(path, 'utf8');
    let changed = false;

    for (const replacement of patch.replacements) {
      if (source.includes(replacement.after)) continue;

      const first = source.indexOf(replacement.before);
      if (first < 0 || source.indexOf(replacement.before, first + 1) >= 0) {
        throw new Error(
          `Could not apply the ${patch.name}@${patch.version} local backport ` +
            `to ${patch.file}; its expected source has changed.`,
        );
      }

      source = source.replace(replacement.before, replacement.after);
      changed = true;
    }

    if (changed) {
      writeFileSync(path, source);
      console.log(`Applied the ${patch.name}@${patch.version} local backport.`);
    }
  }
}

export async function verifyNpmSecurityPatches() {
  for (const patch of patches) {
    assertExpectedVersion(patch);
    const source = readFileSync(
      join(packageDirectory(patch.name), patch.file),
      'utf8',
    );
    for (const replacement of patch.replacements) {
      assert.ok(
        source.includes(replacement.after),
        `${patch.name}@${patch.version} local backport is not installed.`,
      );
    }
  }

  verifyBracesNestingLimit();
  verifyNodeForgeDigestInfoValidation();
  await verifyZodCompatibility();
}

/** Verify the major-version override against the installed Expo consumers.
 *
 * Expo CLI still declares Zod 3, while the collection-size fix is published in
 * Zod 4. Both install and audit must exercise its actual schemas before accepting
 * the override. The optional external expo-mcp server is not installed here;
 * registration is captured at Expo's existing server boundary without opening it.
 */
async function verifyZodCompatibility() {
  const expoRequire = createRequire(require.resolve('@expo/cli/package.json'));
  const zod = expoRequire('zod');
  assert.equal(require('zod/package.json').version, '4.6.6');
  assert.equal(expoRequire('zod/package.json').version, '4.6.6');
  assert.equal(zod, require('zod'));
  await verifyZodCollectionLimits(zod.z);
  const plugin = verifyExpoDevToolsSchemas(expoRequire);
  await verifyExpoMcpRegistration(expoRequire, zod.z, plugin);
}

/** Oversized bounded collections must fail before visiting their elements. */
async function verifyZodCollectionLimits(z) {
  let visits = 0;
  const item = z.custom(() => {
    visits++;
    return false;
  });
  const cases = [
    [z.array(item).max(1), [0, 1]],
    [z.array(item).length(1), [0, 1]],
    [z.set(item).max(1), new Set([0, 1])],
    [z.set(item).size(1), new Set([0, 1])],
    [
      z.map(item, item).max(1),
      new Map([
        [0, 0],
        [1, 1],
      ]),
    ],
    [
      z.map(item, item).size(1),
      new Map([
        [0, 0],
        [1, 1],
      ]),
    ],
  ];
  for (const [schema, input] of cases) {
    for (const parse of ['safeParse', 'safeParseAsync']) {
      visits = 0;
      const result = await z
        .object({ values: schema })
        [parse]({ values: input });
      assert.equal(result.success, false);
      assert.equal(
        visits,
        0,
        'Size rejection must precede element validation.',
      );
      assert.equal(result.error.issues.length, 1);
      assert.equal(result.error.issues[0].code, 'too_big');
    }
  }
  assert.deepEqual(z.array(z.string()).max(1).parse(['valid']), ['valid']);
  assert.equal(z.array(z.string()).max(1).safeParse([0]).success, false);
}

function verifyExpoDevToolsSchemas(expoRequire) {
  const { PluginSchema, DevToolsPluginOutputSchema } = expoRequire(
    './build/src/start/server/DevToolsPlugin.schema.js',
  );
  const plugin = {
    packageName: 'discordia-zod-check',
    packageRoot: root,
    cliExtensions: {
      description: 'Verify installed dependency compatibility.',
      entryPoint: './unused.cjs',
      commands: [
        {
          name: 'inspect',
          title: 'Inspect',
          environments: ['cli', 'mcp'],
          parameters: [
            { name: 'label', type: 'text' },
            { name: 'count', type: 'number' },
            { name: 'enabled', type: 'confirm' },
          ],
        },
        { name: 'local-only', title: 'Local', environments: ['cli'] },
      ],
    },
  };
  assert.equal(PluginSchema.safeParse(plugin).success, true);
  assert.equal(
    PluginSchema.safeParse({ ...plugin, packageName: '' }).success,
    false,
  );
  const output = [
    { type: 'text', text: 'ok', level: 'info' },
    { type: 'image', url: 'https://example.test/image.png' },
    { type: 'audio', url: 'https://example.test/audio.mp3', text: 'Audio' },
  ];
  assert.deepEqual(DevToolsPluginOutputSchema.parse(output), output);
  assert.equal(
    DevToolsPluginOutputSchema.safeParse([{ type: 'text', text: 0 }]).success,
    false,
  );
  assert.equal(
    DevToolsPluginOutputSchema.safeParse([{ type: 'image', url: 'invalid' }])
      .success,
    false,
  );
  return plugin;
}

async function verifyExpoMcpRegistration(expoRequire, z, plugin) {
  const { addMcpCapabilities } = expoRequire(
    './build/src/start/server/MCPDevToolsPluginCLIExtensions.js',
  );
  let registered;
  await addMcpCapabilities(
    {
      registerTool(name, options) {
        registered = { name, ...options };
      },
    },
    {
      devtoolsPluginManager: { queryPluginsAsync: async () => [plugin] },
    },
  );
  assert.equal(registered.name, plugin.packageName);
  const schema = z.object(registered.inputSchema);
  const parameters = {
    command: 'inspect',
    label: 'ok',
    count: 1,
    enabled: true,
  };
  assert.deepEqual(schema.parse({ parameters }), { parameters });
  assert.equal(
    schema.safeParse({ parameters: { command: 'inspect' } }).success,
    true,
  );
  for (const invalid of [
    { command: 'local-only' },
    { ...parameters, extra: true },
    { ...parameters, label: 1 },
    { ...parameters, count: '1' },
    { ...parameters, enabled: 'true' },
  ]) {
    assert.equal(schema.safeParse({ parameters: invalid }).success, false);
  }
  const jsonSchema = z.toJSONSchema(schema).properties.parameters;
  assert.equal(jsonSchema.additionalProperties, false);
  assert.deepEqual(jsonSchema.properties.command.enum, ['inspect']);
  assert.equal(jsonSchema.properties.count.type, 'number');
  assert.equal(jsonSchema.properties.enabled.type, 'boolean');
}

function verifyBracesNestingLimit() {
  const braces = require('braces');
  const supportedDepth = '{'.repeat(100) + 'x' + '}'.repeat(100);
  const rejectedDepth = '{'.repeat(101) + 'x' + '}'.repeat(101);

  assert.doesNotThrow(() => braces.compile(supportedDepth));
  assert.doesNotThrow(() => braces.expand(supportedDepth));
  assert.throws(
    () => braces.compile(rejectedDepth),
    /Nesting depth exceeds the maximum of 100/,
  );
  assert.throws(
    () => braces.expand(rejectedDepth),
    /Nesting depth exceeds the maximum of 100/,
  );
}

function verifyNodeForgeDigestInfoValidation() {
  const forge = require('node-forge');
  const modulus = new forge.jsbn.BigInteger('1' + '0'.repeat(308), 10);
  const exponent = new forge.jsbn.BigInteger('3', 10);
  const publicKey = forge.pki.rsa.setPublicKey(modulus, exponent);
  const messageDigest = forge.md.sha256.create();
  messageDigest.update('security backport regression');
  const digest = messageDigest.digest().getBytes();

  const sequence = (contents) =>
    Buffer.concat([Buffer.from([0x30, contents.length]), contents]);
  const encodeDigestInfo = (includeUnexpectedChild) => {
    const algorithmChildren = [
      Buffer.from('0609608648016503040201', 'hex'),
      Buffer.from('0500', 'hex'),
    ];
    if (includeUnexpectedChild) {
      algorithmChildren.push(Buffer.from('040100', 'hex'));
    }
    const algorithmIdentifier = sequence(Buffer.concat(algorithmChildren));
    const digestValue = Buffer.concat([
      Buffer.from([0x04, 0x20]),
      Buffer.from(digest, 'binary'),
    ]);
    return sequence(Buffer.concat([algorithmIdentifier, digestValue])).toString(
      'latin1',
    );
  };
  const encodedBlock = (digestInfo) => {
    const paddingLength =
      Math.ceil(modulus.bitLength() / 8) - 3 - digestInfo.length;
    assert.ok(paddingLength >= 8);
    return '\x00\x01' + '\xff'.repeat(paddingLength) + '\x00' + digestInfo;
  };

  const originalDecrypt = forge.pki.rsa.decrypt;
  try {
    // Stub RSA exponentiation so these cases isolate DigestInfo ASN.1 validation.
    forge.pki.rsa.decrypt = () => encodedBlock(encodeDigestInfo(false));
    assert.equal(publicKey.verify(digest, 'stubbed-signature'), true);

    forge.pki.rsa.decrypt = () => encodedBlock(encodeDigestInfo(true));
    assert.throws(
      () => publicKey.verify(digest, 'stubbed-signature'),
      /ASN\.1 object does not contain a valid RSASSA-PKCS1-v1_5 DigestInfo value/,
    );
  } finally {
    forge.pki.rsa.decrypt = originalDecrypt;
  }
}
