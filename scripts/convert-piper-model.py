#!/usr/bin/env python3
"""Convert a downloaded Piper ONNX voice to sherpa-onnx VITS assets.

Follows the official sherpa-onnx Piper conversion instructions:
https://k2-fsa.github.io/sherpa/onnx/tts/piper.html
"""
import json
import sys
from pathlib import Path

import onnx


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: convert-piper-model.py /path/to/voice.onnx")

    model_path = Path(sys.argv[1]).resolve()
    config_path = Path(f"{model_path}.json")
    if not model_path.is_file() or not config_path.is_file():
        raise SystemExit(f"Piper model or config is missing: {model_path}")

    config = json.loads(config_path.read_text(encoding="utf-8"))
    token_path = model_path.parent / "tokens.txt"
    with token_path.open("w", encoding="utf-8") as out:
        for symbol, ids in config["phoneme_id_map"].items():
            out.write(f"{symbol} {ids[0]}\n")

    model = onnx.load(str(model_path))
    metadata = {
        "model_type": "vits",
        "comment": "piper",
        "language": config["language"]["name_english"],
        "voice": config["espeak"]["voice"],
        "has_espeak": 1,
        "n_speakers": config["num_speakers"],
        "sample_rate": config["audio"]["sample_rate"],
    }
    for key, value in metadata.items():
        item = model.metadata_props.add()
        item.key = key
        item.value = str(value)
    onnx.save(model, str(model_path))
    print(f"Converted {model_path.name}; generated {token_path.name}")


if __name__ == "__main__":
    main()
