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

export function verifyNpmSecurityPatches() {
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
