import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import MiniCssExtractPlugin from 'mini-css-extract-plugin';
import posthtmlInclude from 'posthtml-include';
import CssMinimizerPlugin from 'css-minimizer-webpack-plugin';
import TerserPlugin from 'terser-webpack-plugin';
import * as sass from 'sass';

export { default as CopyWebpackPlugin } from 'copy-webpack-plugin';

const require = createRequire(import.meta.url);

function getProjectPaths({ rootDir = process.cwd(), srcDir = 'src', outputDir = 'build' } = {}) {
  const root = path.resolve(rootDir);
  return {
    rootDir: root,
    srcDir: path.resolve(root, srcDir),
    outputDir: path.resolve(root, outputDir),
    nodeModulesDir: path.join(root, 'node_modules'),
  };
}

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

export function createHtmlRule({ rootDir = getProjectPaths().srcDir } = {}) {
  return {
    test: /\.html$/i,
    use: [
      {
        loader: require.resolve('html-loader'),
        options: { esModule: false },
      },
      {
        loader: require.resolve('posthtml-loader'),
        options: {
          plugins: [posthtmlInclude({ root: rootDir })],
        },
      },
    ],
  };
}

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
      test: /\.(bmp|png|jpe?g|gif|webp)$/i,
      type: 'asset/resource',
      generator: { filename: 'images/[name][ext]' },
    },
  ];
}

export function createMarkdownRule() {
  return { test: /\.md$/i, type: 'asset/source' };
}

export function getSharedModuleRules(options = {}) {
  return [
    createHtmlRule(options.html),
    createScssRule(options.scss),
    ...createAssetRules(),
    createMarkdownRule(),
  ];
}

export function createStorybookWebpackFinal(options = {}) {
  return async (config) => {
    const { srcDir, nodeModulesDir } = getProjectPaths(options);
    config.module = config.module || {};
    config.module.rules = config.module.rules || [];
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

class RemoveStyleEntryScriptsPlugin {
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('RemoveStyleEntryScriptsPlugin', (compilation) => {
      compilation.hooks.processAssets.tap(
        {
          name: 'RemoveStyleEntryScriptsPlugin',
          stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_INLINE,
        },
        (assets) => {
          const dependedOn = new Set(
            [...compilation.entries.values()].flatMap(({ options }) => options.dependOn || [])
          );
          for (const [name, entry] of compilation.entries) {
            if (dependedOn.has(name) || !entry.dependencies.length ||
                !entry.dependencies.every((dependency) => {
                  const module = compilation.moduleGraph.getModule(dependency);
                  if (!module || !/\.s?css(?:[?#]|$)/i.test(module.resource || '')) return false;
                  const exports = compilation.moduleGraph.getExportsInfo(module).getProvidedExports();
                  return Array.isArray(exports) && exports.length === 0;
                })) {
              continue;
            }
            const entrypoint = compilation.entrypoints.get(name);
            const chunk = entrypoint?.getEntrypointChunk();
            if (!chunk || [...compilation.entrypoints.values()].some((other) =>
              other !== entrypoint && other.chunks.includes(chunk))) {
              continue;
            }
            for (const filename of chunk.files) {
              if (/\.[cm]?js$/i.test(filename)) compilation.deleteAsset(filename);
            }
          }
          for (const filename of Object.keys(assets)) {
            if (/\.LICENSE\.txt$/i.test(filename)) compilation.deleteAsset(filename);
          }
        }
      );
    });
  }
}

export function createBuildConfig(mode, options = {}) {
  const { rootDir, srcDir, outputDir, nodeModulesDir } = getProjectPaths(options);
  const isProduction = mode === 'production';
  const clean = options.clean ?? false;
  const relativeRoot = path.relative(outputDir, rootDir);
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
        new CssMinimizerPlugin({
          test: /\.min\.css$/i,
          minimizerOptions: {
            preset: ['default', { discardComments: { removeAll: true } }],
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

export default (env = {}, argv = {}) => {
  if (argv.mode === 'development' || argv.mode === 'production') {
    return createBuildConfig(argv.mode, { ...env, clean: env.clean ?? true });
  }
  const development = createBuildConfig('development', { ...env, clean: env.clean ?? true });
  const production = createBuildConfig('production', { ...env, clean: false });
  production.dependencies = [development.name];
  return [development, production];
};
