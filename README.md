# JM Bot

Telegram Mini App — React frontend, Node/Express backend, grammY bot.

## Stack

| Layer     | Tech                                  | Hosting |
|-----------|---------------------------------------|---------|
| Frontend  | React + TypeScript + Vite + Tailwind 4 | Vercel  |
| Backend   | Node + Express + TypeScript + grammY   | AWS     |
| Database  | MySQL 8.4                              | —       |
| Cache     | Redis 7                                | —       |

## Layout

```
backend/    Express API + Telegram bot
frontend/   React Mini App
docker-compose.yml   local MySQL + Redis
```

## Local setup

1. Start the datastores (needs Docker Desktop running):

   ```bash
   docker compose up -d
   ```

2. Backend:

   ```bash
   cd backend
   cp .env.example .env        # then fill in BOT_TOKEN
   npm install
   npm run dev                 # http://localhost:3000
   ```

3. Frontend:

   ```bash
   cd frontend
   npm install
   npm run dev                 # http://localhost:5173
   ```

Visit http://localhost:5173 — it shows API / MySQL / Redis status.

## Bots

- dev: `@gmapp_dev_bot`
- prod: TBD

## Notes

- The bot uses **long polling** in development and should switch to
  **webhooks** in production (`NODE_ENV=production`).
- `backend/.env` is gitignored. Never commit a bot token.
