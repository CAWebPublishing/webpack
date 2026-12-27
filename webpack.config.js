import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import MiniCssExtractPlugin from 'mini-css-extract-plugin';
import Handlebars from 'handlebars';
import * as parse5 from 'parse5';
import MinimizerPlugin from 'minimizer-webpack-plugin';
import TerserPlugin from 'terser-webpack-plugin';
import * as sass from 'sass';
import webpack from 'webpack';
import RemoveStyleEntryScriptsPlugin from './plugins/remove-empty-scripts/index.js';

export { default as CopyWebpackPlugin } from 'copy-webpack-plugin';

const require = createRequire(import.meta.url);

/**
 * Resolve the consumer's project directories to absolute paths.
 *
 * @param {object} [options={}] Project directory options.
 * @param {string} [options.rootDir=process.cwd()] Consumer project root.
 * @param {string} [options.srcDir='src'] Source directory, relative to the root.
 * @param {string} [options.outputDir='build'] Output directory, relative to the root.
 * @returns {{rootDir: string, srcDir: string, outputDir: string, nodeModulesDir: string}} Resolved paths.
 */
function getProjectPaths({ rootDir = process.cwd(), srcDir = 'src', outputDir = 'build' } = {}) {
  const root = path.resolve(rootDir);
  return {
    rootDir: root,
    srcDir: path.resolve(root, srcDir),
    outputDir: path.resolve(root, outputDir),
    nodeModulesDir: path.join(root, 'node_modules'),
  };
}

/**
 * Create the aliases and extensions shared by Webpack and Storybook.
 *
 * @param {object} [options={}] Resolve options.
 * @param {string} [options.srcDir] Absolute source directory.
 * @param {Record<string, string | string[] | false>} [options.extraAliases] Additional or overriding aliases.
 * @returns {import('webpack').ResolveOptions} Shared resolve configuration.
 */
export function createSharedResolve({ srcDir = getProjectPaths().srcDir, extraAliases = {} } = {}) {
  return {
    alias: {
      '@src': srcDir,
      '@components': path.join(srcDir, 'components'),
      '@styles': path.join(srcDir, 'styles'),
      ...extraAliases,
    },
    extensions: ['.js', '.jsx', '.json'],
  };
}

/**
 * Expand source-root-relative includes and optionally render their Handlebars locals.
 *
 * @param {string} source HTML to process.
 * @param {import('webpack').LoaderContext<object>} loaderContext Context used to track files.
 * @param {string} rootDir Source root used to resolve include paths.
 * @param {Set<string>} activeFiles Real paths in the current include chain.
 * @returns {string} HTML with includes expanded.
 * @throws {Error} If an include is malformed, missing, circular, or has invalid locals.
 */
function expandHtmlIncludes(source, loaderContext, rootDir, activeFiles) {
  const tree = parse5.parseFragment(source, { sourceCodeLocationInfo: true });
  const includes = [];

  /**
   * Collect top-level include ranges, leaving their contents for recursive expansion.
   *
   * @param {import('parse5').DefaultTreeAdapterMap['node']} node Parsed HTML node.
   * @returns {void}
   */
  function collect(node) {
    if (node.tagName === 'include') {
      const location = node.sourceCodeLocation;
      const selfClosing = /\/\s*>$/.test(source.slice(location.startOffset, location.startTag.endOffset));
      if (!selfClosing && !location.endTag) {
        throw new Error(`Unclosed include in ${loaderContext.resourcePath}`);
      }
      includes.push({
        node,
        start: location.startOffset,
        end: selfClosing ? location.startTag.endOffset : location.endOffset,
      });
      if (!selfClosing) return;
    }
    for (const child of node.childNodes || []) collect(child);
    if (node.content) collect(node.content);
  }
  collect(tree);
  includes.sort((a, b) => a.start - b.start);

  let result = '';
  let previous = 0;
  for (const { node, start, end } of includes) {
    const attributes = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]));
    if (!attributes.src) throw new Error(`Include requires a src in ${loaderContext.resourcePath}`);
    const file = path.resolve(rootDir, attributes.src);
    if (!fs.existsSync(file)) {
      // Watching missing files allows a rebuild when an include is created.
      loaderContext.addMissingDependency(file);
      throw new Error(`Included file not found: ${file}`);
    }
    const realFile = fs.realpathSync(file);
    if (activeFiles.has(realFile)) throw new Error(`Circular HTML include: ${file}`);
    loaderContext.addDependency(file);
    let content = fs.readFileSync(file, 'utf8');
    const location = node.sourceCodeLocation;
    const body = location.endTag
      ? source.slice(location.startTag.endOffset, location.endTag.startOffset).trim()
      : '';
    const locals = attributes.locals || body;
    if (locals) {
      let data;
      try {
        data = JSON.parse(locals);
      } catch (error) {
        throw new Error(`Invalid include locals for ${file}: ${error.message}`, { cause: error });
      }
      content = Handlebars.compile(content)(data);
    }
    // Track real paths per branch so shared includes work but cycles do not.
    const nextActive = new Set(activeFiles);
    nextActive.add(realFile);
    result += source.slice(previous, start) +
      expandHtmlIncludes(content, loaderContext, rootDir, nextActive);
    previous = end;
  }
  return result + source.slice(previous);
}

