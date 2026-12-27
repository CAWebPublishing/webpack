/**
 * Remove unnecessary JavaScript from CSS-only entries and license sidecars.
 */
export default class RemoveStyleEntryScriptsPlugin {
  /**
   * Register the asset cleanup on each compilation.
   *
   * @param {import('webpack').Compiler} compiler Webpack compiler.
   * @returns {void}
   */
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('RemoveStyleEntryScriptsPlugin', (compilation) => {
      compilation.hooks.processAssets.tap(
        {
          name: 'RemoveStyleEntryScriptsPlugin',
          stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_INLINE,
        },
        (assets) => {
          // Entries referenced by dependOn must retain their JavaScript chunks.
          const dependedOn = new Set(
            [...compilation.entries.values()].flatMap(({ options }) => options.dependOn || [])
          );
          for (const [name, entry] of compilation.entries) {
            // CSS modules with exports and mixed entries still need JavaScript.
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
            // A shared entry chunk cannot be removed without affecting other entries.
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
