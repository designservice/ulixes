import { readStyles } from './build-styles.mjs';
import assert from 'node:assert/strict';
import { readFileSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';

const read = path => readFileSync(path,'utf8');
const json = path => JSON.parse(read(path));
const manifest = json('manifest.json');
const pkg = json('package.json');
const lock = json('package-lock.json');
const { version, id, name, minAppVersion, description } = manifest;
const semver = /^\d+\.\d+\.\d+$/;
assert.match(version, semver);
assert.match(minAppVersion, semver);
assert.equal(id, 'ulixes');
assert.equal(name, 'Ulixes');
assert.equal(manifest.isDesktopOnly, false);
assert.ok(manifest.author.trim());
assert.ok(description.length <= 250 && description.endsWith('.'));
assert.equal(pkg.description, description);
for (const source of [pkg,lock,lock.packages['']]) assert.equal(source.version,version);
assert.equal(json('versions.json')[version], minAppVersion);
for (const f of ['README.md','README.zh-CN.md','LICENSE','THIRD_PARTY_NOTICES.md']) assert.ok(read(f).trim());
for (const key of Object.keys(lock.packages)) {
  if (!key || lock.packages[key].dev) continue;
  const dep = json(key + '/package.json');
  assert.ok(read('THIRD_PARTY_NOTICES.md').includes('## ' + dep.name + ' ' + dep.version), dep.name);
}

const code = read('main.js');
assert.ok(code.includes(read('THIRD_PARTY_NOTICES.md').trim()));
assert.ok(code.includes(read('LICENSE').trim()));
// The startup snapshot can precede plugin loading, and the dialog can
// precede the host stylesheet. Check both sides of the handoff.
for (const selector of ['body.ms-private-preview[inert]', 'dialog.ms-lock-overlay::backdrop',
  'dialog.ms-password-dialog button.ms-mac-unlock', '.ms-password-dialog .ms-lock-glyph']) {
  assert.ok(read('styles.css').includes(selector) && code.includes(selector), 'Missing startup CSS: ' + selector);
}
assert.doesNotMatch(code, /sourceMappingURL|@electron\/remote|\(\?<([!=])/);
assert.ok(read('styles.css') === readStyles(), 'Rebuild styles.css before packaging');
assert.doesNotMatch(read('styles.css'), /@import\s|url\(\s*['"]?(?:https?:)?\/\//i);
const bundle = new Script(code, {filename: "main.js"});
const dependencies = new Set();
const tree = ts.createSourceFile('main.js',code,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
function check(node) {
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
    const expr = node.expression;
    if (ts.isIdentifier(expr)) {
      assert.ok(!['eval','Function','fetch','WebSocket','XMLHttpRequest'].includes(expr.text), expr.text);
      if (expr.text === 'require') {
        const [arg] = node.arguments;
        assert.ok(arg && ts.isStringLiteral(arg) && node.arguments.length === 1, 'Dynamic require');
        assert.ok(['obsidian','@codemirror/state','@codemirror/view'].includes(arg.text),arg.text);
        dependencies.add(arg.text);
      }
    }
    assert.notEqual(expr.kind,ts.SyntaxKind.ImportKeyword);
  }
  ts.forEachChild(node,check);
}
check(tree);
assert.ok(dependencies.has('obsidian'));

// Exercise module initialization without Node globals, as on iOS. The host
// supplies these base classes. Do not instantiate the plugin or open a vault.
const host = {
  Plugin: class {}, ItemView: class {}, Modal: class {}, PluginSettingTab: class {},
  SuggestModal: class {}, FuzzySuggestModal: class {}, Setting: class {}, MarkdownRenderChild: class {},
};
const requireModule = createRequire(import.meta.url);
const entry = { exports: {} };
bundle.runInNewContext({
  module: entry, exports: entry.exports,
  require(id) {
    assert.ok(dependencies.has(id));
    return id === 'obsidian' ? host : requireModule(id);
  },
  TextEncoder, TextDecoder, Blob, URL, URLSearchParams, ReadableStream, WritableStream,
  TransformStream, Response, Request, Headers, CompressionStream, DecompressionStream,
  AbortController, AbortSignal, atob, btoa, crypto,
}, { timeout: 5000 });
assert.ok(entry.exports.default.prototype instanceof host.Plugin);
console.log('Mobile bundle initialization passed without Node globals');
for (const f of ['main.js','styles.css','manifest.json']) {
  const stat=lstatSync(f);
  assert.ok(stat.isFile() && stat.size>0);
  assert.doesNotMatch(read(f),/\/Users\/|\/Volumes\/|[A-Z]:\\Users\\|\/private\/tmp\/|BEGIN [A-Z ]*PRIVATE KEY/);
  console.log(createHash('sha256').update(readFileSync(f)).digest('hex'), f);
}
console.log('Local checks passed for',id,version,'– host modules:',[...dependencies].sort().join(', '));