/**
 * Configure the package-owned HTML loader and include preprocessor.
 *
 * @param {object} [options={}] HTML rule options.
 * @param {string} [options.rootDir] Source root for resolving includes.
 * @returns {import('webpack').RuleSetRule} HTML module rule.
 */
export function createHtmlRule({ rootDir = getProjectPaths().srcDir } = {}) {
  return {
    test: /\.html$/i,
    use: [
      {
        loader: fileURLToPath(new URL('./loaders/html-loader/index.js', import.meta.url)),
        options: {
          esModule: false,
          preprocessor: (source, loaderContext) =>
            expandHtmlIncludes(source, loaderContext, path.resolve(rootDir),
              new Set([fs.realpathSync(loaderContext.resourcePath)])),
        },
      },
    ],
  };
}

/**
 * Create the CSS and Sass loader chain.
 *
 * @param {object} [options={}] Loader configuration.
 * @param {string} [options.extractLoader] Style injection or extraction loader.
 * @param {string} [options.srcDir] Project source directory.
 * @param {string} [options.nodeModulesDir] Consumer node_modules directory.
 * @param {object} [options.sassOptions] Sass loader options and optional load paths.
 * @returns {import('webpack').RuleSetRule} CSS and Sass module rule.
 */
export function createScssRule({
  extractLoader = require.resolve('style-loader'),
  srcDir = getProjectPaths().srcDir,
  nodeModulesDir = getProjectPaths().nodeModulesDir,
  sassOptions = {},
} = {}) {
  const { loadPaths = [], sassOptions: customSassOptions = {}, ...loaderOptions } = sassOptions;
  const mergedLoadPaths = Array.from(
    new Set([path.join(srcDir, 'styles'), nodeModulesDir, ...loadPaths])
  );

  return {
    test: /\.s?css$/i,
    use: [
      require.resolve(extractLoader),
      require.resolve('css-loader'),
      {
        loader: require.resolve('resolve-url-loader'),
        options: { sourceMap: true },
      },
      {
        loader: require.resolve('sass-loader'),
        options: {
          implementation: sass,
          sourceMap: true,
          ...loaderOptions,
          sassOptions: {
            quietDeps: true,
            loadPaths: mergedLoadPaths,
            silenceDeprecations: [
              'global-builtin',
              'import',
              'color-functions',
              'if-function',
            ],
            ...customSassOptions,
          },
        },
      },
    ],
  };
}

/**
 * Configure emitted fonts, images, and issuer-specific SVG handling.
 *
 * @returns {import('webpack').RuleSetRule[]} Asset module rules.
 */
export function createAssetRules() {
  return [
    {
      test: /\.(woff|woff2|eot|ttf|otf)$/i,
      type: 'asset/resource',
      generator: { filename: 'fonts/[name][ext]' },
    },
    {
      test: /\.svg$/i,
      issuer: /\.(j|t)sx?$/,
      type: 'asset/inline',
    },
    {
      test: /\.svg$/i,
      issuer: /\.s?css$/i,
      type: 'asset/resource',
      generator: { filename: 'fonts/[name][ext]' },
    },
    {
      test: /\.svg$/i,
      issuer: /\.html$/i,
      type: 'asset/resource',
      generator: { filename: 'images/[name][ext]' },
    },
    {
      test: /\.(bmp|png|jpe?g|gif|webp)$/i,
      type: 'asset/resource',
      generator: { filename: 'images/[name][ext]' },
    },
  ];
}

