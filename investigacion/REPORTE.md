# OPERADOR ADHD — Investigación: lazo de voz con Google Cloud STT + TTS

**Fecha:** 2026-05-26 · **Método:** 4 agentes de investigación con verificación de fuentes (repos abiertos, docs oficiales de Google, MDN). Cada afirmación lleva URL. Lo marcado *[asumido]* no pudo verificarse al 100%.

---

## 1. Recomendación principal (3 frases)

**Para la Fase 1 (teléfono + push-to-talk), construye un proxy delgado propio (~250–400 LOC en Node o Python) en Cloud Run** que reciba el audio de la PWA, llame a Google STT (Chirp 2), pase el texto a Claude vía OpenRouter con el contrato `{say, actions}` ya existente, sintetice con Google TTS y devuelva audio + JSON — porque el contrato actual ya es transporte-agnóstico y un framework completo (Pipecat/LiveKit) añade WebRTC, señalización e infra que no aporta nada al patrón POST de push-to-talk y choca con el sandbox que mata sockets. **Mantén Pipecat (`pipecat-ai/pipecat`, BSD-2, activo) como el camino documentado para la Fase 2 de streaming**, porque es el único framework con integración Google STT+TTS de primera clase, `OpenRouterLLMService` con Claude, y transporte WebRTC peer-to-peer (`SmallWebRTCTransport`) que conecta el navegador directo a un contenedor Cloud Run sin media server. **Descarta Gemini Live**: es elegante y de baja latencia pero te obliga a usar Gemini como cerebro, lo que viola la restricción de que Claude es el cerebro.

---

## 2. Tabla comparativa de frameworks (rúbrica 1–5)

| Criterio | **Pipecat** | LiveKit Agents | Vocode | Bolna | TEN |
|---|---|---|---|---|---|
| Licencia | BSD-2 (5) | Apache-2 (5) | MIT (3) | MIT (4) | Apache+restr (3) |
| Mantenimiento | v1.2.1 2026-05-15 (5) | v1.5.12 2026-05-21 (5) | muerto nov-2024 (1) | v0.10.64 (4) | activo (4) |
| Google STT+TTS nativo | sí, 1ª clase, ADC (4) | sí, 1ª clase, ADC (4) | listado, sin verificar (2) | **no existe** (1) | ausente (1) |
| LLM pluggable (Claude/OpenRouter) | sí, `OpenRouterLLMService` (5) | parcial (openai-compat) (4) | Anthropic listado (2) | vía LiteLLM (3) | no verif. (1) |
| PWA + Cloud Run | parcial (STUN/TURN) (3) | **requiere SFU aparte** (2) | no (1) | no (Redis) (1) | no (Agora) (1) |
| Español es-CL/es-419 | límite de Google, no del fw (3) | ídem (3) | ? (1) | n/a (1) | ? (1) |
| Simplicidad | media, Python (4) | baja (infra SFU) (2) | n/a (1) | media (3) | muy baja (C/Rust) (1) |
| Streaming RT | sí (4) | sí, el mejor (5) | sí (2) | sí (3) | sí (3) |
| Camino a wearable | sí, multimodal (4) | sí (5) | no (1) | no (1) | sí pesado (3) |
| **Total /45** | **37** | **35** | 14 | 21 | 18 |

