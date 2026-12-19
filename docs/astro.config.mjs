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
      // Grouped by what the reader came to do: learn, finish a task, look something up, or
      // understand why. Add a new page to the group that fits it.
      sidebar: [
        { label: 'Start here', items: ['overview', 'getting-started'] },
        {
          label: 'Guides',
          items: ['use-any-agent', 'integration-tests', 'run-in-ci', 'add-your-own-standard', 'seikika', 'review-a-run', 'troubleshooting'],
        },
        {
          label: 'Reference',
          items: ['cli', 'configuration', 'languages', 'run-directory', 'library', 'standard', 'evidence/mutation/v1', 'glossary'],
        },
        {
          label: 'Explanation',
          items: [
            'how-it-works',
            'limits',
            'proof',
            { label: 'Decisions', collapsed: true, items: [{ autogenerate: { directory: 'decisions' } }] },
          ],
        },
        { label: 'Project', items: ['contributing', 'licensing'] },
      ],
    }),
  ],
});
