# Hinterglas — Optical Glass Studio

A single-page pixel-art studio inspired by Marc Adrian's behind-glass montages. Draw or import artwork, preview it through live glass refraction, and export a share link, pixel PNG, build specification, or GLB shadow-box.

## Run locally

```sh
npm ci
npm run dev
```

Create a production build with `npm run build`; Vite writes the deployable site to `dist/`.

## Deploy to GitHub Pages

The workflow in `.github/workflows/deploy-pages.yml` builds and deploys the site whenever changes are pushed to `main` (or when manually triggered). In the repository settings, set **Pages → Build and deployment → Source** to **GitHub Actions**. The workflow passes `/marc-adrian/` as the Pages asset base, while local development and builds use `/`.