Repos: [pipecat](https://github.com/pipecat-ai/pipecat) · [livekit/agents](https://github.com/livekit/agents) · [vocode-core](https://github.com/vocodedev/vocode-core) · [bolna](https://github.com/bolna-ai/bolna) · [ten-framework](https://github.com/TEN-framework/ten-framework). Vapi quedó fuera: es SaaS, no auto-hospedable.

---

## 3. Decisión: fork vs build a medida

**Híbrido, con fases.**

- **Fase 1 — build a medida.** El lazo push-to-talk es: recibir blob → STT → Claude (OpenRouter, contrato `{say, actions}`) → TTS → devolver audio+JSON. Es un solo endpoint `POST /chat`. Estimado: **~250–400 líneas**. Riesgo bajo, 100% testeable con unit tests sin socket (encaja con el sandbox que mata puertos en escucha). Forkear Pipecat aquí significa heredar ~60 servicios, WebRTC, señalización, y dos bugs abiertos (PTT buffer #3872, audio choppy SmallWebRTC) para resolver un POST simple. No vale la pena.
- **Fase 2 — adoptar Pipecat.** Cuando llegue el streaming en tiempo real (resultados parciales mientras hablas, barge-in, baja latencia), Pipecat ya resuelve VAD + interrupciones + transporte. Migrar entonces, no antes.

---

## 4. Arquitectura recomendada

```
┌─────────────────────────────┐         ┌──────────────────────────────────────────────┐
│  PWA  (GitHub Pages)         │         │  Backend proxy  (Cloud Run, us-central1)       │
│  sudamerica-ai.github.io     │         │  service account adjunto → ADC automático      │
│                              │         │                                                │
│  MediaRecorder (push-to-talk)│  HTTPS  │  POST /chat:                                   │
│   Chrome → audio/webm;opus   │ ──────► │   1. STT  Google Speech-to-Text V2 (Chirp 2)   │
│   iOS    → audio/mp4 (AAC)   │  POST   │      es-419 · AutoDetectDecodingConfig         │
│                              │  blob   │   2. LLM  Claude Sonnet 4.6 vía OpenRouter     │
│  reproduce audio  ◄──────────┼─────────┤      contrato {say, actions} (sin cambios)     │
│  ejecuta actions[]           │ JSON +  │   3. TTS  Google TTS  Gemini 2.5 Flash TTS     │
│                              │  audio  │      es-419 · voz Aoede + prompt de estilo     │
└─────────────────────────────┘         │   4. responde {say, actions} + audio blob      │
                                         └──────────────────────────────────────────────┘
        credenciales Google NUNCA en el cliente · CORS limitado al origen GH Pages
        OPENROUTER_API_KEY como Cloud Run secret · iOS: ffmpeg transcode mp4→LINEAR16
```

- **Transporte:** `POST` simple (blob completo tras soltar el botón). Sin WebSocket en Fase 1 → testeable sin socket, encaja con el sandbox.
- **Formato audio entrada:** Chrome `audio/webm;codecs=opus` → STT acepta `WEBM_OPUS` directo, sin transcodificar. iOS Safari produce `audio/mp4`/AAC → el backend transcodifica con ffmpeg a `LINEAR16` 16 kHz antes de STT. Detectar con `MediaRecorder.isTypeSupported()`.
- **Credenciales:** Cloud Run usa el service account adjunto vía ADC; los client libraries refrescan el token (~1 h) solos. **No** poner `GOOGLE_APPLICATION_CREDENTIALS` ni API key. Roles: `roles/speech.client` + rol de usuario de TTS *(verificar el ID exacto con `gcloud iam roles list`)*.

---

## 5. Modelos Google concretos

### STT — Speech-to-Text V2
- **Modelo:** `chirp_2` · **Región/endpoint:** `us-central1-speech.googleapis.com` · **Idioma:** `es-419`.
- **Por qué:** `es-CL` **no** existe en Chirp 2/3 (solo en modelos `telephony`). `es-419` (español latinoamericano) lo soporta **únicamente Chirp 2**. El endpoint `global` NO sirve para Chirp — hay que usar región. No hay región Chirp en Sudamérica; `us-central1` es la más cercana GA en América (~150–200 ms RTT desde Chile).
- **Fase 1:** `Recognize` síncrono (REST, hasta 1 min de audio) → más simple y mejor cobertura `es-419`. **Fase 2:** `StreamingRecognize` (solo gRPC; verificar cobertura `es-419` en streaming antes de depender de ella).
- **Encoding:** `AutoDetectDecodingConfig()` (autodetecta del header, evita bugs).

### TTS — Text-to-Speech
- **Modelo:** `gemini-2.5-flash-tts` · **Idioma:** `es-419` (Preview) · **Voz:** `Aoede` (femenina, cálida) o `Leda`/`Kore`. Prompt de estilo: *"Habla de manera cálida, clara y tranquilizadora, con ritmo pausado."*
- **Por qué:** única familia que permite **dirigir el tono por prompt** (clave para un compañero TDAH cálido, no robótico), con streaming (desde nov-2025) y costo efectivo bajo. `es-CL` tampoco existe en TTS; `es-419` es lo más cercano. **Fallback GA estable:** `es-US-Chirp3-HD-Aoede` (Chirp 3 HD, único con streaming garantizado, pero acento es-US).
- **Salida:** `OGG_OPUS` o `MP3` para la web; `LINEAR16` por defecto en streaming. Límite duro **5.000 bytes (~4.000 chars) por request** → si Claude responde largo, trocear y concatenar.

---

## 6. El gap es-CL (hallazgo crítico verificado)

| Capa | es-CL | es-419 | es-US / es-ES |
|---|---|---|---|
| STT Chirp 2 | ❌ | ✅ (solo Chirp 2) | ✅ |
| STT Chirp 3 | ❌ | ❌ | ✅ |
| STT telephony | ✅ (baja calidad) | — | ✅ |
| TTS Chirp 3 HD | ❌ | ❌ | ✅ |
| TTS Gemini-TTS | ❌ | ✅ (Preview) | ✅ |
| TTS Neural2 | ❌ | — | es-ES, es-MX |

**Conclusión:** olvidar `es-CL` en los modelos modernos. Ruta práctica: **STT `chirp_2` + `es-419`**, **TTS `gemini-2.5-flash-tts` + `es-419`**. El acento latino neutro es aceptable para Chile.
Fuentes: [idiomas STT](https://cloud.google.com/speech-to-text/docs/speech-to-text-supported-languages) · [Chirp 3 STT](https://cloud.google.com/speech-to-text/docs/models/chirp-3) · [Chirp 3 HD TTS](https://cloud.google.com/text-to-speech/docs/chirp3-hd) · [Gemini-TTS](https://cloud.google.com/text-to-speech/docs/gemini-tts).

---

## 7. Plan de integración con la PWA existente

Repo verificado: `github.com/sudamerica-ai/operador-adhd` (público). Toda la lógica está en un único `app/index.html`. Hoy usa **Web Speech API** (`webkitSpeechRecognition`, que enruta el audio a Google sin control) + backend Cloudflare Worker + ElevenLabs TTS. El contrato `{say, actions}` (`start_focus`, `stop_focus`, `set_context`, `save_note`, `if_then`, `celebrate`) es limpio y **no cambia**.

1. **Backend nuevo en Cloud Run** (`us-central1`): un servicio con `POST /chat` y `POST /tts`. Adjuntar service account; conceder `roles/speech.client` + rol TTS. Guardar `OPENROUTER_API_KEY` como secret.
2. **STT en el backend:** recibir blob, `AutoDetectDecodingConfig`, `chirp_2`, `es-419`, `Recognize` síncrono. Rama iOS: si `Content-Type: audio/mp4`, ffmpeg → LINEAR16 16 kHz.
3. **Cerebro:** reusar tal cual la llamada a Claude vía OpenRouter con el contrato `{say, actions}`. Solo cambia de dónde viene el texto (STT propio, ya no Web Speech).
4. **TTS en el backend:** `gemini-2.5-flash-tts`, `es-419`, voz `Aoede` + prompt de estilo; trocear si el texto > 4.000 chars; devolver OGG/MP3.
5. **Frontend `app/index.html`:** reemplazar `webkitSpeechRecognition` por `MediaRecorder` con `getSupportedMimeType()`; al soltar el botón, `POST` del blob a Cloud Run; reproducir el audio de la respuesta; seguir ejecutando `actions[]` igual que hoy. Apuntar `cfg.apiUrl` al nuevo backend.
6. **CORS:** el backend setea `Access-Control-Allow-Origin: https://sudamerica-ai.github.io` y maneja el preflight `OPTIONS` (el blob de audio dispara preflight por `Content-Type`).
7. **PWA real:** añadir `manifest.json` + `sw.js` (hoy no existen) para instalabilidad y permiso de micrófono.
8. **Latencia:** `--min-instances=1` para evitar cold start; medir; si molesta, pasar a streaming (LLM por tokens → TTS por frases).

---

## 8. Costos (1 usuario, ~2 h voz/día)

| Componente | Modelo | Estimado/mes |
|---|---|---|
| STT | Chirp 2 (V2) | ~$5–20 (utterances cortos; $0.016/min estándar, baja a ~$0.004/min por volumen; 60 min/mes gratis) |
| TTS | Gemini 2.5 Flash TTS | ~$54 (5.4M tokens audio × $10/1M); alternativa Neural2 ~$36, Chirp 3 HD ~$67 |
| LLM | Claude Sonnet 4.6 (OpenRouter) | variable según uso; ya en el stack actual |
| Hosting | Cloud Run | **$0** dentro del free tier (2M req, 360k vCPU-s); +~$3–5 si `min-instances=1` |
| **Total infra voz** | | **~$60–80/mes** (vs. stack actual: Web Speech gratis + ElevenLabs) |

Latencia warm extremo-a-extremo estimada: **~2–5 s** (cold start añade 0.5–2 s; eliminar con `min-instances=1`). Para bajar el *time-to-first-audio* en Fase 2: streaming STT + LLM por tokens + TTS por frases + colocación regional.

---

## 9. Riesgos y gotchas verificados

1. **`global` no sirve para Chirp** → usar `us-central1-speech.googleapis.com`. Cambiar la location del proyecto.
2. **`es-CL` inexistente en modelos modernos** → usar `es-419`. Pedir `es-CL` da error de idioma no soportado.
3. **`es-419` en streaming es incierto** (la doc dice que batch tiene más cobertura que streaming) → empezar con `Recognize` síncrono; validar streaming empíricamente.
4. **Streaming STT es solo gRPC**, el navegador no se conecta directo → el backend hace de puente WebSocket↔gRPC (Fase 2).
5. **iOS Safari produce `audio/mp4`/AAC, no WebM** → transcodificar con ffmpeg en el backend; detectar formato en cliente.
6. **TTS: límite duro 5.000 bytes/request** → trocear respuestas largas.
7. **CORS:** GitHub Pages no setea headers → el backend debe manejar origen + preflight. No mezclar `*` con credenciales.
8. **Cold start Cloud Run** 0.5–2 s → `min-instances=1` para UX de voz.
9. **Gemini-TTS `es-419` está en Preview** → puede cambiar; tener fallback Chirp 3 HD es-US.
10. **No poner credenciales Google en el cliente ni `GOOGLE_APPLICATION_CREDENTIALS` en Cloud Run** → solo service account adjunto + ADC.
11. **Pipecat (Fase 2):** bugs abiertos PTT #3872 y audio choppy SmallWebRTC → verificar contra la versión vigente; fallback a WebSocket.

---

## 10. Gemini Live (arquitectura comparada) — veredicto

Gemini Live (speech-to-speech nativo, WebSocket, 97 idiomas incl. español, sesión audio máx. 15 min) da la **menor latencia** porque elimina los saltos STT/TTS. **Pero Gemini es el cerebro** — no puedes inyectar la respuesta de Claude en mitad de la sesión. Usarlo solo como STT mata su ventaja de latencia y vuelves a un pipeline de 3 APIs. **Descartado mientras Claude deba ser el cerebro.** Reevaluar solo si Google expone "trae tu propio LLM" en Live (hoy no existe).

---

## Apéndice de fuentes (selección)

- Pipecat repo / Google STT service: github.com/pipecat-ai/pipecat · `/src/pipecat/services/google/stt.py` — integración Google STT V2 con ADC.
- Pipecat OpenRouter LLM: docs.pipecat.ai/server/services/llm/openrouter — Claude vía OpenRouter de 1ª clase.
- LiveKit Agents + plugin Google: github.com/livekit/agents — requiere servidor SFU aparte (issue #1692 Cloud Run).
- Chirp 2 (STT): cloud.google.com/speech-to-text/docs/models/chirp-2 — GA `us-central1`, `es-419`, streaming.
- Idiomas STT V2: cloud.google.com/speech-to-text/docs/speech-to-text-supported-languages — `es-419` solo Chirp 2; `es-CL` solo telephony.
- Encoding STT: cloud.google.com/speech-to-text/docs/encoding — `WEBM_OPUS` aceptado directo.
- Gemini-TTS: cloud.google.com/text-to-speech/docs/gemini-tts — `es-419` Preview, control por prompt, streaming nov-2025.
- Chirp 3 HD TTS: cloud.google.com/text-to-speech/docs/chirp3-hd — único con streaming garantizado; sin `es-419`.
- Pricing TTS: cloud.google.com/text-to-speech/pricing · Gemini API: ai.google.dev/gemini-api/docs/pricing.
- Cloud Run identity/ADC: cloud.google.com/run/docs/securing/service-identity — service account adjunto, sin key file.
- Cloud Run WebSockets/timeout: cloud.google.com/run/docs/triggering/websockets — soportado, timeout máx 60 min.
- MediaRecorder / Safari: developer.mozilla.org/.../MediaRecorder · webkit.org/blog/11353 — iOS produce mp4/AAC.
- Gemini Live: ai.google.dev/gemini-api/docs/live-api — s2s nativo, cerebro = Gemini.
- Samples oficiales: github.com/GoogleCloudPlatform/python-docs-samples/tree/main/speech — `transcribe_chirp.py` como esqueleto.
