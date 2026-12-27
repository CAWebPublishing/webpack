import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import createConfig, {
  createBuildConfig,
  createHtmlRule,
  createSharedResolve,
  createStorybookWebpackFinal,
} from '../webpack.config.js';

const repository = path.resolve(import.meta.dirname, '..');

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'caweb-webpack-test-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function command(args, cwd) {
  const result = spawnSync('npm', args, { cwd, encoding: 'utf8', timeout: 120000 });
  assert.equal(result.status, 0, `${result.error || ''}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

async function build(webpack, configs) {
  const compiler = webpack(configs);
  try {
    await new Promise((resolve, reject) => compiler.run((error, stats) => {
      if (error) reject(error);
      else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
      else resolve();
    }));
  } finally {
    await new Promise((resolve, reject) => compiler.close((error) => error ? reject(error) : resolve()));
  }
}

test('HTML includes support nested files and Handlebars locals', async (t) => {
  const root = fixture(t);
  const src = path.join(root, 'src');
  const webpack = createRequire(import.meta.url)('webpack');
  const template = path.join(src, 'template.html');
  const card = path.join(src, 'partials/card.html');
  const footer = path.join(src, 'partials/footer.html');
  write(template, `<main><include src="partials/card.html" locals='{"name":"<Danny>","show":true,"items":["one","two"]}'></include></main>`);
  write(card, '<h1>{{name}}</h1>{{#if show}}<ul>{{#each items}}<li>{{this}}</li>{{/each}}</ul>{{/if}}<include src="partials/footer.html"></include>');
  write(footer, '<footer>Footer</footer>');
  write(path.join(src, 'scripts/index.js'), "import html from '../template.html';\nconsole.log(html);\n");
  const dependencies = [];
  const process = createHtmlRule({ rootDir: src }).use[0].options.preprocessor;
  const output = process(fs.readFileSync(template, 'utf8'), {
    resourcePath: template,
    addDependency: (file) => dependencies.push(file),
    addMissingDependency: () => assert.fail('Unexpected missing dependency'),
  });
  assert.equal(output, '<main><h1>&lt;Danny&gt;</h1><ul><li>one</li><li>two</li></ul><footer>Footer</footer></main>');
  assert.deepEqual(dependencies, [card, footer]);

  write(footer, '<p>{{{name}}}</p>');
  assert.equal(
    process('<include src="partials/footer.html">{"name":"<b>Hi</b>"}</include>', {
      resourcePath: template, addDependency() {}, addMissingDependency() {},
    }),
    '<p><b>Hi</b></p>',
  );
  assert.equal(
    process('<include src="partials/footer.html"/>', {
      resourcePath: template, addDependency() {}, addMissingDependency() {},
    }),
    '<p>{{{name}}}</p>',
  );
  write(footer, '<footer>Footer</footer>');

  const config = createBuildConfig('development', { rootDir: root });
  await build(webpack, config);
  const bundle = fs.readFileSync(path.join(root, 'build/index.js'), 'utf8');
  assert.match(bundle, /&lt;Danny&gt;/);
  assert.match(bundle, /<footer>Footer<\/footer>/);
  assert.doesNotMatch(bundle, /<include /);
});

test('filesystem caches survive output cleaning and invalidate source and project configuration changes', (t) => {
  const root = fixture(t);
  const source = path.join(root, 'src/scripts/index.js');
  const projectConfig = path.join(root, 'webpack.config.js');
  write(path.join(root, 'package.json'), '{"private":true,"type":"module"}');
  write(source, "console.log('first value');\n");
  write(projectConfig, 'export default {};\n');
  fs.symlinkSync(path.join(repository, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  // Keep fixture cache writes out of the repository's shared node_modules.
  const cacheDirectory = path.join(root, 'cache');
  const config = createConfig({ rootDir: root });
  assert.notEqual(config[0].cache.name, config[1].cache.name);
  assert.equal(config[0].cache.cacheDirectory, path.join(root, 'node_modules/.cache/caweb-webpack'));
  const runner = path.join(root, 'run.mjs');
  write(runner, `
import webpack from ${JSON.stringify(pathToFileURL(path.join(repository, 'node_modules/webpack/lib/index.js')).href)};
import { createBuildConfig } from ${JSON.stringify(pathToFileURL(path.join(repository, 'webpack.config.js')).href)};
const config = createBuildConfig('development', { rootDir: ${JSON.stringify(root)}, clean: true });
config.cache.cacheDirectory = ${JSON.stringify(cacheDirectory)};
const compiler = webpack(config);
compiler.run((error, stats) => {
  compiler.close((closeError) => {
    if (error || closeError || stats.hasErrors()) {
      console.error(error || closeError || stats.toString({ all: false, errors: true }));
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify(stats.toJson({ all: false, modules: true, cachedModules: true })));
    }
  });
});
`);
  const run = () => {
    const result = spawnSync(process.execPath, [runner], { cwd: root, encoding: 'utf8', timeout: 120000 });
    assert.equal(result.status, 0, `${result.error || ''}\n${result.stdout}\n${result.stderr}`);
    assert.doesNotMatch(result.stderr, /Caching failed|Unable to snapshot/);
    const stats = JSON.parse(result.stdout.trim());
    return stats.modules.find((module) => module.name === './src/scripts/index.js');
  };
  assert.equal(run().built, true);
  write(path.join(root, 'build/stale.txt'), 'remove me');
  assert.equal(run().built, false);
  assert.equal(fs.existsSync(path.join(root, 'build/stale.txt')), false);
  write(source, "console.log('changed source value');\n");
  assert.equal(run().built, true);
  assert.match(fs.readFileSync(path.join(root, 'build/index.js'), 'utf8'), /changed source value/);
  write(projectConfig, 'export default { devtool: false };\n');
  assert.equal(run().built, true);
});

test('HTML includes report missing files, invalid locals and cycles', (t) => {
  const root = fixture(t);
  const template = path.join(root, 'template.html');
  const include = path.join(root, 'include.html');
  write(template, '');
  write(include, '<include src="template.html"></include>');
  const missing = [];
  const process = createHtmlRule({ rootDir: root }).use[0].options.preprocessor;
  const context = {
    resourcePath: template,
    addDependency() {},
    addMissingDependency: (file) => missing.push(file),
  };
  assert.throws(() => process('<include src="missing.html"></include>', context), /Included file not found/);
  assert.deepEqual(missing, [path.join(root, 'missing.html')]);
  assert.throws(() => process('<include src="include.html" locals="not-json"></include>', context), /Invalid include locals/);
  assert.throws(() => process('<include src="include.html"></include>', context), /Circular HTML include/);
});

test('production CSS is minified with embedded SVGs and no license sidecars', async (t) => {
  const root = fixture(t);
  const webpack = createRequire(import.meta.url)('webpack');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#ff0000"/></svg>';
  write(path.join(root, 'src/scripts/index.js'), "import '../styles/sample.scss';\n");
  write(path.join(root, 'src/styles/sample.scss'), [
    '// scss-docs-start fixture-minify',
    '/*! fixture license */',
    `.sample { color: #ff0000; margin: 0px 0px; background-image: url("data:image/svg+xml,${encodeURIComponent(svg)}"); }`,
    '.external { background-image: url("./marker.svg"); }',
    '// scss-docs-end fixture-minify',
  ].join('\n'));
  write(path.join(root, 'src/styles/marker.svg'), svg);
  await build(webpack, createConfig({ rootDir: root }));

  const output = path.join(root, 'build');
  const development = fs.readFileSync(path.join(output, 'index.css'), 'utf8');
  const production = fs.readFileSync(path.join(output, 'index.min.css'), 'utf8');
  assert.ok(production.length < development.length);
  assert.doesNotMatch(production, /\/\*|fixture license/);
  assert.match(production, /color:red/);
  assert.match(production, /margin:0/);
  const embedded = production.match(/url\((["']?)(data:image\/svg\+xml[^"')]+)\1\)/);
  assert.ok(embedded, 'expected an embedded SVG data URL');
  const decoded = decodeURIComponent(embedded[2].slice(embedded[2].indexOf(',') + 1));
  assert.match(decoded, /<svg\b/);
  assert.match(decoded, /(?:<rect\b|<path\b)/);
  assert.equal(fs.readFileSync(path.join(output, 'fonts/marker.svg'), 'utf8'), svg);
  assert.equal(fs.existsSync(path.join(output, 'index.min.css.LICENSE.txt')), false);
  assert.equal(fs.existsSync(path.join(output, 'index.min.css.map')), false);
});

test('CSS-only entries emit styles without removing JavaScript entries, exports or dependencies', async (t) => {
  const root = fixture(t);
  const webpack = createRequire(import.meta.url)('webpack');
  write(path.join(root, 'src/styles/icon.css'), '.icon { color: red; }\n');
  write(path.join(root, 'src/styles/classes.module.css'), '.example { color: green; }\n');
  write(path.join(root, 'src/styles/theme.scss'),
    '// scss-docs-start fixture-theme\n.theme { color: blue; }\n// scss-docs-end fixture-theme\n');
  write(path.join(root, 'src/scripts/index.js'),
    "import '../styles/icon.css';\nconsole.log('keep JavaScript');\n");

  const configs = createConfig({
    rootDir: root,
    entry: {
      'icon-library': './src/styles/icon.css?icons',
      'nested/theme': ['./src/styles/icon.css', './src/styles/theme.scss'],
      'colorschemes/script': './src/scripts/index.js',
      classes: './src/styles/classes.module.css',
      mixed: ['./src/styles/theme.scss', './src/scripts/index.js'],
      shared: './src/styles/theme.scss',
      dependent: { import: './src/scripts/index.js', dependOn: 'shared' },
    },
  });
  await build(webpack, configs);

  const output = path.join(root, 'build');
  for (const name of ['icon-library', 'nested/theme']) {
    for (const suffix of ['.css', '.min.css']) {
      assert.ok(fs.existsSync(path.join(output, `${name}${suffix}`)), `${name}${suffix}`);
    }
    for (const suffix of ['.js', '.js.map', '.min.js', '.min.js.map']) {
      assert.equal(fs.existsSync(path.join(output, `${name}${suffix}`)), false, `${name}${suffix}`);
    }
  }
  for (const name of ['colorschemes/script', 'classes', 'mixed', 'shared', 'dependent']) {
    for (const suffix of ['.js', '.min.js']) {
      assert.ok(fs.existsSync(path.join(output, `${name}${suffix}`)), `${name}${suffix}`);
    }
  }
  assert.match(fs.readFileSync(path.join(output, 'classes.min.js'), 'utf8'), /example/);

  const hashed = createBuildConfig('development', {
    rootDir: root,
    outputDir: 'hashed',
    entry: { 'icon-library': './src/styles/icon.css', index: './src/scripts/index.js' },
  });
  hashed.output.filename = 'scripts/[name]-[contenthash].js';
  await build(webpack, hashed);
  const scripts = fs.readdirSync(path.join(root, 'hashed/scripts'));
  assert.ok(scripts.some((name) => /^index-.*\.js$/.test(name)));
  assert.ok(scripts.some((name) => /^index-.*\.js\.map$/.test(name)));
  assert.ok(scripts.every((name) => !name.startsWith('icon-library-')));
  assert.ok(fs.existsSync(path.join(root, 'hashed/icon-library.css')));
});

test('project paths and helper defaults follow the consumer, not the package directory', async (t) => {
  const root = fixture(t);
  const previous = process.cwd();
  try {
    process.chdir(root);
    const config = createConfig({}, { mode: 'development' });
    assert.equal(config.context, root);
    assert.equal(config.entry.index, path.join(root, 'src/scripts/index.js'));
    assert.equal(config.output.path, path.join(root, 'build'));
    assert.equal(createSharedResolve().alias['@src'], path.join(root, 'src'));
  } finally {
    process.chdir(previous);
  }
  const config = createBuildConfig('production', {
    rootDir: root,
    srcDir: 'source',
    outputDir: 'build/custom',
    entry: { builder: './source/index.js' },
  });
  assert.equal(config.context, root);
  assert.equal(config.output.path, path.join(root, 'build/custom'));
  assert.equal(config.resolve.alias['@styles'], path.join(root, 'source/styles'));
  assert.deepEqual(config.entry, { builder: './source/index.js' });
  const storybook = await createStorybookWebpackFinal({ rootDir: root, srcDir: 'source' })({
    module: { rules: [{ test: /\.svg$/ }] },
  });
  assert.deepEqual(storybook.module.rules[0].exclude, [path.join(root, 'source')]);
  assert.equal(storybook.resolve.alias['@src'], path.join(root, 'source'));
  for (const outputDir of ['.', '..']) {
    assert.throws(() => createConfig({ rootDir: root, outputDir }, { mode: 'development' }),
      /must not clean the project root/);
  }
});

test('an installed npm package builds two project layouts without consumer loader dependencies', async (t) => {
  const root = fixture(t);
  const packages = JSON.parse(command(['pack', '--ignore-scripts', '--json', '--pack-destination', root], repository));
  const [packed] = Array.isArray(packages) ? packages : Object.values(packages);
  assert.equal(packed.name, '@caweb/webpack');
  assert.deepEqual(packed.files.map((file) => file.path).sort(),
    ['CHANGELOG.md', 'README.md', 'package.json', 'webpack.config.js']);
  const consumer = path.join(root, 'consumer');
  write(path.join(consumer, 'package.json'), JSON.stringify({
    private: true,
    type: 'module',
    scripts: { build: 'webpack build --mode development' },
  }));
  command(['install', '--ignore-scripts', '--omit=dev', '--package-lock=false',
    '--no-audit', '--no-fund', path.join(root, packed.filename)], consumer);
  const consumerRequire = createRequire(path.join(consumer, 'package.json'));
  assert.ok(fs.existsSync(path.join(consumer, 'node_modules/.bin/webpack')));
  assert.ok(fs.existsSync(path.join(consumer, 'node_modules/.bin/webpack-cli')));
  const { default: installed, CopyWebpackPlugin } = await import(pathToFileURL(consumerRequire.resolve('@caweb/webpack')).href);
  const webpack = consumerRequire('webpack');
  const src = path.join(consumer, 'source');
  write(path.join(src, 'scripts/index.js'), [
    '/*! fixture-comment */',
    "import '@styles/layout.scss';",
    "import template from '../template.html';",
    "import note from '../note.md';",
    "import data from '../data.json';",
    'export const content = template;',
    'export const text = note;',
    'export const answer = data.answer;',
    'export const View = () => <div>Built heading</div>;',
  ].join('\n'));
  write(path.join(src, 'template.html'), '<include src="partial.html"></include>');
  write(path.join(src, 'partial.html'), '<span>Included template</span>');
  write(path.join(src, 'note.md'), 'Portable markdown');
  write(path.join(src, 'data.json'), '{"answer":42}');
  const phpSource = '<?php // Preserve PHP contents\n';
  write(path.join(src, 'modules/Example.php'), phpSource);
  write(path.join(src, 'styles/layout.scss'), [
    '// scss-docs-start portable-fixture',
    '@import "./tokens";',
    '/*! fixture-comment */',
    '.sample { color: $tone; background: url("./marker.svg"); }',
    '// scss-docs-end portable-fixture',
  ].join('\n'));
  write(path.join(src, 'styles/_tokens.scss'),
    '// scss-docs-start portable-tokens\n$tone: red;\n// scss-docs-end portable-tokens\n');
  write(path.join(src, 'styles/marker.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  write(path.join(src, 'styles/colorschemes/theme.scss'),
    '// scss-docs-start portable-theme\n.theme { color: blue; }\n// scss-docs-end portable-theme\n');
  const output = path.join(consumer, 'build/custom');
  write(path.join(output, 'stale.txt'), 'Remove stale generated output');
  const configs = installed({ rootDir: consumer, srcDir: 'source', outputDir: 'build/custom' });
  for (const config of configs) {
    config.resolveLoader = { modules: [] };
    config.plugins.push(new CopyWebpackPlugin({
      patterns: [{ from: '**/*.php', context: src }],
    }));
  }
  await build(webpack, configs);
  for (const filename of ['index.js', 'index.css', 'index.js.map', 'index.css.map',
    'index.min.js', 'index.min.css', 'colorschemes/theme.css', 'colorschemes/theme.min.css', 'fonts/marker.svg']) {
    assert.ok(fs.existsSync(path.join(output, filename)), filename);
  }
  assert.equal(fs.existsSync(path.join(output, 'stale.txt')), false);
  assert.equal(fs.readFileSync(path.join(output, 'modules/Example.php'), 'utf8'), phpSource);
  assert.equal(fs.existsSync(path.join(output, 'colorschemes/theme.js')), false);
  assert.equal(fs.existsSync(path.join(output, 'colorschemes/theme.min.js')), false);
  const development = fs.readFileSync(path.join(output, 'index.js'), 'utf8');
  assert.match(development, /Included template/);
  assert.match(development, /Portable markdown/);
  assert.match(development, /sourceMappingURL/);
  assert.match(fs.readFileSync(path.join(output, 'index.css'), 'utf8'), /color: red;/);
  for (const filename of ['index.min.js', 'index.min.css', 'colorschemes/theme.min.css']) {
    assert.doesNotMatch(fs.readFileSync(path.join(output, filename), 'utf8'),
      /\/\*|fixture-comment|sourceMappingURL|jsxDEV/);
    assert.equal(fs.existsSync(path.join(output, `${filename}.map`)), false);
    assert.equal(fs.existsSync(path.join(output, `${filename}.LICENSE.txt`)), false);
  }

  const second = path.join(root, 'second-project');
  write(path.join(second, 'src/index.js'),
    "import '@styles/layout.scss';\nexport const project = 'second';\n");
  write(path.join(second, 'src/styles/layout.scss'),
    '// scss-docs-start second-fixture\n.second { color: green; }\n// scss-docs-end second-fixture\n');
  const secondConfig = installed({
    rootDir: second,
    entry: { builder: './src/index.js' },
  }, { mode: 'production' });
  secondConfig.resolveLoader = { modules: [] };
  await build(webpack, secondConfig);
  assert.match(fs.readFileSync(path.join(second, 'build/builder.min.js'), 'utf8'), /second/);
  assert.match(fs.readFileSync(path.join(second, 'build/builder.min.css'), 'utf8'), /\.second/);
  assert.ok(fs.existsSync(path.join(output, 'index.js')));

  write(path.join(consumer, 'webpack.config.js'), [
    "import createConfig from '@caweb/webpack';",
    "export default (env, argv) => createConfig({ entry: { cli: './source/scripts/index.js' }, srcDir: 'source', outputDir: 'cli-build' }, argv);",
  ].join('\n'));
  command(['run', 'build'], consumer);
  assert.match(fs.readFileSync(path.join(consumer, 'cli-build/cli.js'), 'utf8'), /Built heading/);
});
