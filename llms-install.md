# Installing the SMTPing MCP server

Instructions for AI agents (Cline, Claude Code, Cursor) setting up this server for a user.

## Requirements

- Node.js 18 or later (`node -v`)
- An SMTPing API key. If the user does not have one, ask them to create it at https://app.smtping.com (free account, 25 free pings per day). Never invent a key.

## Configuration

Add this entry to the MCP settings file (for Cline: `cline_mcp_settings.json`):

```json
{
  "mcpServers": {
    "smtping": {
      "command": "npx",
      "args": ["-y", "@smtping/mcp"],
      "env": {
        "SMTPING_API_KEY": "<the user's API key>"
      },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

On Windows, if `npx` is not found, use `"command": "cmd"` and `"args": ["/c", "npx", "-y", "@smtping/mcp"]`.

No build step, no clone: `npx` downloads the published package from npm.

## Check the installation

Call the `get_credits` tool. It is free and returns the remaining ping balance. An authentication error means the key is wrong or missing.

## Tools

- `verify_email` (1 ping): one address, returns status and band (safe, avoid, judgement)
- `verify_list` (1 ping per unique address): bulk job up to 100,000 addresses
- `verify_file` (1 ping per unique address): every address of a local .csv or .txt file, as one bulk job
- `get_bulk_job` (free): progress (processed, total, remaining) and results of a bulk job, up to 1,000 rows per call; pass next_offset as offset to read the rest
- `export_results` (free): writes every result of a finished job to a new CSV file
- `cancel_bulk_job`: cancel a bulk job (what was checked stays charged, the rest is unknown and free)
- `list_bulk_jobs` (free): the account's bulk jobs from every source, to follow a list without its job id
- `check_threat` (1 ping): spamtrap, disposable, spambot or complainer lookup
- `verify_offline` (1 ping for a reject or an earlier verdict, free when unknown): pre-send check from SMTPing data only, never contacts the mail server
- `check_catchall` (1 ping, free when cached or unknown): is this domain catch-all
- `get_credits` (free): remaining pings

Tell the user that `verify_email`, `verify_list`, `verify_file`, `check_threat`, `verify_offline` and `check_catchall` consume pings before calling them on large lists.
