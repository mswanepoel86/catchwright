# Catchwright docs

The documentation site, built with [Astro Starlight](https://starlight.astro.build/) and published
to GitHub Pages by `.github/workflows/docs.yml`.

```sh
npm ci
npm run dev     # preview at http://localhost:4321/catchwright/
npm run build   # type check and build to dist/
```

Pages are Markdown files in `src/content/docs/`. Add a new page to the sidebar in `astro.config.mjs`.

## Reusing this for another project

1. Copy this `docs/` folder and `.github/workflows/docs.yml` into the new repository.
2. Edit `site.config.mjs`: title, description, owner and repo name.
3. Replace the pages in `src/content/docs/` and the sidebar in `astro.config.mjs`.
4. Once the repository is public, set **Settings > Pages > Source** to **GitHub Actions**. The next
   push to main publishes the site at `https://<owner>.github.io/<repo>/`.
