# AWS Observability Best Practices

## Welcome

This is the source for the [AWS Observability Best Practices site](https://aws-observability.github.io/observability-best-practices/). Everyone is welcome to contribute here, not just AWS employees!

## How to run/develop this site

This website is built using [Docusaurus](https://docusaurus.io/), a modern static website generator.
You need to install [npm](https://docs.npmjs.com/downloading-and-installing-node-js-and-npm) as a prerequisite.

### Installation

```
cd docusaurus
$ (yarn | npm ) install
```

### Local Development

Build
```
$ yarn build [or] npm run build
```

Start
```
$ yarn start [or] npm run start
```

japanese i18n server
```
$ yarn start -l ja [or] npm run start -l ja
```

This command starts a local development server and opens up a browser window. Most changes are reflected live without having to restart the server.

### Contribute
Ensure that the build is succeeding without any broken links

```
$ yarn build [or] npm run build
```

This command generates static content into the `build` directory and can be served using any static contents hosting service.

### Deployment

GitHub Actions builds and deploys `main` automatically to
https://aws-ai-observability.github.io/ (the organisation site, from the
`aws-ai-observability.github.io` repository) using
`.github/workflows/docs-ci.yaml`. GitHub Pages uses the **GitHub Actions** source.
You can also run **Deploy GitHub Pages** manually from the Actions tab.

To reproduce the hosted build locally:

```bash
SITE_BASE_URL=/ npm run build
python3 scripts/legacy-base-redirects.py build   # forwards the old /ai-observability-on-aws/ URLs
```

Without `SITE_BASE_URL`, the local site keeps `/observability-best-practices/`
for compatibility with the operations server. GitHub Pages serves static pages;
the authenticated operations API still requires the local backend described in
[operations/README.md](../operations/README.md).

## Security

See [CONTRIBUTING](../CONTRIBUTING.md#security-issue-notifications) for more information.

## License

This library is licensed under the MIT-0 License. See the LICENSE file.
