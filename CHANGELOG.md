# Changelog

All notable changes to private-pdf-tools are listed here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-11

### Added

- Merge, split, compress and sign PDF files in the browser, without uploading them.
- Arabic and English interface with right-to-left layout. The Arabic title is «أدوات PDF على جهازك».
- Clear messages for encrypted, damaged and very large files.
- Split files carry only what the chosen pages use: no form values of other pages, nothing that a push button icon or another object reaches through a shared dictionary, and no annotations that no kept page shows.
- Split stops with its own message when content unpacks to more than 100 MB for one page, or 1000 MB for one split.
- Warnings when merge or split would show hidden layers or lose filled form values.
- A signed copy carries only the objects the file uses.
- The merge list keeps the keyboard focus after a file is moved or removed, and its buttons name their file to screen readers. While files are still loading, its buttons stay off, so an early click cannot clear the notices of the files already loaded.
- Output file names lose direction marks, the Arabic letter mark and line separators.
- A local server for this computer (`npm start`) on `127.0.0.1:8096`, a port of its own, that forbids other sites from framing the page.
- `scripts/verify-vendor.mjs`, run by hand, compares the vendored bundles byte for byte with the npm tarballs.
