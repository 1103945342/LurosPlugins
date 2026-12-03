## Plugin Submission Checklist

- [ ] Plugin lives under `plugins/<plugin-id>/` and matches `manifest.json`'s `id`
- [ ] All 13 languages (`en`, `zh-Hans`, `zh-Hant`, `ja`, `ko`, `de`, `fr`, `es`, `it`, `pt-BR`, `ru`, `ar`, `tr`) are provided in `localizedNames` and `localizedDescriptions`
- [ ] `python3 scripts/validate_plugins.py` passes locally
- [ ] No hardcoded install prefix, symlinks, or unsafe recursive shell deletes
