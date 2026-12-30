# Hum Paste

A [Schwung](https://github.com/charlesvestal/schwung) tool for Ableton Move. Hum a melody into Move's microphone, hear it back as notes on the track you have selected, and paste it into a clip.

It finds the key you hummed in and keeps to it, so a note that was a little off lands where you meant it. Move itself records the melody, so it ends up as normal notes in a normal clip.

> Tried on a real Move, and tested against a simulated one. Back up sets you care about first.

## Install

In Schwung Manager (`http://move.local:7700`), choose **Install Custom Module → From GitHub URL** and paste this repository's address. Then open Hum Paste from Schwung's Tools menu.

Needs Schwung 1.11.0 or newer.

## Controls

| Do this | What happens |
| --- | --- |
| Record | Start humming, and again when you are done |
| Turn the wheel | Up or down an octave |
| Click the wheel | Paste it into the selected track |
| Knob 1 | Key of this melody. It listens for it, or you choose, or any note goes |
| Knob 2 | Timing: as sung, 1/16, 1/8 or 1/4 |
| Knob 3 | Fewer or more notes |
| Track buttons, Play | Move's own |
| Back | Stops humming or a paste; otherwise leaves |

## Good to know

- **Use headphones.** Otherwise the microphone hears Move too. If a cable is in the audio input, that is used in place of the microphone.
- **Sing "da-da-da".** Two notes of the same pitch need a small gap to be told apart.
- **One voice at a time**, 32 seconds or 16 bars at most. It hears one note at a time, so no chords.
- **Hum while Move plays** and the notes land on the beat, where you sang them. If Move is stopped, the timing stays as you sang it, at the tempo of the set.
- **Only empty clips.** Nothing you have made is changed. Your last melody is kept, so you can leave, pick an empty slot on Move and come back.
- **Changing track stops a paste.**
- **Leave the volume knob alone during a paste.** A fast turn can make a note or two late.
- **Track 1 must listen to MIDI channel 1**, track 2 to channel 2 and so on, as they do from the start. If you have changed that on Move, the notes don't get there.
- **4/4 only**, on tracks 1 to 4, not on drum tracks.
- **No sound is saved or sent.** Only pitch and loudness are kept, on your Move.

## How well it hears

Measured on 16 recordings by four people who hum songs, none of them used to set it up. A note counts as right when its pitch is right and it starts within 0.15 seconds. The key and starting time were not counted against the singer.

| | Score (F1) |
| --- | --- |
| Hum Paste, finding the key itself | 85% |
| Hum Paste, any note | 79% |
| Spotify's [Basic Pitch](https://github.com/spotify/basic-pitch), standard settings, one voice | 66% |

Basic Pitch is made for any instrument and for chords, and does more than this. For one voice, a plain pitch tracker did better here, and it is small enough to follow you live.

The recordings are from [HumTrans](https://huggingface.co/datasets/dadinghh2/HumTrans) (CC BY-NC 4.0). None of them are in this repository. `node tests/accuracy.mjs ../schwung/src/` fetches them and measures Hum Paste again.

## Build it yourself

You need Node, Python and Schwung's sources.

```sh
pip install ziglang==0.13.0
git clone --depth 1 --branch v1.11.0 https://github.com/charlesvestal/schwung ../schwung
./build.sh ../schwung/src/
```

`build.sh` runs the real module against a simulated Move with a made-up voice, then packs `hum-paste-module.tar.gz`.

To release, set `version` in `hum-paste/module.json` and push a tag with the same number, such as `v0.1.0`. GitHub builds, tests, attaches the package and updates `release.json`.

Pasting is the same code in both modules, and a release stops if they differ. So after a change there, push both repositories before the tags. `./tests/same.sh ../schwung-chord-paste` checks it.

## How it works

- `src/pitch.h`: the pitch of your voice, 86 times a second, with the [YIN](http://audition.ens.fr/adc/pdf/2002_JASA_YIN.pdf) method.
- `hum-paste/ui.js`: the screen, the controls, and making notes of the pitch.
- `src/paste.h`: the timing. It presses Move's Record just before the next place where the bars fit the loop, plays them from the top, and presses Record again when all bars have gone by. The same file as in [Chord Paste](https://github.com/phixofor/schwung-chord-paste).
- `tests/`: a model of Move in C, and the tests.

## Credits

[SHMOVE](https://github.com/ClownBaby420/schwung-shmove) by clownbaby showed how a tool can see Move's clips and be tested without one. The header in `src/host/` is from Schwung, © Charles Vestal, MIT (see `src/host/LICENSE-schwung`).

MIT license.