/**
 * Import Markdown files as source strings.
 *
 * @returns {import('webpack').RuleSetRule} Markdown module rule.
 */
export function createMarkdownRule() {
  return { test: /\.md$/i, type: 'asset/source' };
}

/**
 * Assemble the HTML, Sass, asset, and Markdown rules.
 *
 * @param {object} [options={}] Options forwarded to the HTML and Sass rules.
 * @param {Parameters<typeof createHtmlRule>[0]} [options.html] HTML rule options.
 * @param {Parameters<typeof createScssRule>[0]} [options.scss] Sass rule options.
 * @returns {import('webpack').RuleSetRule[]} Shared module rules.
 */
export function getSharedModuleRules(options = {}) {
  return [
    createHtmlRule(options.html),
    createScssRule(options.scss),
    ...createAssetRules(),
    createMarkdownRule(),
  ];
}

/**
 * Create a Storybook webpackFinal callback with the shared rules and aliases.
 *
 * @param {object} [options={}] Project paths and shared-rule overrides.
 * @param {string} [options.rootDir] Consumer project root.
 * @param {string} [options.srcDir] Source directory.
 * @param {Parameters<typeof createHtmlRule>[0]} [options.html] HTML rule overrides.
 * @param {Parameters<typeof createScssRule>[0]} [options.scss] Sass rule overrides.
 * @param {Parameters<typeof createSharedResolve>[0]} [options.resolve] Resolve overrides.
 * @returns {(config: import('webpack').Configuration) => Promise<import('webpack').Configuration>} Storybook callback.
 */
export function createStorybookWebpackFinal(options = {}) {
  return async (config) => {
    const { srcDir, nodeModulesDir } = getProjectPaths(options);
    config.module = config.module || {};
    config.module.rules = config.module.rules || [];
    // Avoid applying Storybook's existing SVG/font rules to the shared source rules.
    config.module.rules = config.module.rules.map((rule) => {
      if (
        rule &&
        typeof rule === 'object' &&
        rule.test instanceof RegExp &&
        (rule.test.test('.woff2') || rule.test.test('.svg'))
      ) {
        return {
          ...rule,
          exclude: [
            ...(Array.isArray(rule.exclude) ? rule.exclude : rule.exclude ? [rule.exclude] : []),
            srcDir,
          ],
        };
      }
      return rule;
    });

    config.module.rules.push(...getSharedModuleRules({
      ...options,
      html: { rootDir: srcDir, ...options.html },
      scss: { srcDir, nodeModulesDir, ...options.scss },
    }));
    const sharedResolve = createSharedResolve({ srcDir, ...options.resolve });
    config.resolve = {
      ...config.resolve,
      alias: { ...config.resolve?.alias, ...sharedResolve.alias },
      extensions: Array.from(
        new Set([...(config.resolve?.extensions || []), ...sharedResolve.extensions])
      ),
    };
    return config;
  };
}

/**
 * Create one development or production Webpack configuration.
 *
 * @param {string} mode Webpack mode.
 * @param {object} [options={}] Consumer project and output options.
 * @param {string} [options.rootDir] Consumer project root.
 * @param {string} [options.srcDir] Source directory.
 * @param {string} [options.outputDir] Output directory.
 * @param {import('webpack').Entry} [options.entry] Explicit entries, replacing defaults.
 * @param {boolean} [options.clean=false] Whether to clean the output directory.
 * @returns {import('webpack').Configuration} Configuration for the requested mode.
 * @throws {Error} If cleaning would remove the project root or an ancestor.
 */
