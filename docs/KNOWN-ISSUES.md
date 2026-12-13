# Release blockers

- Windows console flashes, foreground targeting and actual Edge navigation require native observation. Launch success cannot verify a page load. The Linux GIO fixture checks argument delivery only.
- X11 checks foreground identity between short input bursts. A focus change inside a burst can still redirect input. Desktop and web action checks rely on the planner listing each requested effect. A missing effect or incorrect target can escape detection. Verification across arbitrary external tools remains incomplete.
- CPU and GPU model accuracy, cold and warm latency, memory pressure, GUI model suitability and the 99% success target remain unmeasured. A temporary Ollama server started with no weights. Both model registries returned HTTP 403.
- Import needs enough disk space for a full copy. Profiles containing links or unavailable data drives require resolution. OS keyring continuity and existing absolute attachment and output paths need native validation.
- Real installation, upgrade, power interruption, rollback, shortcut, uninstall and GPU tests remain open. File-system tests exercise synthetic fixtures. No stable artifacts are approved. The Windows and macOS packages still need native validation.
- Cross-platform physical verification, full document coverage, service provisioning, task isolation, recovery, multi-agent coordination and end-to-end voice, mail and calendar scenarios remain release gates. See [acceptance criteria](ACCEPTANCE-CRITERIA.md).
