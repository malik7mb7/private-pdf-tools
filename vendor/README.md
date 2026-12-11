# Vendored libraries

The app loads these files from this folder. Nothing is fetched at run time and there is no build step. The files are copied unchanged from the official npm registry (https://registry.npmjs.org). `SHA256SUMS` holds a checksum for every vendored script, and the tests compare them.

## Files

| File | Package | License |
|---|---|---|
| `pdf-lib/pdf-lib.esm.min.js` | @cantoo/pdf-lib 2.11.1, `dist/` | MIT |
| `pdfjs/pdf.min.mjs`, `pdfjs/pdf.worker.min.mjs` | pdfjs-dist 6.5.438, `legacy/build/` | Apache-2.0 |
| `pdfjs/jbig2_nowasm_fallback.js` | pdfjs-dist 6.5.438, `wasm/` | see `pdfjs/licenses/JBIG2.txt`, `PDFJS_JBIG2.txt` |
| `pdfjs/openjpeg_nowasm_fallback.js` | pdfjs-dist 6.5.438, `wasm/` | see `pdfjs/licenses/OPENJPEG.txt`, `PDFJS_OPENJPEG.txt` |

The bundles also contain code from other packages. Their license texts are in the `licenses/` folders: culori, fflate, tslib, html-entities, node-html-better-parser, @pdf-lib/standard-fonts and @pdf-lib/upng (inside pdf-lib), and core-js (inside the legacy build of pdf.js). The pdf-lib bundle was built by its publisher, who does not record the exact versions of these inner packages. The versions below are the ones the license texts were copied from.

The pdf-lib bundle also holds code that its publisher took from other projects: the encryption and stream decoding code of Mozilla pdf.js (Apache-2.0), a decoder ported from XPDF, base64-arraybuffer, parts of pdfkit and a colour conversion by Björn Ottosson. The notices are in `pdf-lib/licenses/NOTICES.txt`.

## Source packages

| Package | License | Tarball | Integrity |
|---|---|---|---|
| @cantoo/pdf-lib@2.11.1 | MIT | https://registry.npmjs.org/@cantoo/pdf-lib/-/pdf-lib-2.11.1.tgz | `sha512-lYuRJFfXgoP8WVE8HYSeoLfDcnSXmjMLmdZS7YvmYHngbcZfiqDOruHrZBqjYizkrNa4ad1yW4WCrPYyb26T3Q==` |
| pdfjs-dist@6.5.438 | Apache-2.0 | https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-6.5.438.tgz | `sha512-vg8Pw1x+AFKy4AMDvhuWl5cOYV8d698UoEANoFFhc79hqXDnZQqnOXoxw3HG907WHOg1JYOvLhP756boddFxpA==` |
| culori@4.0.2 | MIT | https://registry.npmjs.org/culori/-/culori-4.0.2.tgz | `sha512-1+BhOB8ahCn4O0cep0Sh2l9KCOfOdY+BXJnKMHFFzDEouSr/el18QwXEMRlOj9UY5nCeA8UN3a/82rUWRBeyBw==` |
| fflate@0.8.4 | MIT | https://registry.npmjs.org/fflate/-/fflate-0.8.4.tgz | `sha512-31zLjOeUJqsPvFbeH42HtJbWsD1yuoqmx8qkBr34rC7FbWbN8R8wdFydoXLcT2zM+LjOdXZxUQ6e7lcub5vuoQ==` |
| tslib@2.9.1 | 0BSD | https://registry.npmjs.org/tslib/-/tslib-2.9.1.tgz | `sha512-a4Ux9VKuIMHsOS7ENbEq6hK2ZGYIT27Rtl0E4eD9KqwxhKiQeMZE/9xb3IdYwWaSOyIBQLExhQgXDTYoiCxnWA==` |
| html-entities@2.6.0 | MIT | https://registry.npmjs.org/html-entities/-/html-entities-2.6.0.tgz | `sha512-kig+rMn/QOVRvr7c86gQ8lWXq+Hkv6CbAH1hLu+RG338StTpE8Z0b44SDVaqVu7HGKf27frdmUYEs9hTUX/cLQ==` |
| node-html-better-parser@1.5.9 | MIT | https://registry.npmjs.org/node-html-better-parser/-/node-html-better-parser-1.5.9.tgz | `sha512-z1I5UINMezJXYL9cH3h0a9KBth2G978gSLlfkpQ+CQzzVHVQy9gpARgm9eDsz1O4gn1HtgUqjdAIYxKFZm6uHQ==` |
| @pdf-lib/standard-fonts@1.0.0 | MIT | https://registry.npmjs.org/@pdf-lib/standard-fonts/-/standard-fonts-1.0.0.tgz | `sha512-hU30BK9IUN/su0Mn9VdlVKsWBS6GyhVfqjwl1FjZN4TxP6cCw0jP2w7V3Hf5uX7M0AZJ16vey9yE0ny7Sa59ZA==` |
| @pdf-lib/upng@1.0.1 | MIT | https://registry.npmjs.org/@pdf-lib/upng/-/upng-1.0.1.tgz | `sha512-dQK2FUMQtowVP00mtIksrlZhdFXQZPC+taih1q4CvPZ5vqdxR/LKBaFg0oAfzd1GlHZXXSPdQfzQnt+ViGvEIQ==` |
| core-js@3.51.0 | MIT | https://registry.npmjs.org/core-js/-/core-js-3.51.0.tgz | `sha512-7bDKx/5jm5MxzsXxc93g6Z2+4ZsuT/MddrfRmTDJNAkWsYWHU8EVNEsBiIEWnMAMCHMmRfUEjkuo3jeNBOIHRw==` |

## Checking the files yourself

`scripts/verify-vendor.mjs` downloads the two source tarballs with `npm pack`, checks each against the integrity on the npm registry and in the table above, and compares the five vendored files byte for byte with the files in the tarballs. It needs npm, `tar` and a network connection, so it is not part of `npm test`. Run it from the project folder:

```bash
node scripts/verify-vendor.mjs
```

It prints one line per check and exits with 0 when everything matches, 1 when something differs and 2 when a step fails.

## Updating

Download the new tarball with `npm pack <name>@<version>`, check it against `npm view <name>@<version> dist.integrity`, copy the same files, update this table and `SHA256SUMS`, then run `npm test`, `node scripts/verify-vendor.mjs` and try the app in a browser. If a file moves inside the package, update `SOURCES` in the script.