export function createBuildConfig(mode, options = {}) {
  const { rootDir, srcDir, outputDir, nodeModulesDir } = getProjectPaths(options);
  const isProduction = mode === 'production';
  const clean = options.clean ?? false;
  const relativeRoot = path.relative(outputDir, rootDir);
  // Never allow Webpack's output cleanup to remove the project root or its parents.
  if (clean && (relativeRoot === '' ||
      relativeRoot !== '..' && !relativeRoot.startsWith(`..${path.sep}`) && !path.isAbsolute(relativeRoot))) {
    throw new Error('outputDir must not clean the project root or an ancestor.');
  }
  const colorschemesDir = path.join(srcDir, 'styles', 'colorschemes');
  const schemeEntries = fs.existsSync(colorschemesDir)
    ? Object.fromEntries(fs.readdirSync(colorschemesDir)
      .filter((file) => file.endsWith('.scss'))
      .map((file) => [`colorschemes/${file.slice(0, -5)}`, path.join(colorschemesDir, file)]))
    : {};

  return {
    name: mode,
    mode,
    context: rootDir,
    cache: {
      type: 'filesystem',
      name: mode,
      cacheDirectory: path.join(nodeModulesDir, '.cache', 'caweb-webpack'),
      buildDependencies: {
        config: [
          fileURLToPath(import.meta.url),
          fileURLToPath(new URL('./package.json', import.meta.url)),
          fileURLToPath(new URL('./plugins/remove-empty-scripts/index.js', import.meta.url)),
          ...['webpack.config.js', 'webpack.config.cjs', 'webpack.config.mjs',
            'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']
            .map((filename) => path.join(rootDir, filename))
            .filter((filename) => fs.existsSync(filename)),
        ],
      },
    },
    entry: options.entry === undefined
      ? { index: path.join(srcDir, 'scripts', 'index.js'), ...schemeEntries }
      : options.entry,
    stats: { children: false },
    devtool: isProduction ? false : 'source-map',
    output: {
      path: outputDir,
      filename: isProduction ? '[name].min.js' : '[name].js',
      clean,
      module: true,
      library: { type: 'module' },
    },
    experiments: { outputModule: true },
    externals: {
      react: 'react',
      'react-dom': 'react-dom',
      'react/jsx-runtime': 'react/jsx-runtime',
      'react/jsx-dev-runtime': 'react/jsx-dev-runtime',
    },
    resolve: createSharedResolve({ srcDir }),
    module: {
      rules: [
        {
          test: /\.jsx?$/i,
          exclude: [/node_modules/, /\.stories\.jsx?$/i],
          use: {
            loader: require.resolve('babel-loader'),
            options: {
              presets: [
                [require.resolve('@babel/preset-env'), { targets: 'defaults' }],
                [require.resolve('@babel/preset-react'), {
                  runtime: 'automatic',
                  development: !isProduction,
                }],
              ],
            },
          },
        },
        ...getSharedModuleRules({
          html: { rootDir: srcDir },
          scss: {
            srcDir,
            nodeModulesDir,
            extractLoader: MiniCssExtractPlugin.loader,
            sassOptions: {
              sassOptions: { style: isProduction ? 'compressed' : 'expanded' },
            },
          },
        }),
      ],
    },
    optimization: {
      minimize: isProduction,
      minimizer: isProduction ? [
        new TerserPlugin({
          extractComments: false,
          terserOptions: {
            compress: { passes: 2 },
            format: { comments: false },
          },
        }),
        new MinimizerPlugin({
          test: /\.min\.css$/i,
          minify: webpack.css.cssMinify,
          minimizerOptions: {
            comments: false,
            extractComments: false,
            svg: true,
          },
        }),
      ] : [],
    },
    plugins: [
      new MiniCssExtractPlugin({ filename: isProduction ? '[name].min.css' : '[name].css' }),
      new RemoveStyleEntryScriptsPlugin(),
    ],
  };
}

/**
 * Create a single-mode configuration or ordered development and production builds.
 *
 * @param {Parameters<typeof createBuildConfig>[1]} [env={}] Project options.
 * @param {{mode?: string}} [argv={}] Webpack CLI mode.
 * @returns {import('webpack').Configuration | import('webpack').Configuration[]} Webpack configuration.
 */
export default (env = {}, argv = {}) => {
  if (argv.mode === 'development' || argv.mode === 'production') {
    return createBuildConfig(argv.mode, { ...env, clean: env.clean ?? true });
  }
  const development = createBuildConfig('development', { ...env, clean: env.clean ?? true });
  const production = createBuildConfig('production', { ...env, clean: false });
  // Production runs after development without cleaning away development assets.
  production.dependencies = [development.name];
  return [development, production];
};
