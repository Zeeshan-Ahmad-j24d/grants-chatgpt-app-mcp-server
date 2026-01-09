# EU Grants Search MCP Server (GPT App)

A dedicated Model Context Protocol (MCP) server for the Grant Search ChatGPT app, optimized for deep research workflows with EU grants data.

## Features

- **Deep Research Compatible**: Designed specifically for ChatGPT's deep research mode
- **Citation-Ready Results**: Returns minimal, structured data perfect for research citations
- **Auto-Filtering**: Automatically filters to OPEN and FORTHCOMING grants only
- **Hosted on Cloudflare**: Serverless deployment with global edge distribution

## MCP Tools

### 1. `search`
Search for EU grants using natural language queries.

**Arguments:**
- `query` (string): Natural language search query

**Returns:**
Array of citation-ready grant results:
```json
[
  {
    "id": "grant-unique-id",
    "title": "Grant Title",
    "url": "https://grants.ahiapp.ai/grants/grant-unique-id"
  }
]
```

### 2. `fetch`
Fetch complete details about a specific grant for deep research.

**Arguments:**
- `id` (string): Unique grant identifier

**Returns:**
Comprehensive grant information:
```json
{
  "id": "grant-unique-id",
  "title": "Grant Title",
  "text": "Full grant description and details...",
  "url": "https://grants.ahiapp.ai/grants/grant-unique-id",
  "metadata": {
    "deadline": "2026-12-31",
    "status": "Open",
    "consortium_requirements": "...",
    "eu_funding_url": "https://...",
    "framework_programme": "Horizon Europe",
    "budget": "€1,000,000",
    "call_identifier": "...",
    "start_date": "2026-01-01",
    "deadline_model": "single-stage"
  }
}
```

## Installation

```bash
npm install
```

## Development

Run locally with Wrangler:

```bash
npm run dev
```

The server will be available at:
- MCP SSE endpoint: `http://localhost:8787/sse`
- MCP standard endpoint: `http://localhost:8787/mcp`
- Health check: `http://localhost:8787/health`

## Deployment

Deploy to Cloudflare Workers:

```bash
npm run deploy
```

## Usage with ChatGPT

### Via Cloudflare AI Playground

1. Go to https://playground.ai.cloudflare.com/
2. Enter your deployed MCP server URL: `your-worker.workers.dev/sse`
3. Start using the `search` and `fetch` tools

### Via Claude Desktop (for testing)

Install the [mcp-remote](https://www.npmjs.com/package/mcp-remote) proxy and configure Claude Desktop:

```json
{
  "mcpServers": {
    "eu-grants": {
      "command": "npx",
      "args": [
        "mcp-remote",
        "http://localhost:8787/sse"
      ]
    }
  }
}
```

## MCP Server Instructions

The server provides the following instructions to ChatGPT:

**PURPOSE**
- Use this server for identifying the most applicable EU grants for a user, idea, or organization
- Do NOT use for grants OUTSIDE of the EU

**WHEN TO INVOKE**
- When user asks about EU grants, funding opportunities, or research funding
- Ask for clarification if required inputs are missing

**TOOL SELECTION**
- `search` and `fetch`: Use only for deep research workflows without UI support

## Architecture

- **Framework**: Cloudflare Workers with Durable Objects
- **MCP SDK**: @modelcontextprotocol/sdk v1.19.1
- **Backend API**: https://eu-grants-search.jd-ad0.workers.dev
- **Default Filters**: Automatically filters to OPEN (31094501) and FORTHCOMING (31094502) grants

## API Endpoints

- `GET /` - Server information
- `GET /health` - Health check
- `GET /sse` - MCP Server-Sent Events endpoint
- `POST /sse/message` - MCP SSE message handler
- `POST /mcp` - MCP standard endpoint

## Development Commands

```bash
# Install dependencies
npm install

# Run local development server
npm run dev

# Deploy to Cloudflare
npm run deploy

# Format code
npm run format

# Lint and fix
npm run lint:fix

# Type check
npm run type-check

# Generate Cloudflare types
npm run cf-typegen
```

## License

Private

## Version

1.0.0
# grants-chatgpt-app-mcp-server
