# SMTPing MCP server

Official [Model Context Protocol](https://modelcontextprotocol.io) server for [SMTPing](https://smtping.com). It lets Claude, Cursor, VS Code, Windsurf and any MCP client verify email addresses in a conversation.

> "Verify these 40 leads and tell me which ones are safe to email."

## Remote server (no install)

Prefer not to run Node? Add `https://mcp.smtping.com/mcp` as a custom connector in Claude (Settings > Connectors) or ChatGPT, then sign in with your SMTPing API key. The same checks, with `verify_text` for a file or a pasted text, OAuth 2.1, nothing stored on the server. Source: [smtping/smtping-mcp-remote](https://github.com/smtping/smtping-mcp-remote).

## Tools

| tool | what it does | pings |
| --- | --- | --- |
| `verify_email` | Verifies one address: status plus band (safe, avoid, judgement) | 1 |
| `verify_list` | Verifies a list as one bulk job (up to 100,000), waits for results | 1 per unique address |
| `verify_file` | Verifies every address of a local .csv or .txt file (up to 100,000), duplicates removed | 1 per unique address |
| `get_bulk_job` | Progress (processed, total, remaining, counts so far) and results of a bulk job, up to 1,000 rows per call (`offset`, `limit`, `band`) | 0 |
| `export_results` | Writes every result of a finished job to a new CSV file | 0 |
| `cancel_bulk_job` | Cancel a bulk job: what was checked stays charged, the rest comes back unknown and free | 0 |
| `list_bulk_jobs` | Your bulk jobs from every source (dashboard, API, MCP, integrations), newest first: how far along is my list? | 0 |
| `check_threat` | Looks up one address in the spamtrap, disposable, spambot or complainer list | 1 |
| `verify_offline` | Pre-send check from SMTPing data only (lists, MX, earlier verdict), no SMTP | 1 for a reject or earlier verdict, 0 for unknown |
| `check_catchall` | Is this domain catch-all? Cached per domain | 1, 0 when cached or unknown |
| `get_credits` | Remaining pings and plan | 0 |

Unknown results and addresses on your own allow list are free.

### Verify a file

> "Verify C:\Users\me\Downloads\leads.csv and save the results next to it."

The assistant calls `verify_file` with the path, follows the job with `get_bulk_job`, then calls `export_results` with the path of the new CSV. The file is read on your computer and only the addresses are sent to SMTPing. An existing file is never overwritten.

## Setup

Create an API key in the [SMTPing dashboard](https://app.smtping.com), then add the server to your client. Node 18 or later is required.

### Claude Desktop

Settings > Developer > Edit Config, then add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "smtping": {
      "command": "npx",
      "args": ["-y", "@smtping/mcp"],
      "env": { "SMTPING_API_KEY": "sk_live_your_key_here" }
    }
  }
}
```

Restart Claude Desktop.

### Claude Code

```bash
claude mcp add smtping -e SMTPING_API_KEY=sk_live_your_key_here -- npx -y @smtping/mcp
```

### Cursor

`~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project): same JSON block as Claude Desktop.

### VS Code

`.vscode/mcp.json`:

```json
{
  "servers": {
    "smtping": {
      "command": "npx",
      "args": ["-y", "@smtping/mcp"],
      "env": { "SMTPING_API_KEY": "sk_live_your_key_here" }
    }
  }
}
```

### Windows troubleshooting

**`npx` is not found**: use `"command": "cmd"` and `"args": ["/c", "npx", "-y", "@smtping/mcp"]`.

**"Request timed out" or "Server disconnected" on first start**: the first `npx` run downloads the package and can take longer than the client's 60 second startup limit. Install the server once, then point the client to it:

1. In a terminal: `npm install -g @smtping/mcp`
2. Replace the `smtping` block with:

```json
"smtping": {
  "command": "node",
  "args": ["C:\\Users\\YOUR_NAME\\AppData\\Roaming\\npm\\node_modules\\@smtping\\mcp\\index.js"],
  "env": { "SMTPING_API_KEY": "sk_live_your_key_here" }
}
```

Replace `YOUR_NAME` with your Windows user folder (spaces are fine) and use double backslashes. Run `echo %APPDATA%` to see the exact path. This form also avoids issues with `.cmd` launchers when the user folder contains a space.

3. Quit the client completely (tray icon > Quit) and reopen it.

To update later: `npm install -g @smtping/mcp@latest`.

**Logs**: Claude Desktop writes them to `%APPDATA%\Claude\logs\mcp-server-smtping.log`.

## Privacy

Addresses are sent to the SMTPing API only when a tool is called. See the [privacy policy](https://smtping.com/privacy).

## Links

- [MCP page](https://smtping.com/email-verification-mcp)
- [API documentation](https://smtping.com/docs)
- [Pricing](https://smtping.com/pricing)
- Support: support@smtping.com
- Blog: [SMTPedia](https://smtpedia.com)

MIT License
