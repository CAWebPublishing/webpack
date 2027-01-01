# Changelog

Notable changes follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed
- Allow the package-consumption test to fetch dependencies when npm's cache is empty.

### Removed
- Remove the unused `.distignore`; npm package contents are controlled by the `files` list.

### Added
- Cache development and production compilation separately on disk, tracking shared and project configurations and dependency manifests for invalidation across build processes.
- Add repository Copilot instructions for tests, changelogs, and builds.
- Provide `copy-webpack-plugin` as a dependency and public `CopyWebpackPlugin` export for opt-in consumer configurations without enabling it in the base.
- Version the portable configuration as 3.0.0 to distinguish its API from the previous 2.x package.
- Portable project-root, source, output, and entry options for the shared configuration.
- Public ESM exports and installable build-tool dependencies.
- Package-relative loader and Babel preset resolution.
- Explicit ordering for dual builds and protection against cleaning the project root.

### Changed
- Bump the package version to 4.0.0 because production HTML minification now requires a supported native platform.
- Replace `html-minifier-terser` with `@minify-html/node` for production HTML minification.
- Bump the package version to 3.4.0.
- Document the shared configuration, package-owned plugin and loader, and test helpers with JSDoc and inline comments.
- Move the CSS-only entry cleanup plugin into `plugins/remove-empty-scripts`.
- Bump the package version to 3.3.1 and update dependency ranges to the latest releases, including major updates to parse5, Sass, and Webpack CLI.
- Replace html-loader with a package-owned loader in `loaders/html-loader` that expands includes and resolves HTML assets without its vulnerable parse5 dependency.
- Bump the package version to 3.3.0.
- Bump the package version to 3.2.0.
- Use Webpack's native CSS minifier instead of css-minimizer-webpack-plugin and its cssnano/SVGO dependency chain.
- Replace PostHTML includes with html-loader preprocessing and Handlebars templates; migrate PostHTML-specific expressions and control tags to Handlebars syntax.
- Approve the reviewed Parcel watcher install script for this project and document npm's consumer-side approval policy.
- Bump the package version to 3.1.0.
- Remove JavaScript stubs for CSS-only entries throughout the shared build, not just color schemes.
- Create a version-named branch after publishing, without changing an existing branch.
- Name the npm publishing workflow `publish.yml` consistently with shared tooling and allow Git to track workflows.
- Test pushes and pull requests; on pushes to main, publish to npm with a beta tag for prereleases and create a GitHub release after successful publication.
- Disable the legacy plugin publishing workflow while retaining its configuration.
- Provide Webpack and Webpack CLI as dependencies instead of requiring a Webpack peer and a separately installed CLI.

### Fixed
- Duplicate JavaScript minification and production license banners.
- Production JSX compilation using development-only runtime helpers.

## [2.0.17] - 2026-12-23

### Added
- Baseline package metadata for the fresh portable Webpack configuration.
