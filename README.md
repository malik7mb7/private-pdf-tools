# private-pdf-tools

Merge, split, compress and sign PDF files in your browser, in Arabic or English, without uploading them to a server.

![Screenshot of the Sign tab in English: a typed signature "Sami Haddad" in blue, placed above the signature line on page 2 of a sample agreement, with a notice that it is not a digital signature](docs/screenshot.png)

## Why private-pdf-tools

Contracts, identity papers and invoices often need a small change, and many online services ask you to upload them first. This project does the work inside the browser tab on your own device.

- **Four tools.** Merge, split, compress and sign.
- **Arabic and English.** The Arabic interface is laid out right to left. The page remembers the language you choose.
- **No account and no build step.** The app is static HTML, CSS and JavaScript modules, with its libraries included in the repository.
- **Requests blocked by policy.** The page's security policy blocks its scripts from sending requests. You can check this yourself, as described [below](#checking-that-nothing-is-uploaded).

## Requirements

- A current web browser.
- Node.js 22 or newer for the included local server and the tests. Any other static web server also works. There are no packages to install.

## Quick start

```bash
git clone https://github.com/malik7mb7/private-pdf-tools.git
cd private-pdf-tools
npm start
```

The terminal shows:

```text
> private-pdf-tools@0.1.0 start
> node scripts/serve.mjs

Open http://127.0.0.1:8096/
```

Open that address in your browser. The server accepts connections from your own computer and serves the app's files. To use another port, set the `PORT` environment variable.

The default port is 8096, not the common 8080. The browser keeps saved settings, such as the interface language, per address (host and port). With a port of its own, this app does not share them with other apps that you run on `127.0.0.1`.

The page must be served over HTTP. Opening `index.html` as a file does not work, because browsers block JavaScript modules there.

To host the app elsewhere, copy `index.html`, `app/`, `css/` and `vendor/` to a static host that serves `.js` and `.mjs` files as JavaScript.

## Usage

| Tab | What you do | What you get |
|---|---|---|
| Merge | Choose two or more files and put them in order. | One file. Page sizes and rotation are kept. |
| Split | Choose a file and the pages you want. | One file of chosen pages, one file for each range, or one file for each page. |
| Compress | Choose a file and a level. | A smaller file, or a message that no smaller file could be made. |
| Sign | Draw or type a signature and place it on a page. | A copy of the file with the picture on that page. |

### Page ranges

In the Split tab, separate pages and ranges with commas. Arabic-Indic digits are accepted.

For a 10-page file named `report.pdf`, the input `1-3, 5, 8-` gives:

| Choice | Result |
|---|---|
| One file with the chosen pages | `report-pages.pdf` with pages 1, 2, 3, 5, 8, 9 and 10 |
| One file for each part between commas | `report-1-3.pdf`, `report-5.pdf` and `report-8-10.pdf` |

Several results can be downloaded one by one or together as `report-split.zip`. One split makes at most 500 files. Results too large for one ZIP file (4 GB) are offered one by one.

### What a split file contains

A split file that leaves pages out is built from the chosen pages only:

- Each page gets its own list of pictures, forms and fonts, limited to what its content names.
- Values of form fields that have no box on a chosen page are removed.
- Notes and other annotations that no chosen page shows are removed, also when something on a chosen page points to them.
- Private application data and thumbnails of pages are removed.
- If the content of a chosen page cannot be read, no file is made. The same applies when a page's content unpacks to more than 100 MB, or all the content one split reads unpacks to more than 1000 MB.

Splitting is **not redaction**. Everything on a chosen page stays, including what lies outside the visible area or on a hidden layer. A font shared between pages is kept whole.

## What compression can and cannot do

| Level | What it does |
|---|---|
| Without loss | Packs uncompressed data, removes unused objects and uses object streams. The saving is often small. |
| Balanced | Also re-encodes JPEG pictures at good quality, with the longer side limited to 2200 pixels. |
| Smallest | Also re-encodes JPEG pictures at lower quality, with the longer side limited to 1400 pixels. |

- **Can shrink:** JPEG pictures in 8-bit grey or RGB (most photographs and many scans), uncompressed data, and objects that nothing uses.
- **Cannot shrink, or very little:** text, embedded fonts, vector drawings, black-and-white fax and JBIG2 scans, JPEG 2000 pictures, PNG-style (Flate) pictures, CMYK and indexed-colour pictures, and pictures above 40 megapixels.
- The Balanced and Smallest levels lower picture quality. Keep the original file.
- A picture is replaced when the new one is at least 5% smaller. If the whole result is not smaller, no file is offered.

Many PDF files are already compressed and will not get smaller.

## What "Sign" means

