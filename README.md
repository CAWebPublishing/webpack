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
color-scheme discovery are retained. Color-scheme scripts are removed, leaving
their CSS. This package does not supply React, Bootstrap, or Divi runtime packages.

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
Release for that commit. Prerelease versions use the npm `beta` tag and are
marked as GitHub prereleases; stable versions use `latest`. Publishing requires
npm trusted publishing configured for the workflow.

Each publish requires a new package version; npm rejects versions that already
exist. If npm publishing succeeds but GitHub Release creation fails, rerun the
failed release job rather than publishing the version again.
