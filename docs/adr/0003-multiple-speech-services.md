# ADR 0003: Multiple speech services, service-qualified voices, and delivery

## Status

Accepted.

## Context

StudyNarrator had exactly one speech backend: a Speaches connection with one default model, and each speaker mapping stored only a voice ID. Writers now want to mix backends in one project, for example Kokoro on Speaches for narration and Qwen3-TTS on MLX Audio for expressive characters. MLX Audio serves the same OpenAI-style `POST /v1/audio/speech` endpoint as Speaches, adds an `instruct` field that steers emotion and style, does not list voices for every model, and lists only models that are currently loaded.

ADR 0002 already lets a script pick a voice with `[speaker_<id>|<voice-id>]`. That hint must keep working for every existing script.

## Decision

### Speech services

- A project-independent list of **speech services** replaces the single connection. Each service has a stable ID, a unique **short name** (`[a-z0-9][a-z0-9_-]{0,31}`, compared case-insensitively), a **kind** (`speaches` or `mlxAudio`), a position in a user-defined order, and the settings the connection had: base URL, default model, default voice, timeout, retry count, and its last test summary. One model per service: to use two models from one server, add two services.
- Migration converts the existing connection into the first service, short name `speaches`, kind `speaches`, keeping every setting and test result.
- The Speaches and MLX Audio HTTP clients share `packages/speaches-adapter`, which owns OpenAI-compatible speech backends and their shared redirect, size, and audio checks.
- MLX Audio's model list only reports loaded models and its voice list is empty for Qwen3-TTS, so the adapter ships a catalog of known MLX models and voices (Qwen3-TTS CustomVoice: `serena`, `vivian`, `uncle_fu`, `ryan`, `aiden`, `ono_anna`, `sohee`, `eric`, `dylan`) and merges in what the server reports.

### Script grammar (still v1)

- A voice hint may name a service: `[speaker_alice|mlx:vivian]`. The service part uses the short-name characters; the voice part is unchanged.
- A directive may add a **delivery** after a second `|`: `[speaker_alice|mlx:vivian|nervous, whispering]`. `[speaker_alice||terrified]` changes only the delivery. A delivery is trimmed, nonempty, at most 500 characters, and has no `| [ ] { }` or control characters; otherwise the blocking `INVALID_SPEAKER_DELIVERY` diagnostic keeps the tag as literal speech.
- The voice (and service) still comes from a speaker's first hint, as in ADR 0002. A different later service or voice is the existing `CONFLICTING_SPEAKER_VOICE_HINT` warning.
- A delivery applies to the speech that follows its directive until the next speaker directive. A directive without a delivery clears it. The parser records it as the optional `delivery` on CIR speech nodes and omits it otherwise, so every existing script produces identical CIR and `SCRIPT_GRAMMAR_VERSION` and `CIR_SCHEMA_VERSION` stay 1.

### Voice resolution

- Each speaker mapping gains a `serviceId` and an optional default `delivery`. The effective voice is resolved as: a usable saved override (service and voice), then a usable script hint, then the default chain.
- A script hint with a service uses that service only; an unknown short name or a voice that service does not offer is the non-blocking `SCRIPT_VOICE_UNAVAILABLE` warning. A hint without a service is matched against every service in order, and the first service offering the voice wins. When more than one service offers it, the non-blocking `SCRIPT_VOICE_AMBIGUOUS` note names the chosen service.
- The default chain uses the first service in order: its default voice, then its first enabled voice.
- A delivery is sent as `instruct` only to services whose kind supports it (MLX Audio). For other kinds it is ignored, with the non-blocking `SCRIPT_DELIVERY_UNSUPPORTED` warning in Project Settings, and it does not enter the cache key, so existing Speaches caches stay valid.
- The speech cache key includes the service identity, its model, the voice, and, where sent, the delivery. Render snapshots record every service a render uses.

## Consequences

One script can mix backends and moods, and existing scripts, projects, caches, and renders keep working unchanged. Services and their order become a setting that affects which voice an unqualified hint picks, so reordering services can change unqualified matches when a project is next opened; prefixing the service in the script avoids that. The prompt kit should teach the service prefix and delivery forms when MLX Audio is configured.
