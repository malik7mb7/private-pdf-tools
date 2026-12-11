# Changelog

All notable changes to private-pdf-tools are listed here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Merge, split, compress and sign PDF files in the browser, without uploading them.
- Arabic and English interface with right-to-left layout.
- Clear messages for encrypted, damaged and very large files.
- Split files carry only what the chosen pages use, without the form values of other pages.
- Warnings when merge or split would show hidden layers or lose filled form values.
- A local server for this computer (`npm start`).

### Fixed

- Split no longer carries the content of other pages through a push button icon or another object with resources of its own that lists a shared dictionary.
- Split and merge drop annotations that no kept page shows, such as a note of another page that a reply points to.
- Split refuses content that unpacks to more than 100 MB for one page, or 1000 MB for one split, instead of freezing the tab.
- A signed copy no longer carries objects that nothing in the file uses, such as pages that an earlier edit removed.
- The merge list keeps the keyboard focus after a file is moved or removed, and its buttons name their file to screen readers.
- The local server forbids other sites from framing the page.
- Output file names also lose the Arabic letter mark and line separators.
