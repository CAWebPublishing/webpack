# @caweb/webpack

Shared ESM Webpack configuration with portable project paths, package-resolved
loaders, and dual development/production assets.

## Installation

```bash
npm install --save-dev @caweb/webpack
```

This package provides Webpack, Webpack CLI, loaders, Babel compiler and presets,
Sass, and minimizers as dependencies. npm normally makes dependency executables
available to project scripts; other package managers or installation layouts may
require directly declaring Webpack and Webpack CLI to expose their executables or
avoid duplicate versions.

The configuration uses Sass 2, parse5 8, and Webpack CLI 8.
Consumers upgrading from earlier versions should verify their Sass sources,
HTML handling, and CLI configuration against these major-version changes.

### HTML includes and templates

HTML files can include files relative to the project's source directory:

```html
<include src="partials/greeting.html" locals='{"name":"Danny","show":true}'></include>
```

The included file can use Handlebars when `locals` contains JSON:

```html
{{#if show}}<p>Hello, {{name}}!</p>{{/if}}
```

Includes can be nested and are watched for changes. JSON locals can also be
placed inside the `<include>` element. Without locals, included content is left
unrendered so its template expressions remain intact. Missing files, invalid
JSON, and circular includes fail the build.

The package-owned HTML loader resolves local asset URLs in supported HTML and
SVG attributes through Webpack, including `srcset` candidates. Relative URLs
are resolved from the importing HTML file after include expansion. External,
data, and fragment URLs remain unchanged. Root-relative URLs use Webpack's
resolver, and HTML-referenced images and SVGs are emitted under `images/`.
Production HTML is minified with `@minify-html/node`, preserving template
expressions. Its native binaries support macOS and Linux on ARM64 and x64,
and Windows on x64; production HTML builds require a supported platform and
the corresponding optional platform package to be installed.

This replaces PostHTML expressions: use Handlebars blocks such as `{{#if}}`
and `{{#each}}` instead of `<if>` and `<each>`. Arbitrary JavaScript expressions
in `{{ ... }}` are not supported; prepare values in the locals instead.

### npm install scripts

Sass optionally uses `@parcel/watcher`, which has an install script. npm 12
blocks dependency install scripts unless the installing project approves them;
the approval in this repository does not apply to consuming projects. The
watcher may work without running its script when a prebuilt binary is available.

To review pending scripts in your project, run `npm install-scripts ls`. If you
decide to approve the watcher after reviewing it, run
`npm install-scripts approve @parcel/watcher`. npm records the approved version
in your project's `package.json`; future versions may require another review.

## Project configuration

```js
// webpack.config.js in the consuming project
import { fileURLToPath } from 'node:url';
import createConfig from '@caweb/webpack';

export default (env, argv) => createConfig({
  ...env,
  rootDir: fileURLToPath(new URL('.', import.meta.url)),
}, argv);
```

Run Webpack from the consuming project using `npm exec` or an npm script:

```bash
npm exec -- webpack build
npm exec -- webpack build --mode development
npm exec -- webpack build --mode production --no-output-clean
```

The default export accepts project options as its first argument:

| Option | Default | Behavior |
| --- | --- | --- |
| `rootDir` | `process.cwd()` | Project root and Webpack context. |
| `srcDir` | `src` | Resolved relative to `rootDir`; absolute paths also work. |
| `outputDir` | `build` | Resolved relative to `rootDir`; absolute paths also work. |
| `entry` | `src/scripts/index.js` plus color schemes | Standard Webpack entry value, resolved through the project context. Explicit entries replace the default entry map. |
| `clean` | `true` | Clean before development or a single-mode build; production in a dual build does not clean. Cleaning the project root or an ancestor is rejected. |

For a project with a different layout:

```js
export default (env, argv) => createConfig({
  ...env,
  rootDir: fileURLToPath(new URL('.', import.meta.url)),
  srcDir: 'source',
  outputDir: 'build',
  entry: { builder: './source/index.js' },
}, argv);
```

Without an explicit mode, the production compiler depends on the development
compiler. Both asset sets remain in the output directory:

- Development: `[name].js`, `[name].css`, and source maps.
- Production: `[name].min.js` and `[name].min.css`, without comments, source maps,
  or license sidecars.

The existing React externals, ES-module output, aliases, asset rules, and default
color-scheme discovery are retained. CSS-only entries, including custom CSS or
SCSS entries, emit stylesheets without unnecessary JavaScript entry scripts.
Entries containing JavaScript, styles with JavaScript exports (such as CSS
modules), and style entries needed by another entry through `dependOn` retain
their scripts. This package does not supply React, Bootstrap, or Divi runtime
packages.

Production CSS uses Webpack's native CSS minifier, including optimization of
embedded SVG data URLs. Minified output may differ from earlier cssnano output.

### Persistent build cache

Development and production use separate filesystem caches under the consuming
project's `node_modules/.cache/caweb-webpack/`, outside the default `build/`
output. Subsequent builds reuse unchanged compilation work, including across
separate Webpack processes. Cold builds still perform the full compilation.

The cache tracks the shared configuration, its cleanup plugin and package
manifest, existing project `webpack.config.js`, `.cjs`, and `.mjs`
configurations, the project manifest, and npm, pnpm, or Yarn lockfiles. Source
dependencies are tracked by Webpack and its loaders. When adding custom
configuration files, include them in
`cache.buildDependencies.config` in the final Webpack configuration.

Keep the cache directory outside custom output directories that are cleaned.
Projects can override standard Webpack `cache` settings or set `cache: false`.
CI can restore this directory between runs; key the saved cache by operating
system, Node version, and dependency lockfile. Webpack validates restored cache
dependencies before reusing compilation results.

## Named exports

`createBuildConfig(mode, options)` creates one configuration; its `clean` default
is `false`. The reusable helpers remain available:

- `createSharedResolve`
- `createHtmlRule`
- `createScssRule`
- `createAssetRules`
- `createMarkdownRule`
- `getSharedModuleRules`
- `createStorybookWebpackFinal`
- `CopyWebpackPlugin` (provided by this package, not enabled in the base config)

Projects can opt into copying files without installing `copy-webpack-plugin`
directly:

```js
import { CopyWebpackPlugin } from '@caweb/webpack';

export default {
  plugins: [
    new CopyWebpackPlugin({
      patterns: [{ from: '**/*.php', context: 'src', noErrorOnMissing: true }],
    }),
  ],
};
```

Helper defaults refer to the current working directory, not the installed
package. `createStorybookWebpackFinal` also accepts `rootDir` and `srcDir`.
`createScssRule` accepts extra Sass paths through `sassOptions.loadPaths`.

## Validation

```bash
npm test
```

## Publishing

The GitHub Actions workflow runs tests for pushes to `main` and pull requests.
After tests pass on `main`, it publishes the package to npm and creates a GitHub
Release and a version-named branch for that commit. Existing version branches
are left unchanged. Prerelease versions use the npm `beta` tag and are
marked as GitHub prereleases; stable versions use `latest`. Publishing requires
npm trusted publishing configured for the `publish.yml` workflow, with direct
`npm publish` allowed.

Each publish requires a new package version; npm rejects versions that already
exist. If npm publishing succeeds but GitHub Release creation fails, rerun the
failed release job rather than publishing the version again.
