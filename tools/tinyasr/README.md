# TinyASR local para MolChat (`tools/tinyasr/`)

Biblioteca nativa y pesos cuantizados INT4 para el dictado por voz 100 % offline
de MolChat (sin Node.js, sin descargas en tiempo de ejecución y sin enviar audio
fuera del equipo).

## Contenido empaquetado en el instalador

```text
tools/tinyasr/
├── libtinyasr.so          (Linux) / tinyasr.dll (Windows)
├── libtinyasr.so.sha256   (o tinyasr.dll.sha256 — verificado por MolChat antes de cargar)
├── en-es-it-pt.tzf.gz     (~31 MB, INT4 Zipformer ES/EN/IT/PT, Apache-2.0)
├── silero_vad.onnx.gz     (~1,9 MB, Silero VAD, MIT)
├── tinyasr.LICENSE        (Apache-2.0)
├── tinyasr.build.json     (commit fijado, rustc y hashes de compilación)
├── SHA256SUM.txt          (hashes fijados de los pesos)
└── README.md
```

## Procedencia y licencias

- **TinyASR y pesos `en-es-it-pt.tzf.gz`**: https://github.com/dkaraush/tinyasr,
  commit fijado `82df8aaa266baacd80f54f80459028dd24e55b31` — **Apache-2.0**
  (código y modelos en `models/`).
- **Silero VAD (`silero_vad.onnx.gz`)**: https://github.com/snakers4/silero-vad
  (incluido en el mismo commit fijado de `dkaraush/tinyasr`) — **MIT**.

## Por qué los binarios y `.gz` no están en Git

La biblioteca nativa (por plataforma) y los pesos (~33 MB) se excluyen vía
`.gitignore`, igual que `tools/llama/` y `tools/vina/`. `scripts/bundle_helper.py`
empaqueta `tools/tinyasr/` íntegro en el instalador (Windows y Linux), y
`backend/services/molchat_host/launcher.py` pasa `MOLCHAT_TINYASR_DIR` al
sidecar MolChat automáticamente cuando la carpeta está completa.

## Cómo materializar o verificar

```bash
python scripts/stage_tinyasr.py --write
python scripts/stage_tinyasr.py --check
```
