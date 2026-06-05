# StickyFlow MCP — Connection Guide

## Config

```json
{
  "mcpServers": {
    "stickyflow": {
      "url": "http://<HOST>:<PORT>/mcp",
      "headers": {
        "Authorization": "Bearer <TOKEN>"
      }
    }
  }
}
```

- `<HOST>:<PORT>` — server address (default `localhost:8055`)
- `<TOKEN>` — MCP token issued by your admin

## Available Tools

| Tool | Description |
|------|-------------|
| `create_task` | Create a task (`title` required) |
| `move_task_to_column` | Move task to another column |
| `complete_task` | Mark task as done |
| `archive_task` | Archive a task |
| `list_columns` | List board columns |
| `create_subtask` | Add subtask to a task |
| `update_subtask_status` | Change subtask status |
| `add_note` | Add a note to a task |
| `list_tags` | List all tags |
| `create_tag` | Create a new tag |
| `add_tag_to_task` | Attach tag to a task |
| `remove_tag_from_task` | Remove tag from a task |

## Common Errors

- **401** — Invalid or expired token. Request a new one from admin.
- **Tool not visible** — Token lacks permission for that tool.
- **Connection refused** — Server not running or wrong address.
