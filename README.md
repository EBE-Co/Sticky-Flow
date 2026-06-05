# StickyFlow

A team Kanban board where tasks are sticky notes arranged into status columns. Beyond the web UI, the system exposes an **MCP Server** (Model Context Protocol) so AI agents can operate the board programmatically — creating tasks, moving them, managing subtasks, notes, and tags — all via authenticated JSON-RPC.

## Tech Stack

- **Client**: React + Vite + Tailwind CSS
- **Server**: Fastify + TypeScript
- **Database**: MySQL 8.4
- **Real-time**: WebSocket sync
- **AI Integration**: MCP SDK (Streamable HTTP transport)
- **Monorepo**: npm workspaces with shared `@kanban/domain` package

## Prerequisites

- Node.js 20+
- Docker & Docker Compose (for MySQL)

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Start MySQL
docker compose up -d

# 3. Configure environment
cp .env.example .env
# Edit .env with your values (defaults work for local dev)

# 4. Start development
npm run dev
```

The app will be available at:
- **Web UI**: http://localhost:5173
- **API/MCP Server**: http://localhost:8055

Default login: `admin` / `admin123`

## Project Structure

```
├── client/          # React frontend (Vite)
├── server/          # Fastify backend
├── packages/
│   └── domain/      # Shared types, validation, errors
├── assets/          # Static assets (avatars)
├── docker-compose.yml
└── .env.example     # Environment template
```

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start client + server in dev mode |
| `npm run dev:server` | Server only (with file watch) |
| `npm run dev:client` | Client only (Vite dev server) |
| `npm run build` | Build all workspaces |
| `npm test` | Run all tests |

## Environment Variables

Copy `.env.example` to `.env`. Key variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `8055` | Server HTTP port |
| `DB_HOST` | `localhost` | MySQL host |
| `DB_PORT` | `33066` | MySQL port |
| `DB_NAME` | `stickyflow` | Database name |
| `DB_USER` | `stickyflow` | Database user |
| `DB_PASSWORD` | — | Database password |
| `SESSION_SECRET` | — | Session signing key |
| `MCP_AUTH_TOKEN` | — | Legacy MCP auth (optional) |

## MCP Server (AI Agent Integration)

StickyFlow exposes a Streamable HTTP MCP endpoint for AI agents. See [`MCP_CONNECT.md`](./MCP_CONNECT.md) for connection setup and [`MCP_AGENT_GUIDE.md`](./MCP_AGENT_GUIDE.md) for agent workflow patterns.

Quick summary:
- Endpoint: `http://<host>:<port>/mcp`
- Auth: Bearer token (per-user scoped tokens managed via admin panel)
- 12 tools for full board operations (tasks, subtasks, notes, tags, columns)

## Account Management

The system supports multi-user accounts with role-based permissions:
- **Admin**: Full access — manage users, roles, tokens, audit log
- **Member**: Board operations within assigned projects
- **Viewer**: Read-only access

Admin panel is accessible from the web UI sidebar after logging in with an admin account.

## License

Private — EBE Co.
