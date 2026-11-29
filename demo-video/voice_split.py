#!/usr/bin/env python3
"""Cuts paragraph recordings of the narration into one file per cue, at the pauses between sentences.

A voice (recorded or generated) sounds more natural read a paragraph at a time than a sentence at a time, but the
edit needs one file per cue of cues.py. This finds where each word is spoken (forced alignment with pocketsphinx,
`pip install pocketsphinx`), cuts at the quietest point between two cues, and writes words.json so that the edit
can time what happens on screen from the words themselves.

  voice_split.py <takes.json> <out dir>      then:  build.py voice-import <out dir>

takes.json: [{"file": "p1.mp3", "cues": ["01a", "01b", "01c", "01d"], "padded": false}, ...], paths relative to it.
"padded": the recording starts and ends with a throwaway "Okay." (a speech engine can clip the first or last word of
what it is given; the padding takes the clipping instead), and those two words are dropped.
"""
import json, os, re, subprocess, sys, wave
import numpy as np
from pocketsphinx import Decoder
from cues import CUES

SR = 48000
EXTRA = {'polymarket': 'P AA L IY M AA R K AH T', "polymarket's": 'P AA L IY M AA R K AH T S', 'pee': 'P IY', 'ess': 'EH S', 'gee': 'JH IY',
         'equalise': 'IY K W AH L AY Z'}
SPOKEN = (('$3.67', 'three dollars sixty-seven'), ('$7.91', 'seven dollars ninety-one'), ('150', 'a hundred and fifty'), ('22', 'twenty-two'),
          ('OddsUp', 'Odds Up'), ('“', ''), ('”', ''))


def spoken(sub):
    """The on-screen sentence as it is said: amounts in words, the product name in two words."""
    for a, b in SPOKEN:
        sub = sub.replace(a, b)
    return sub


def words_of(text):
    t = text.lower().replace('psg', 'pee ess gee').replace('g2', 'gee two').replace('-', ' ')
    return re.sub(r"[^a-z' ]", ' ', t).split()


def align(path, text):
    """[(word, start, end)] in seconds for the words of `text` in the recording."""
    raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'])
    d = Decoder(samprate=16000, loglevel='FATAL')
    for w, ph in EXTRA.items():
        if d.lookup_word(w) is None:
            d.add_word(w, ph, True)
    ws = words_of(text)
    unknown = [w for w in ws if d.lookup_word(w) is None]
    if unknown:
        sys.exit(f'{path}: no pronunciation for {unknown}; add them to EXTRA')
    d.set_align_text(' '.join(ws))
    d.start_utt(); d.process_raw(raw, full_utt=True); d.end_utt()
    return [(s.word.split('(')[0], s.start_frame / 100, (s.end_frame + 1) / 100) for s in d.seg() if not s.word.startswith('<')]


def main():
    takes_path, out = sys.argv[1], sys.argv[2]
    root = os.path.dirname(os.path.abspath(takes_path))
    text = {cid: spoken(sub) for cid, _, sub in CUES}
    os.makedirs(out, exist_ok=True)
    timings = {}
    for take in json.load(open(takes_path)):
        path = os.path.join(root, take['file'])
        ids = list(take['cues'])
        texts = [text[c] for c in ids]
        if take.get('padded'):
            ids, texts = ['-'] + ids + ['-'], ['okay'] + texts + ['okay']
        ws = align(path, ' '.join(texts))
        counts = [len(words_of(t)) for t in texts]
        if sum(counts) != len(ws):
            sys.exit(f'{path}: {len(ws)} words found, {sum(counts)} expected')
        raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', str(SR), '-f', 's16le', '-'])
        x = np.frombuffer(raw, np.int16).astype(np.float32) / 32768
        env = np.convolve(np.abs(x), np.ones(960) / 960, 'same')       # 20 ms loudness

        def quietest(t0, t1):
            a, b = max(0, int(t0 * SR)), min(len(x), int(t1 * SR))
            return (a + int(np.argmin(env[a:b]))) / SR if b > a else t0

        per, k = [], 0
        for n in counts:
            per.append(ws[k:k + n]); k += n
        cuts = [0.0] + [quietest(a[-1][2] - 0.10, b[0][1] + 0.06) for a, b in zip(per, per[1:])] + [len(x) / SR]
        for cid, w, t0, t1 in zip(ids, per, cuts, cuts[1:]):
            if cid == '-':
                continue
            s, e = max(t0, w[0][1] - 0.25), min(t1, w[-1][2] + 0.35)
            seg = x[int(s * SR):int(e * SR)]
            loud = np.where(np.abs(seg) > 0.01)[0]
            lead = max(0.0, loud[0] / SR - 0.02) if len(loud) else 0.0
            tail = min(len(seg) / SR, loud[-1] / SR + 0.06) if len(loud) else len(seg) / SR
            seg = seg[int(lead * SR):int(tail * SR)]
            with wave.open(os.path.join(out, f'{cid}.wav'), 'wb') as o:
                o.setnchannels(1); o.setsampwidth(2); o.setframerate(SR)
                o.writeframes((np.clip(seg, -1, 1) * 32767).astype(np.int16).tobytes())
            timings[cid] = [(wd, round(a - s - lead, 3), round(b - s - lead, 3)) for wd, a, b in w]
            edge = max(float(np.abs(seg[:480]).max()), float(np.abs(seg[-480:]).max()))
            print(f"{cid} {len(seg) / SR:5.2f} s  {len(w) / (len(seg) / SR) * 60:4.0f} wpm" + ('   <- does not start or end in silence' if edge > 0.06 else ''))
    json.dump(timings, open(os.path.join(out, 'words.json'), 'w'))
    missing = [c for c, _, _ in CUES if c not in timings]
    print(f'{len(timings)} cues -> {out}' + (f'; missing: {" ".join(missing)}' if missing else ''))


if __name__ == '__main__':
    main()
