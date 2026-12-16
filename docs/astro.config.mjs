// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import site from './site.config.mjs';

const repoUrl = `https://github.com/${site.owner}/${site.repo}`;

// GitHub Pages serves a project site at https://<owner>.github.io/<repo>/.
// SITE_URL and BASE_PATH override that, for a custom domain or a local preview.
export default defineConfig({
  site: process.env.SITE_URL ?? `https://${site.owner}.github.io`,
  base: process.env.BASE_PATH ?? `/${site.repo}`,
  integrations: [
    starlight({
      title: site.title,
      description: site.description,
      social: [{ icon: 'github', label: 'GitHub', href: repoUrl }],
      editLink: { baseUrl: `${repoUrl}/edit/main/${site.docsDir}/` },
      lastUpdated: true,
      sidebar: [
        { label: 'Start here', items: ['overview', 'getting-started', 'how-it-works'] },
        { label: 'Reference', items: ['languages', 'configuration'] },
        { label: 'Evidence', items: ['proof'] },
        { label: 'Project', items: ['licensing', 'contributing'] },
      ],
    }),
  ],
});
