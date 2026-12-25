# Changelog

Notable changes follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed
- Allow the package-consumption test to fetch dependencies when npm's cache is empty.

### Removed
- Remove the unused `.distignore`; npm package contents are controlled by the `files` list.

### Added
- Document the "Commit Changes" workflow for Conventional Commits and pushing to the current upstream branch.
- Add repository Copilot instructions for tests, changelogs, builds, and Conventional Commit messages.
- Provide `copy-webpack-plugin` as a dependency and public `CopyWebpackPlugin` export for opt-in consumer configurations without enabling it in the base.
- Version the portable configuration as 3.0.0 to distinguish its API from the previous 2.x package.
- Portable project-root, source, output, and entry options for the shared configuration.
- Public ESM exports and installable build-tool dependencies.
- Package-relative loader and Babel preset resolution.
- Explicit ordering for dual builds and protection against cleaning the project root.

### Changed
- Test pushes and pull requests; on pushes to main, publish to npm with a beta tag for prereleases and create a GitHub release after successful publication.
- Disable the legacy plugin publishing workflow while retaining its configuration.
- Provide Webpack and Webpack CLI as dependencies instead of requiring a Webpack peer and a separately installed CLI.

### Fixed
- Duplicate JavaScript minification and production license banners.
- Production JSX compilation using development-only runtime helpers.

## [2.0.17] - 2026-12-23

### Added
- Baseline package metadata for the fresh portable Webpack configuration.
