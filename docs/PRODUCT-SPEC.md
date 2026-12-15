# ZEN 0.3.0 preview

ZEN is a local-first personal assistant for Windows, Linux and macOS. A user interacts through desktop chat and settings. The product should reuse installed local models, require explicit setup for remote providers and keep phone access off by default on new profiles.

Simple questions should avoid unnecessary model loads. Application launches must preserve the requested application and URL. Keyboard input must stop on a changed foreground window. Replies must distinguish a request sent to the OS from a verified outcome. Protected actions retain scope checks and approval.

Conversations, projects, memories, skills, documents and tasks must remain isolated. Users should be able to upgrade, recover or roll back without losing originals. Voice, email, calendar, browser, image and document capabilities remain part of the product. Their release acceptance is tracked separately from implementation.

The [engineering brief](ZEN-0.3.0-BRIEF.md) defines the full scope. The [acceptance checklist](ACCEPTANCE-CRITERIA.md) defines the evidence required for a stable build.
