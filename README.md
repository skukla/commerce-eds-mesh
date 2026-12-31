# Commerce EDS Mesh

An Adobe API Mesh for Edge Delivery Services storefronts on Adobe Commerce. It joins Commerce GraphQL and
Catalog Service without renaming anything, and caches the answers.

Demo Builder installs, builds and deploys it for a project. To run it yourself:

```bash
npm install
cp .env.example .env
npm run build
npm run create
```

`npm run build` writes `mesh.json` from `mesh.config.js`. `npm run create` makes the mesh the first time,
`npm run update` updates it, and `npm run status` shows its state.

## Settings

Set these in `.env`:

- `ADOBE_COMMERCE_URL` and `ADOBE_COMMERCE_GRAPHQL_ENDPOINT`
- `ADOBE_CATALOG_SERVICE_ENDPOINT` and `ADOBE_CATALOG_API_KEY`
- `ADOBE_COMMERCE_ENVIRONMENT_ID`
- `ADOBE_COMMERCE_WEBSITE_CODE`, `ADOBE_COMMERCE_STORE_CODE` and `ADOBE_COMMERCE_STORE_VIEW_CODE`
