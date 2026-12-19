# Catchwright docs

The documentation site, built with [Astro Starlight](https://starlight.astro.build/) and published
to GitHub Pages by `.github/workflows/docs.yml`.

```sh
npm ci
npm run dev     # preview at http://localhost:4321/catchwright/
npm run build   # check, build to dist/, then check every link
```

Pages are Markdown files in `src/content/docs/`. Add a new page to the sidebar in `astro.config.mjs`.
The contributing page explains the page types and the writing style.

`npm run build` runs three checks besides the build itself:

- `astro check`, which fails on any error or warning;
- `scripts/check-reference.mjs`, which fails when the CLI or configuration reference misses an
  option or key from `../src/cli.ts` or `../src/config.ts`, or shows a wrong default;
- `scripts/check-links.mjs`, which fails when a link between pages or to a heading doesn't resolve.

## Reusing this for another project

1. Copy this `docs/` folder and `.github/workflows/docs.yml` into the new repository.
2. Edit `site.config.mjs`: title, description, owner and repo name.
3. Replace the pages in `src/content/docs/` and the sidebar in `astro.config.mjs`. Delete
   `scripts/check-reference.mjs` and its step in `package.json`, which read Catchwright's source.
4. Once the repository is public, set **Settings > Pages > Source** to **GitHub Actions** and add
   the repository variable `PUBLISH_DOCS` with the value `true` (**Settings > Secrets and
   variables > Actions > Variables**). The next push to main publishes the site at
   `https://<owner>.github.io/<repo>/`.