The Sign tab places a **picture** of a drawn or typed signature on one page. It is **not a cryptographic (digital) signature**. It does not identify the signer, it does not protect the file from later changes, and anyone can copy the picture. Whether such a signature is accepted depends on the people involved and the law that applies.

Where the picture would lie under a note or a form field, it is added as a stamp annotation on top of it, so that it stays visible. Elsewhere it becomes part of the page.

The signed copy is written anew. Objects that nothing in the file uses any more, such as parts that an earlier edit removed but left inside the file, are not written again.

Typed signatures use fonts installed on your device, so the same name can look different on another computer.

## Checking that nothing is uploaded

`index.html` sets this Content Security Policy, which the browser enforces:

```text
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'
```

`connect-src 'none'` blocks `fetch`, `XMLHttpRequest`, WebSocket and beacon requests. Scripts, styles and pictures cannot be loaded from other sites, and forms cannot be submitted.

A Content Security Policy is not a full network barrier. It does not stop a script from opening another address in the browser, and it does not cover WebRTC. The app's own code does neither, and it is short enough to read.

To see it for yourself:

1. Open the developer tools of your browser and select the network panel.
2. Load the page, then choose a file and run a tool.
3. The requests to the server are for the app's own files, and none of them carries your file. The preview library is loaded the first time you use the Sign tab. Entries that begin with `blob:` or `data:` stay inside the browser.

The policy describes the page as published here. If someone else hosts a copy, they can change the files, so check the copy you use or run your own. Browser extensions are outside the control of the page.

## Limits

- **Layers:** merge and split make every layer visible, including hidden ones. The app warns you.
- **Filled forms:** some files leave the viewer to draw the values (`NeedAppearances`, or fields without an appearance). Those values disappear after merge or split. The app warns you; print such a file to PDF first.
- **Preview:** no character maps (CMaps) or substitute fonts are included, so some text, mostly Chinese, Japanese and Korean, can be missing or wrong in the Sign preview. The saved file is not affected.
- **Merge and split drop** bookmarks, document properties, attachments, named destinations, the accessibility tag structure and the form definition. Form fields stop being fillable. Links that use named destinations stop working.
- **Encrypted files are refused**, including files that carry restrictions without an opening password. The app does not ask for passwords.
- **Damaged files** are refused. A file that can be read by skipping broken parts is accepted with a warning.
- **Size:** at most 300 MB for each file and 500 MB for one merge. A notice appears for a file, or a merge, above 100 MB. A large file can use up the browser's memory before it reaches these limits. So can a small file that was made to unpack into a very large amount of data, while it is being opened.
- **Digital signatures:** any change made here makes an existing digital signature invalid. The app warns you.
- PDF/A and other conformance levels are not preserved or checked.
- Large files can make the page stop responding for a while, and there is no cancel button.
- A policy set inside the page cannot stop other sites from framing it. The included server sends a `frame-ancestors` header; another host should send one too.
- Not included: cryptographic signatures, adding or removing passwords, OCR, rotating or reordering pages inside a file, PDF to image, filling forms and offline installation.

## Development

```bash
npm test
```

The end of the output:

```text
ℹ tests 101
ℹ suites 0
ℹ pass 101
ℹ fail 0
```

The tests cover the PDF operations, the translations, the local server, the security policy and the checksums of the vendored files. They run in Node.js and do not replace a check of the interface in a browser. CI runs them on Ubuntu and Windows with Node.js 22 and 24; there is no browser job and macOS is not tested.

To check that the vendored bundles are the files published on npm, run `node scripts/verify-vendor.mjs`. It downloads the source tarballs, so it needs a network connection and is not part of `npm test`. See [vendor/README.md](vendor/README.md).

## Contributing

Bug reports and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before you start, and see [CHANGELOG.md](CHANGELOG.md) for what changed. Do not attach private documents to an issue. For security problems, follow [SECURITY.md](SECURITY.md).

## License

The app's own code is MIT. See [LICENSE](LICENSE).

The libraries in `vendor/` keep their own licences:

| Library | Used for | Licence |
|---|---|---|
| [@cantoo/pdf-lib](https://www.npmjs.com/package/@cantoo/pdf-lib) 2.11.1 | Reading and writing PDF files | MIT |
| [pdf.js](https://www.npmjs.com/package/pdfjs-dist) 6.5.438 | Page preview in the Sign tab | Apache-2.0 |

These bundles also contain other components under their own licences, including JBIG2 and OpenJPEG decoders and, inside pdf-lib, encryption and stream code taken from pdf.js. Sources, integrity values and licence texts are listed in [vendor/README.md](vendor/README.md).

Made by [malik7mb7](https://malik7mb7.com/en/).
