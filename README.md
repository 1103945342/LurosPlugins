# LurosPlugins

Official plugin catalog, starter templates, and community contribution hub for **Luros** full-stack JavaScript plugins (isolated mobile `JavaScriptCore` backend + sandboxed `WKWebView` UI panels + Agent Tools/Hooks + Desktop Pet HUD extensions).

## Official Plugins

| Plugin ID | Capabilities |
| --- | --- |
| `official.system-monitor` | Live `WKWebView` metrics dashboard, sidebar shortcut, Desktop Pet quick action & bubble, Agent tool with inline chat card |
| `official.prompt-guard` | `BeforePrompt` injection, `PreToolUse` dangerous-command guard, `PostToolUse` secret redaction & inline audit card |
| `official.webhook-bridge` | Background local HTTP webhook listener (`NWListener`), event log panel, Desktop Pet alerts, optional auto-trigger Agent |
| `official.plugin-studio` | Creator studio panel: scaffold new plugins, inspect all plugin statuses & live console logs, one-tap hot reload |

## Installing in Luros

Open **Settings ▸ Agent ▸ Plugins** in Luros. This repository is configured as the default official store source:

```text
https://raw.githubusercontent.com/1103945342/LurosPlugins/main/index.json
```

## Contributing a Plugin

Pull requests for both new community plugins (`plugins/community.<name>/`) and improvements to official plugins are welcome!

1. Follow `skills/create-luros-plugin/SKILL.md` (or ask the Luros Agent directly to create a plugin).
2. Include all 13 languages in `localizedNames` and `localizedDescriptions`:
   `en`, `zh-Hans`, `zh-Hant`, `ja`, `ko`, `de`, `fr`, `es`, `it`, `pt-BR`, `ru`, `ar`, `tr`.
3. Run local validation before opening your PR:
   ```sh
   python3 scripts/validate_plugins.py
   ```
4. Once merged to `main`, GitHub Actions automatically packages `dist/<plugin-id>.zip`, computes SHA-256 digests, and updates `index.json`.
