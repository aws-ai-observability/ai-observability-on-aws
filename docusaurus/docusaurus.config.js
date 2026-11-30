// @ts-check
// `@type` JSDoc annotations allow editor autocompletion and type checking
// (when paired with `@ts-check`).
// There are various equivalent ways to declare your Docusaurus config.
// See: https://docusaurus.io/docs/api/docusaurus-config

import {themes as prismThemes} from 'prism-react-renderer';

/** @type {import('@docusaurus/types').Config} */
const config = {
  title: 'AWS AI Observability',
  tagline: 'Understand your systems. Build more reliable ones.',
  favicon: 'img/aiops-mark.svg',

  // Set the production url of your site here
  url: 'https://aws-ai-observability.github.io',
  // Set the /<baseUrl>/ pathname under which your site is served
  // For GitHub pages deployment, it is often '/<projectName>/'
  // Keep the local operations server's path; Pages sets its repository path.
  baseUrl: process.env.SITE_BASE_URL || '/observability-best-practices/',

  // GitHub pages deployment config.
  // If you aren't using GitHub pages, you don't need these.
  organizationName: 'aws-ai-observability',
  projectName: 'aws-ai-observability.github.io',

  trailingSlash: true,
  onBrokenLinks: 'warn',
  onBrokenMarkdownLinks: 'warn',

  // Even if you don't use internationalization, you can use this field to set
  // useful metadata like html lang. For example, if your site is Chinese, you
  // may want to replace "en" with "zh-Hans".
  // Publish in English only; translation sources remain available for future use.
  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
    localeConfigs: {
      en: {
        label: 'English',
      },
    },
  },

  // Counts views of catalog entries and lessons on the production site (scripts/page-views.py).
  clientModules: [require.resolve('./src/clientModules/pageViews.js')],

  presets: [
    [
      'classic',
      /** @type {import('@docusaurus/preset-classic').Options} */
      ({
        docs: {
          routeBasePath: '/',
          sidebarPath: './sidebars.js',
          //path: 'docs',
          include: ['solutions/**/*.{md,mdx}', 'events/**/*.{md,mdx}'],
          exclude: ['**/_catalog/**'],
        },
        
        theme: {
          customCss: './src/css/custom.css',
        },
      
      }),
    ],
   

  ],

  plugins: [
     [
       '@docusaurus/plugin-content-docs',
       {
         id: 'learn',
         path: 'docs-learn',
         routeBasePath: 'learn',
         sidebarPath: require.resolve('./sidebarsLearn.js'),
       },
     ],

     // Consolidated or removed entries keep their published URLs working.
     // eks-container-insights merged into eks-infrastructure, which now covers
     // Container Insights, the CloudWatch managed collector, and AMP as three
     // documented paths. distributed-tracing was removed in favor of the APM guide.
     [
       '@docusaurus/plugin-client-redirects',
       ({
         redirects: [
           { from: '/solutions/eks-container-insights', to: '/solutions/eks-infrastructure' },
           { from: '/solutions/distributed-tracing', to: '/solutions/apm-implementation-guide' },
         ],
       }),
     ],
   
     [
       require.resolve("@easyops-cn/docusaurus-search-local"),
       ({
         //docsDir: "docs",
         // Filename hashing avoids query-string redirects with trailingSlash.
         hashed: 'filename',
         indexPages: true,
         language: ["en", "ja", "ko"],
         indexBlog: false,
       }),
     ],

     // APM docs (converted from cw-apm-docs) served under /apm/
     [
       '@docusaurus/plugin-content-docs',
       /** @type {import('@docusaurus/plugin-content-docs').Options} */
       ({
         id: 'apm',
         path: 'docs-apm',
         routeBasePath: 'apm',
         sidebarPath: require.resolve('./sidebarsApm.js'),
       }),
     ],
   ],
  themeConfig:
    /** @type {import('@docusaurus/preset-classic').ThemeConfig} */
    ({
      navbar: {
        title: 'AWS AI Observability',
        logo: {
          alt: '',
          src: 'img/aiops-mark.svg',
        },
        items: [
          {to: '/learn/', label: 'Learn', position: 'left'},
          {to: '/solutions/', label: 'AWS Solutions', position: 'left'},
          {label: 'AIOps', position: 'left', items: [
            {label: 'AWS AIOps guidance', to: '/solutions/cw-omni-guide/'},
            {label: 'AI workload monitoring', to: '/solutions/genai-observability/'},
            {label: 'AI workload workspace', to: '/ai-workloads/'},
            {label: 'Platform health', to: '/platform/'},
            {label: 'Incident walkthrough', to: '/learn/checkout-incident/'},
          ]},
          {label: 'Tools', position: 'left', items: [
            {label: 'Agent telemetry toolkit', to: '/solutions/agentic-observability-toolkit/'},
            {label: 'Quickstart', href: 'https://github.com/aws-ai-observability/dev-tools/blob/main/docs/quickstart.md'},
            {label: 'Python SDK and CLI (PyPI)', href: 'https://pypi.org/project/agentic-observability-aws/'},
            {label: 'TypeScript SDK (npm)', href: 'https://www.npmjs.com/package/agentic-observability-aws'},
            {label: 'Source on GitHub', href: 'https://github.com/aws-ai-observability/dev-tools'},
          ]},
          {to: '/investigate/', label: 'Investigate', position: 'left'},
          {to: '/incidents/', label: 'Incidents', position: 'left'},
          {type: 'custom-siteViews', position: 'right'},
          {
            href: 'https://awsworkshop.io/cloudops?trk=d12ac22e-c3d0-4081-9e94-e2f911079e70&sc_channel=el',
            position: 'right',
            label: 'Events',
          },
          {
            href: 'https://github.com/aws-ai-observability/aws-ai-observability.github.io',
            label: 'GitHub',
            position: 'right',
          },
        ],
      },
      docs: {
        sidebar: {
          hideable: true,
          autoCollapseCategories: true,
        }
      },
      colorMode: {
          defaultMode: 'light',
          disableSwitch: false,
          respectPrefersColorScheme: true,
      },  
      footer: {
        style: 'dark',
        links: [
          {title: 'Build your understanding', items: [
            {label: 'Foundations', to: '/learn/foundations/'},
            {label: 'Learning tracks', to: '/learn/'},
            {label: 'Glossary', to: '/learn/glossary/'},
          ]},
          {title: 'Put it into practice', items: [
            {label: 'Investigation workspace', to: '/investigate/'},
            {label: 'AWS solutions', to: '/solutions/'},
            {label: 'OpenTelemetry lab', to: '/learn/instrumentation-lab/'},
            {label: 'Incident walkthrough', to: '/learn/checkout-incident/'},
            {label: 'AI workload observability', to: '/solutions/genai-observability/'},
            {label: 'Agent telemetry toolkit', to: '/solutions/agentic-observability-toolkit/'},
          ]},
          {title: 'Keep exploring', items: [
            {label: 'OpenTelemetry', href: 'https://opentelemetry.io/docs/'},
            {label: 'AWS Observability Best Practices', href: 'https://aws-observability.github.io/observability-best-practices/'},
            {label: 'Contribute on GitHub', href: 'https://github.com/aws-ai-observability/aws-ai-observability.github.io'},
          ]},
        ],
        copyright: 'AWS AI Observability · Based on the open-source <a href="https://aws-observability.github.io/observability-best-practices/" target="_blank" rel="noopener noreferrer">AWS Observability Best Practices</a> guide (<a href="https://github.com/aws-observability/observability-best-practices/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">MIT-0 license</a>).',
      },
      prism: {
        theme: prismThemes.github,
        darkTheme: prismThemes.dracula,
      },
    }),
};

export default config;
