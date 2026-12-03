---
name: create-luros-plugin
description: Build, validate, and publish a full-stack Luros JS plugin (JavaScriptCore backend + WKWebView UI panel + Agent Tools/Hooks + Desktop Pet HUD extensions).
---

# Creating a Luros Full-Stack JS Plugin

1. Create `plugins/<plugin-id>/` with `manifest.json`, `backend.js`, and optional `ui/index.html`.
2. Fill all 13 languages (`en`, `zh-Hans`, `zh-Hant`, `ja`, `ko`, `de`, `fr`, `es`, `it`, `pt-BR`, `ru`, `ar`, `tr`) in `localizedNames` and `localizedDescriptions`.
3. Export `exports.activate = function(ctx) { ... }` and optional `exports.deactivate = function() { ... }` in `backend.js`.
4. Use `ctx.tools.register`, `ctx.hooks.on`, `ctx.ui.onMessage`, global native UI slots (`ctx.ui.composer`, `ctx.ui.banners`, `ctx.ui.menus`, `ctx.ui.settings`, `ctx.ui.sidebar`, `ctx.ui.commands`, `ctx.ui.present`), universal app-wide UIKit engine APIs (`ctx.ui.screens`, `ctx.ui.inspect`, `ctx.ui.navbar`, `ctx.ui.overlays`, `ctx.ui.patch`, `ctx.ui.theme`), `ctx.pet.registerAction`, `ctx.pet.showBubble`, `ctx.service`, `ctx.fs`, `ctx.exec`, `ctx.http`, `ctx.storage`, `ctx.config`, and `ctx.log`.
5. Validate locally with `python3 scripts/validate_plugins.py` and open a Pull Request to `1103945342/LurosPlugins`.
