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
    name: 'decode-uri-component',
    version: '0.2.2',
    file: 'index.js',
    replacements: [
      {
        before: String.raw`var token = '%[a-f0-9]{2}';
var singleMatcher = new RegExp('(' + token + ')|([^%]+?)', 'gi');
var multiMatcher = new RegExp('(' + token + ')+', 'gi');

function decodeComponents(components, split) {
	try {
		// Try to decode the entire string first
		return [decodeURIComponent(components.join(''))];
	} catch (err) {
		// Do nothing
	}

	if (components.length === 1) {
		return components;
	}

	split = split || 1;

	// Split the array in 2 parts
	var left = components.slice(0, split);
	var right = components.slice(split);

	return Array.prototype.concat.call([], decodeComponents(left), decodeComponents(right));
}

function decode(input) {
	try {
		return decodeURIComponent(input);
	} catch (err) {
		var tokens = input.match(singleMatcher) || [];

		for (var i = 1; i < tokens.length; i++) {
			input = decodeComponents(tokens, i).join('');

			tokens = input.match(singleMatcher) || [];
		}

		return input;
	}
}`,
        after: String.raw`// Match one or more consecutive percent-encoded bytes.
var token = '%[a-f0-9]{2}';
var multiMatcher = new RegExp('(' + token + ')+', 'gi');
var hexPair = /^[a-f\d]{2}$/i;

function parsePercentByte(input, position) {
	if (input.codePointAt(position) !== 37 || position + 3 > input.length) {
		return;
	}

	var digits = input.slice(position + 1, position + 3);
	if (!hexPair.test(digits)) {
		return;
	}

	return {byte: Number.parseInt(digits, 16), next: position + 3};
}

function utf8SequenceLength(byte) {
	if (byte <= 0x7F) {
		return 1;
	}
	if (byte >= 0xC2 && byte <= 0xDF) {
		return 2;
	}
	if (byte >= 0xE0 && byte <= 0xEF) {
		return 3;
	}
	if (byte >= 0xF0 && byte <= 0xF4) {
		return 4;
	}
	return 0;
}

function isContinuationByte(byte) {
	return byte >= 0x80 && byte <= 0xBF;
}

function decode(input) {
	try {
		return decodeURIComponent(input);
	} catch (err) {
		var output = '';
		var position = 0;

		while (position < input.length) {
			if (input.codePointAt(position) !== 37) {
				output += input.charAt(position);
				position++;
				continue;
			}

			var firstByte = parsePercentByte(input, position);
			if (!firstByte) {
				output += input.charAt(position);
				position++;
				continue;
			}

			var sequenceLength = utf8SequenceLength(firstByte.byte);
			if (sequenceLength === 0) {
				var pair = input.slice(position, position + 6);
				if (pair === '%FE%FF' || pair === '%FF%FE') {
					output += '\uFFFD\uFFFD';
					position += 6;
					continue;
				}

				output += input.slice(position, position + 3);
				position += 3;
				continue;
			}

			var end = firstByte.next;
			var validSequence = true;
			for (var index = 1; index < sequenceLength; index++) {
				var nextByte = parsePercentByte(input, end);
				if (!nextByte || !isContinuationByte(nextByte.byte)) {
					validSequence = false;
					break;
				}
				end = nextByte.next;
			}

			if (validSequence) {
				var encodedSequence = input.slice(position, end);
				try {
					output += decodeURIComponent(encodedSequence);
					position = end;
					continue;
				} catch (err) {
					// Emit the first byte literally when the UTF-8 value is invalid.
				}
			}

			var literal = input.slice(position, position + 3);
			output += literal === '%C2' ? '\uFFFD' : literal;
			position += 3;
		}

		return output;
	}
}`,
      },
      {
        before: String.raw`function customDecodeURIComponent(input) {
	// Keep track of all the replacements and prefill the map with the ${'`'}BOM${'`'}
	var replaceMap = {
		'%FE%FF': '\uFFFD\uFFFD',
		'%FF%FE': '\uFFFD\uFFFD'
	};

	var match = multiMatcher.exec(input);
	while (match) {
		try {
			// Decode as big chunks as possible
			replaceMap[match[0]] = decodeURIComponent(match[0]);
		} catch (err) {
			var result = decode(match[0]);

			if (result !== match[0]) {
				replaceMap[match[0]] = result;
			}
		}

		match = multiMatcher.exec(input);
	}

	// Add ${'`'}%C2${'`'} at the end of the map to make sure it does not replace the combinator before everything else
	replaceMap['%C2'] = '\uFFFD';

	var entries = Object.keys(replaceMap);

	for (var i = 0; i < entries.length; i++) {
		// Replace all decoded components
		var key = entries[i];
		input = input.replace(new RegExp(key, 'g'), replaceMap[key]);
	}

	return input;
}`,
        after: String.raw`function customDecodeURIComponent(input) {
	// Decode runs in one pass so decoded output is never scanned again.
	return input.replace(multiMatcher, function (run) {
		return decode(run);
	});
}`,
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
  verifyDecodeUriComponentFallback();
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

function verifyDecodeUriComponentFallback() {
  const decodeUriComponent = require('decode-uri-component');
  assert.equal(decodeUriComponent('%C3%A5%ab'), 'å%ab');
  assert.equal(decodeUriComponent('%25C2%zz'), '%C2%zz');
  assert.equal(decodeUriComponent('%84%D7%25%88%90'), '%84%D7%%88%90');

  let input = '';
  for (let index = 0; index < 4_096; index++) {
    const high = Math.floor(index / 256)
      .toString(16)
      .padStart(2, '0');
    const low = (index % 256).toString(16).padStart(2, '0');
    input += `%${high}%${low}x`;
  }
  input += '%zz';

  const originalReplace = String.prototype.replace;
  let replacementPasses = 0;
  String.prototype.replace = function (...arguments_) {
    replacementPasses++;
    return Reflect.apply(originalReplace, this, arguments_);
  };
  try {
    decodeUriComponent(input);
  } finally {
    String.prototype.replace = originalReplace;
  }
  assert.ok(
    replacementPasses <= 3,
    'decode-uri-component fallback must use a bounded number of whole-string replacement passes.',
  );
}
