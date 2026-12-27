"""Note transcription with MuScriptor.

The stronger alternative to notes.py: MuScriptor (Kyutai and Mirelo, 2026) is
a multi-instrument model trained on real recordings. It is meant to hear the
whole song, so unlike Basic Pitch it is given the mix rather than one stem,
and says which instrument plays each note. One pass therefore fills in every
stem: this writes notes-<stem>.muscriptor.json for each, in the same shape as
notes.py, so the player shows either the same way.

The code comes from the muscriptor package (MIT). The weights are CC BY-NC 4.0
(non-commercial use) and gated, so the server downloads them with the user's
own Hugging Face token. Progress is printed as JSON lines like the other
scripts.
"""

import argparse
import json
import os
import sys
import time
import warnings

import numpy as np

warnings.filterwarnings("ignore")

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from wavio import read_any  # noqa: E402

CHECKPOINT = "muscriptor-large.safetensors"
SIZE = "large"
MODEL_ID = "muscriptor"
MODEL_LABEL = "MuScriptor large"

# the model's instrument names, by the stem they belong on. Anything pitched
# that is not here goes on "other"
STEM_OF = {
    "acoustic_guitar": "guitar",
    "clean_electric_guitar": "guitar",
    "distorted_electric_guitar": "guitar",
    "acoustic_bass": "bass",
    "electric_bass": "bass",
    "contrabass": "bass",
    "acoustic_piano": "piano",
    "electric_piano": "piano",
    "voice": "vocals",
}

# a note the model never closed is kept this long
MIN_LENGTH = 0.03


def emit(**kwargs):
    print(json.dumps(kwargs), flush=True)


def fail(message):
    emit(type="error", message=message)
    sys.exit(1)


def stem_for(instrument, stems):
    """the stem an instrument's notes go to, None to leave them out. On a four
    stem split the guitar and piano are inside "other", so their notes are too"""
    if instrument == "drums":
        return None
    stem = STEM_OF.get(instrument, "other")
    if stem in stems:
        return stem
    return "other" if "other" in stems else None


def notes_by_stem(notes, stems, duration):
    """sorts (instrument, pitch, start, end) into the JSON events of each stem"""
    out = {stem: [] for stem in stems}
    for instrument, pitch, start, end in notes:
        stem = stem_for(instrument, stems)
        if stem is None or start >= duration:
            continue
        out[stem].append(
            {
                "start": round(float(start), 3),
                "end": round(max(min(float(end), duration), float(start) + MIN_LENGTH), 3),
                "pitch": int(pitch),
                # the model says which notes are played, not how hard
                "velocity": 96,
                "instrument": instrument,
            }
        )
    for events in out.values():
        events.sort(key=lambda e: (e["start"], e["pitch"]))
    return out


def mix_down(paths):
    """(mono float32, sample rate): the song itself, or its stems added back
    together when the original is gone"""
    total = None
    rate = None
    for path in paths:
        audio, sr = read_any(path)
        mono = audio.mean(axis=0).astype(np.float32)
        if total is None:
            total, rate = mono, sr
            continue
        if sr != rate:
            raise RuntimeError("the stems have different sample rates")
        if len(mono) > len(total):
            total, mono = mono, total
        total = total.copy()
        total[: len(mono)] += mono
    return total, rate


def load_model(path, device):
    """MuScriptor's own loader puts the 5.5 GB of full precision weights on the
    card twice over. Here the model is built in memory and halved, and only
    then moved, so it takes about 3 GB of a GPU. The part that listens (the
    spectrogram and conditioning) stays in full precision, as theirs does"""
    import torch
    from muscriptor import transcription_model as tm
    from muscriptor.tokenizer.mt3 import MT3Tokenizer
    from safetensors import safe_open

    model = tm._build_model(torch.device("cpu"), tm._CONFIGS[SIZE])
    model.eval()
    if device == "cuda":
        model.half()
        model.condition_provider.float()

    own = model.state_dict()
    loaded = set()
    with safe_open(path, framework="pt", device="cpu") as f, torch.no_grad():
        for name in f.keys():
            ((key, value),) = tm._remap_single_codebook_keys({name: f.get_tensor(name)}).items()
            if key not in own:
                raise RuntimeError(f"unexpected weight {name}")
            own[key].copy_(value)
            loaded.add(key)
    missing = set(own) - loaded
    if missing:
        raise RuntimeError(f"{len(missing)} weights are missing, such as {sorted(missing)[0]}")

    target = torch.device(device)
    model.to(target)
    model.condition_provider.device = target
    for conditioner in model.condition_provider.conditioners.values():
        if hasattr(conditioner, "device"):
            conditioner.device = target
    tokenizer = MT3Tokenizer(instrument_vocabulary="MT3_FULL_PLUS", max_shift_steps=1001)
    return tm.TranscriptionModel(model=model, tokenizer=tokenizer, device=target)


def transcribe(model, audio, rate, on_progress):
    """[(instrument, pitch, start, end)] for the whole song"""
    import torch
    from muscriptor.events import NoteEndEvent, NoteStartEvent, ProgressEvent

    open_notes = {}
    notes = []
    with torch.inference_mode():
        for event in model.transcribe((torch.from_numpy(audio).unsqueeze(0), rate)):
            if isinstance(event, ProgressEvent):
                on_progress(event.completed / max(1, event.total))
            elif isinstance(event, NoteStartEvent):
                open_notes[event.index] = event
            elif isinstance(event, NoteEndEvent):
                start = event.start_event
                open_notes.pop(start.index, None)
                notes.append((start.instrument, start.pitch, start.start_time, event.end_time))
    for start in open_notes.values():
        notes.append((start.instrument, start.pitch, start.start_time, start.start_time))
    return notes


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", nargs="+", required=True, help="the song, or its stems to add together")
    parser.add_argument("--out-dir", required=True, help="where to write notes-<stem>.muscriptor.json")
    parser.add_argument("--stems", nargs="+", required=True, help="the stems to write notes for")
    parser.add_argument("--ckpt-dir", required=True)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--source", default="", help="what the input was, for the JSON")
    args = parser.parse_args()

    started = time.time()
    emit(type="progress", stage="separate", pct=0, message="Loading MuScriptor")
    try:
        import torch

        device = args.device if args.device == "cpu" or torch.cuda.is_available() else "cpu"
        model = load_model(os.path.join(args.ckpt_dir, CHECKPOINT), device)
    except Exception as err:  # noqa: BLE001
        fail(f"could not load MuScriptor: {err}")

    audio, rate = mix_down(args.input)
    duration = len(audio) / rate
    if duration < 0.5:
        fail("the audio is too short to transcribe")

    emit(type="progress", stage="separate", pct=5, message="Listening for notes")
    notes = transcribe(
        model, audio, rate, lambda done: emit(type="progress", stage="separate", pct=5 + int(done * 90))
    )

    os.makedirs(args.out_dir, exist_ok=True)
    counts = {}
    for stem, events in notes_by_stem(notes, args.stems, duration).items():
        path = os.path.join(args.out_dir, f"notes-{stem}.{MODEL_ID}.json")
        result = {
            "stem": stem,
            "notes": events,
            "duration": round(duration, 3),
            "source": args.source,
            "model": MODEL_LABEL,
        }
        # written aside first, so the player never reads half a file
        with open(path + ".part", "w", encoding="utf-8") as f:
            json.dump(result, f, separators=(",", ":"))
        os.replace(path + ".part", path)
        counts[stem] = len(events)

    emit(type="done", notes=counts, seconds=round(time.time() - started, 1), device=device)


if __name__ == "__main__":
    main()
