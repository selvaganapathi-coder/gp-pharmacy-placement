# Cloudflare Workers + D1 + R2 Deployment Guide

This project is configured in `wrangler.jsonc` for **Cloudflare Workers** under the **GP Pharmacy** account (`15a80275dd2ce416ad41797a2e1f270e`):
- **Frontend SPA**: Served via **Workers Static Assets** (`frontend/dist`)
- **Database**: **Cloudflare D1** `placement-db` (`f3ec3dc7-d485-4a43-97ed-ff81673e85ce`) — schema (`0001_init.sql`) and admin account (`0002_admin_seed.sql`) are already applied
- **Object Storage**: **Cloudflare R2** bucket `placement-storage` (bound as `STORAGE`)

---

## Deploy Now

```bash
# 1. Authenticate Wrangler (one-time browser login)
npx wrangler login

# 2. Build frontend & deploy Worker + Static Assets
npm run cf:deploy
```

Or run locally:

```bash
npm run build:ui
npm run cf:dev
```
