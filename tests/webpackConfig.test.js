import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import * as parse5 from 'parse5';
import htmlLoader from '../loaders/html-loader/index.js';
import createConfig, {
  createBuildConfig,
  createHtmlRule,
  createSharedResolve,
  createStorybookWebpackFinal,
} from '../webpack.config.js';

const repository = path.resolve(import.meta.dirname, '..');

/**
 * Create a temporary project that is removed after the test.
 *
 * @param {import('node:test').TestContext} t Test context used for cleanup.
 * @returns {string} Canonical fixture root path.
 */
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'caweb-webpack-test-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

/**
 * Write a fixture file, creating its parent directories as needed.
 *
 * @param {string} file Destination path.
 * @param {string} content File contents.
 * @returns {void}
 */
function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/**
 * Run npm in a fixture and fail the test on an unsuccessful exit.
 *
 * @param {string[]} args npm arguments.
 * @param {string} cwd Working directory.
 * @returns {string} Standard output.
 */
function command(args, cwd) {
  const result = spawnSync('npm', args, { cwd, encoding: 'utf8', timeout: 120000 });
  assert.equal(result.status, 0, `${result.error || ''}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

/**
 * Run and close a Webpack compiler, rejecting on compilation or close errors.
 *
 * @param {typeof import('webpack').webpack} webpack Webpack factory.
 * @param {import('webpack').Configuration | import('webpack').Configuration[]} configs Build configuration.
 * @returns {Promise<void>} Resolves after the compiler closes.
 */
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
  // A separate process on each run verifies cache persistence across compilers.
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
  /**
   * Run the fixture compiler and return the entry module's cache statistics.
   *
   * @returns {object} Entry module statistics.
   */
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

test('HTML assets resolve through webpack after nested includes in development and production', async (t) => {
  const root = fixture(t);
  const src = path.join(root, 'src');
  const webpack = createRequire(import.meta.url)('webpack');
  write(path.join(root, 'package.json'), '{"type":"module"}');
  write(path.join(src, 'scripts/index.js'), "import html from '../page.html'; export const markup = html;\n");
  write(path.join(src, 'page.html'), [
    '<main><include src="partials/card.html"></include>',
    '<img src="https://example.test/remote.png" srcset="./small.png 1x, https://example.test/large.png 2x">',
    '<img srcset="data:image/png;base64,AAAA 1x, ./large.png 2x">',
    '<img srcset="./small.png 1x, ./large.png 1x">',
    '<img src="~@src/small.png">',
    '<img src=./small.png><img src="//cdn.test/logo.png"><img src="data:image/png;base64,AAAA">',
    '<img src="./money$&amp;.png">',
    '<img src="/images/served.png"><a href="./navigation.html">Navigate</a>',
    '<img src="#fragment"><img src="{{dynamic}}">',
    '<!-- webpackIgnore: true --><img src="./ignored.png">',
    '</main>',
  ].join(''));
  write(path.join(src, 'partials/card.html'), '<include src="partials/nested.html" locals=\'{"label":"Card"}\'></include>');
  write(path.join(src, 'partials/nested.html'), [
    '<h1>{{label}}</h1>',
    '<img alt="A &amp; B" src="./photo.png?size=1&amp;mode=2#view">',
    '<img src="./icon.svg#symbol">',
    '<source srcset="./small.png 480w, ./large.png 960w">',
    '<link rel="icon" href="./icon.svg">',
    '<link rel="preload" as="image" imagesrcset="./small.png 1x, ./large.png 2x">',
    '<meta property="og:image" content="./photo.png">',
    '<meta name="msapplication-task" content="name=Task;icon-uri=./icon.svg;action-uri=/page">',
    '<svg><use xlink:href="./icon.svg#part"></use></svg>',
  ].join(''));
  write(path.join(src, 'photo.png'), 'photo image');
  write(path.join(src, 'small.png'), 'small image');
  write(path.join(src, 'large.png'), 'large image');
  write(path.join(src, 'money$&.png'), 'special image');
  write(path.join(src, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  write(path.join(root, 'images/served.png'), 'root image');

  for (const mode of ['development', 'production']) {
    const config = createBuildConfig(mode, { rootDir: root, outputDir: `build-${mode}` });
    config.output.publicPath = '/static/';
    await build(webpack, config);
    const output = path.join(root, `build-${mode}`);
    const filename = path.join(output, mode === 'production' ? 'index.min.js' : 'index.js');
    const { markup } = await import(pathToFileURL(filename).href);
    assert.match(markup, /<h1>Card<\/h1>/);
    assert.match(markup, /src="\/static\/images\/photo\.png#view"/);
    assert.match(markup, /src="\/static\/images\/icon\.svg#symbol"/);
    assert.match(markup, /srcset="\/static\/images\/small\.png 480w, \/static\/images\/large\.png 960w"/);
    assert.match(markup, /srcset="\/static\/images\/small\.png(?: 1x)?, https:\/\/example\.test\/large\.png 2x"/);
    assert.match(markup, /srcset="data:image\/png;base64,AAAA(?: 1x)?, \/static\/images\/large\.png 2x"/);
    assert.match(markup, /srcset="\/static\/images\/small\.png(?: 1x)?, \/static\/images\/large\.png(?: 1x)?"/);
    assert.match(markup, /imagesrcset="\/static\/images\/small\.png(?: 1x)?, \/static\/images\/large\.png 2x"/);
    assert.match(markup, /src="\/static\/images\/money\$&amp;\.png"/);
    assert.match(markup, /href="\/static\/images\/icon\.svg"/);
    assert.match(markup, /content="\/static\/images\/photo\.png"/);
    assert.match(markup, /content="name=Task;icon-uri=\/static\/images\/icon\.svg;action-uri=\/page"/);
    assert.match(markup, /xlink:href="\/static\/images\/icon\.svg#part"/);
    assert.match(markup, /src=(?:"https:\/\/example\.test\/remote\.png"|https:\/\/example\.test\/remote\.png)(?=[\s>])/);
    assert.match(markup, /src=(?:"\/\/cdn\.test\/logo\.png"|\/\/cdn\.test\/logo\.png)(?=[\s>])/);
    assert.match(markup, /src=(?:"data:image\/png;base64,AAAA"|data:image\/png;base64,AAAA)(?=[\s>])/);
    assert.match(markup, /src="\/static\/images\/served\.png"/);
    assert.match(markup, /src=(?:"#fragment"|#fragment)(?=[\s>])/);
    assert.match(markup, /src=(?:"\{\{dynamic\}\}"|\{\{dynamic\}\})(?=[\s>])/);
    assert.match(markup, /src=(?:"\.\/ignored\.png"|\.\/ignored\.png)(?=[\s>])/);
    assert.match(markup, /href=(?:"\.\/navigation\.html"|\.\/navigation\.html)(?=[\s>])/);
    for (const filename of ['photo.png', 'small.png', 'large.png', 'money$&.png', 'icon.svg']) {
      assert.equal(fs.readFileSync(path.join(output, 'images', filename), 'utf8'),
        fs.readFileSync(path.join(src, filename), 'utf8'));
    }
    assert.equal(fs.readFileSync(path.join(output, 'images/served.png'), 'utf8'), 'root image');
  }
});

test('production HTML minification preserves templates, SVG attributes and safely quoted asset URLs', async () => {
  const source = [
    '<main>  {{#if visible}} <img src="./logo.svg"> {{/if}} ',
    '<meta name="msapplication-task" content="name=&quot;Task&quot;;icon-uri=./logo.svg;action-uri=/page">',
    '<svg viewBox="0 0 1 1"><use xlink:href="./logo.svg#symbol"></use></svg>',
    '<!-- remove me --><style>.example { color: red; }</style>',
    '<script>const message = 1 + 2; console.log(message);</script></main>',
  ].join('');
  const url = `/static/a'b" c.svg`;
  /**
   * Run the HTML loader with a controlled resolved asset URL.
   * @param {string} mode Webpack mode.
   * @returns {Promise<string>} Rendered HTML.
   */
  const render = async (mode) => {
    const output = await new Promise((resolve, reject) => {
      htmlLoader.call({
        mode,
        getOptions: () => ({ preprocessor: (html) => html }),
        async: () => (error, code) => error ? reject(error) : resolve(code),
      }, source);
    });
    const module = { exports: '' };
    Function('require', 'module', output)(() => url, module);
    return module.exports;
  };
  const production = await render('production');
  const development = await render('development');
  assert.match(production, /\{\{#if visible\}\}/);
  assert.match(production, /\{\{\/if\}\}/);
  assert.doesNotMatch(production, /remove me/);
  assert.match(production, /<style>\.example\{color:red\}<\/style>/);
  assert.doesNotMatch(production, /1 \+ 2/);
  assert.match(development, /<!-- remove me -->/);
  for (const html of [production, development]) {
    const main = parse5.parseFragment(html).childNodes[0];
    const img = main.childNodes.find((node) => node.tagName === 'img');
    const meta = main.childNodes.find((node) => node.tagName === 'meta');
    const svg = main.childNodes.find((node) => node.tagName === 'svg');
    const use = svg.childNodes.find((node) => node.tagName === 'use');
    assert.equal(img.attrs.find((attr) => attr.name === 'src').value, url);
    assert.equal(meta.attrs.find((attr) => attr.name === 'content').value,
      `name="Task";icon-uri=${url};action-uri=/page`);
    assert.equal(svg.attrs.find((attr) => attr.name === 'viewBox').value, '0 0 1 1');
    assert.equal(use.attrs.find((attr) => attr.name === 'href').value, `${url}#symbol`);
  }
});

test('HTML asset resolution reports missing files', async (t) => {
  const root = fixture(t);
  const webpack = createRequire(import.meta.url)('webpack');
  write(path.join(root, 'src/scripts/index.js'), "import '../page.html';\n");
  write(path.join(root, 'src/page.html'), '<img src="./missing.png">');
  await assert.rejects(build(webpack, createBuildConfig('development', { rootDir: root })),
    /Can't resolve '\.\/missing\.png'/);
  write(path.join(root, 'src/page.html'), '<img srcset="./missing.png nope">');
  await assert.rejects(build(webpack, createBuildConfig('development', { rootDir: root })),
    /Invalid srcset descriptor "nope"/);
  write(path.join(root, 'src/page.html'), '<img src="">');
  await assert.rejects(build(webpack, createBuildConfig('development', { rootDir: root })),
    /HTML asset URL must be non-empty/);
});

test('nested include changes invalidate cached HTML and emitted assets', async (t) => {
  const root = fixture(t);
  const webpack = createRequire(import.meta.url)('webpack');
  const src = path.join(root, 'src');
  write(path.join(src, 'scripts/index.js'), "import html from '../page.html'; console.log(html);\n");
  write(path.join(src, 'page.html'), '<include src="first.html"></include>');
  write(path.join(src, 'first.html'), '<include src="second.html"></include>');
  const nested = path.join(src, 'second.html');
  write(nested, '<img src="./first.png">');
  write(path.join(src, 'first.png'), 'first');
  write(path.join(src, 'second.png'), 'second');
  const config = createBuildConfig('development', { rootDir: root, clean: true });
  config.cache.cacheDirectory = path.join(root, 'cache');
  await build(webpack, config);
  assert.equal(fs.readFileSync(path.join(root, 'build/images/first.png'), 'utf8'), 'first');
  write(nested, '<img src="./second.png">');
  await build(webpack, config);
  assert.equal(fs.readFileSync(path.join(root, 'build/images/second.png'), 'utf8'), 'second');
  assert.equal(fs.existsSync(path.join(root, 'build/images/first.png')), false);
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
    ['CHANGELOG.md', 'README.md', 'loaders/html-loader/index.js', 'package.json',
      'plugins/remove-empty-scripts/index.js', 'webpack.config.js']);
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
  write(path.join(src, 'partial.html'), '<span>Included template</span><img src="./portable.png">');
  write(path.join(src, 'portable.png'), 'portable image');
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
    // Disable consumer loader lookup to verify that package-owned paths resolve.
    config.resolveLoader = { modules: [] };
    config.plugins.push(new CopyWebpackPlugin({
      patterns: [{ from: '**/*.php', context: src }],
    }));
  }
  await build(webpack, configs);
  for (const filename of ['index.js', 'index.css', 'index.js.map', 'index.css.map',
    'index.min.js', 'index.min.css', 'colorschemes/theme.css', 'colorschemes/theme.min.css', 'fonts/marker.svg',
    'images/portable.png']) {
    assert.ok(fs.existsSync(path.join(output, filename)), filename);
  }
  assert.equal(fs.existsSync(path.join(output, 'stale.txt')), false);
  assert.equal(fs.readFileSync(path.join(output, 'modules/Example.php'), 'utf8'), phpSource);
  assert.equal(fs.readFileSync(path.join(output, 'images/portable.png'), 'utf8'), 'portable image');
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
