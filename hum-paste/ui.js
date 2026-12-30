/*
 * Hum Paste -- hum a melody, get it as notes, click to paste them into an empty clip.
 *
 *   Record         start humming, and again when you are done
 *   Wheel          octave
 *   Click          paste
 *   Knobs 1-3      key, timing, more or fewer notes
 *   Track, Play    Move's own
 *   Back           stop what is going on, else leave
 *
 * dsp.so measures the pitch of your voice (src/pitch.h), plays the notes and gets Move
 * to record them (src/paste.h). Here the pitch is made into notes: see hear().
 *
 * One file on purpose: Schwung keeps imported modules in memory, so after an update a
 * second file could stay the old one until Move is restarted.
 */

import * as os from 'os';
import {
    MidiCC, MoveBack, MoveRec, MoveMainButton, MoveMainKnob, MoveKnob1, MoveRow1, MoveRow4
} from '/data/UserData/schwung/shared/constants.mjs';
import { decodeDelta } from '/data/UserData/schwung/shared/input_filter.mjs';
import { announce } from '/data/UserData/schwung/shared/screen_reader.mjs';

const HOME = '/data/UserData/schwung/modules/tools/hum-paste/';
const CONFIG = HOME + 'config.json';                 /* the name Schwung keeps when the module is updated */
const TAKE = HOME + 'take.json';                     /* the last melody, to pick a clip on Move and come back: pitch and loudness, no sound */
/* Schwung writes what it reads of Move's set to MODEL while MODEL_ON exists: which track is
 * selected, which slots hold clips, and the beat a clip started on. */
const MODEL_ON = '/data/UserData/schwung/move_model_on';
const MODEL = '/data/UserData/schwung/move_model.json';
const MODEL_LOGS = ['/data/UserData/schwung/move_model.log', '/data/UserData/schwung/phase_model.log'];      /* it writes these too, and they only grow */

const TICKS = 96, BAR = 4 * TICKS;                   /* per beat, as in dsp.so */
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const KEYS = ['C/Am', 'Db/Bbm', 'D/Bm', 'Eb/Cm', 'E/C#m', 'F/Dm', 'F#/D#m', 'G/Em', 'Ab/Fm', 'A/F#m', 'Bb/Gm', 'B/G#m'];
const TIMING = [['as sung', 0], ['1/16', 24], ['1/8', 48], ['1/4', 96]];
const NORMAL = 2, DETAIL = [['fewest', 20, 99], ['fewer', 15, 14], ['normal', 11, 10], ['more', 8, 7], ['most', 5, 5]];     /* shortest note, in frames; dip between two, in dB */
const FRAME = 512 / 44100;                           /* seconds between two measurements */
const LATE = .04;                                    /* ...and how far behind the voice they are */
const WAIT = 2, RECORD = 3, DONE = 4, HEAR = 5;      /* what dsp.so is doing */
const POLL_MS = 40, DRAW_MS = 60, SETTLE_MS = 90, REST_MS = 250, CHECK_MS = 1500, NOTE_MS = 3500, LEAVE_MS = 500;

/* ---------- from pitch to notes ---------- */
const mod = (v, n) => ((v % n) + n) % n;

/* frames: [hz, level]. Gives [from, to, note, strength], from and to in frames.
 * scale: the notes to choose from, 0-11, or null for all twelve.
 * The numbers were fitted on 24 recordings of people humming known songs and checked on
 * 16 others, by other people: 79 points of 100, and 88 when the key is known. To measure it
 * again: tests/accuracy.mjs. */
function hear(frames, scale, shortest, dip) {
    const n = frames.length, top = frames.map(f => f[1]).sort((a, b) => a - b)[Math.floor(n * .95)] || 0;
    const heard = frames.map(([hz, level]) => hz && level > top * .12 ? 69 + 12 * Math.log2(hz / 440) : null);
    /* one moment an octave off is a mistake */
    const voice = heard.map((v, i) => {
        if (v === null) return v;
        const near = heard.slice(Math.max(0, i - 6), i + 7).filter(x => x !== null).sort((a, b) => a - b), d = v - near[near.length >> 1];
        return Math.abs(Math.abs(d) - 12) < 1.5 ? v - 12 * Math.sign(d) : v;
    });
    const sung = voice.filter(v => v !== null);
    if (!sung.length || top < 60) return [];
    /* nobody hums exactly in tune with the piano: find by how much */
    let x = 0, y = 0;
    voice.forEach((v, i) => { if (i && v !== null && voice[i - 1] !== null && Math.abs(v - voice[i - 1]) < .15) { x += Math.cos(2 * Math.PI * v); y += Math.sin(2 * Math.PI * v); } });
    const off = Math.atan2(y, x) / 2 / Math.PI, keys = [];
    for (let k = Math.floor(Math.min(...sung)) - 1; k <= Math.max(...sung) + 2; k++) if (!scale || scale.includes(mod(k, 12))) keys.push(k);
    /* The cheapest way through the notes: being off a note costs, and so does moving to
     * another, so a slide or a wobble doesn't become notes of its own. K = silence. */
    const K = keys.length, back = [];
    let cost = new Array(K).fill(1e9).concat(0);
    for (let i = 0; i < n; i++) {
        let low = 0;
        for (let k = 1; k < K; k++) if (cost[k] < cost[low]) low = k;
        const next = new Array(K + 1), from = new Array(K + 1), v = voice[i], move = Math.min(cost[low] + 6, cost[K] + 3), mover = cost[low] + 6 < cost[K] + 3 ? low : K;
        for (let k = 0; k < K; k++) {
            const d = v === null ? 0 : v - off - keys[k], c = v === null ? .35 : Math.min(3, d * d / 1.62);
            if (cost[k] <= move) { next[k] = cost[k] + c; from[k] = k; } else { next[k] = move + c; from[k] = mover; }
        }
        from[K] = cost[low] + 1.5 < cost[K] ? low : K;
        next[K] = (from[K] === K ? cost[K] : cost[low] + 1.5) + (v === null ? 0 : 1.6);
        cost = next; back.push(from);
    }
    let k = cost.indexOf(Math.min(...cost));
    const path = new Array(n);
    for (let i = n - 1; i >= 0; i--) { path[i] = k; k = back[i][k]; }
    /* the same note again: the voice dips in between */
    const db = frames.map(f => 20 * Math.log10(Math.max(f[1], 1))), loud = db.map((v, i) => ((i ? db[i - 1] : v) + v + (i < n - 1 ? db[i + 1] : v)) / 3), out = [];
    const most = (a, b) => { let m = -99; for (let i = a; i < b; i++) m = Math.max(m, loud[i]); return m; };
    for (let i = 0, j; i < n; i = j) {
        for (j = i; j < n && path[j] === path[i];) j++;
        if (path[i] === K) continue;
        let a = i;
        for (let q = i + 4; q < j - 4; q++)
            if (loud[q] <= loud[q - 1] && loud[q] <= loud[q + 1] && q - a >= shortest && Math.min(most(Math.max(a, q - 14), q), most(q + 1, Math.min(j, q + 15))) - loud[q] >= dip) { out.push([a, q, keys[path[i]]]); a = q; }
        out.push([a, j, keys[path[i]]]);
    }
    return out.filter(o => o[1] - o[0] >= shortest).map(o => [...o, Math.min(1, Math.max(...frames.slice(o[0], o[1]).map(f => f[1])) / top)]);
}

/* The key that holds most of what was sung; the key of the set when it is as good. */
function findKey(notes, ofSet) {
    const held = new Array(12).fill(0);
    notes.forEach(n => { held[mod(n[2], 12)] += n[1] - n[0]; });
    const all = held.reduce((a, b) => a + b, 0) || 1;
    let best = 0, most = -1;
    for (let k = 0; k < 12; k++) {
        const s = MAJOR.reduce((v, m) => v + held[(m + k) % 12], 0) / all + (k === ofSet ? .05 : 0);
        if (s > most + 1e-9) { most = s; best = k; }
    }
    return best;
}

/* Notes in ticks, laid where they belong in a loop of 1, 2, 4, 8 or 16 bars. cut: there was more than 16.
 * t: { frames, tempo, beat: the tick it began on, -1 if Move was stopped,
 *      loop, origin: the loop that played: its bars, 0 = none, and the tick it began on } */
function arrange(notes, t, grid) {
    const per = FRAME * t.tempo / 60 * TICKS, free = t.beat < 0;
    const zero = free ? -notes[0][0] * per : t.beat - t.origin - LATE * t.tempo / 60 * TICKS;
    const q = v => grid ? Math.round(v / grid) * grid : Math.round(v), out = [];
    for (const [a, b, n, strength] of notes) {
        const x = { from: q(a * per + zero), to: q(b * per + zero), n, v: Math.round(60 + 60 * strength) }, last = out[out.length - 1];
        x.to = Math.max(x.to, x.from + (grid || 12));
        if (last && x.from <= last.from) { if (x.to - x.from > last.to - last.from) out[out.length - 1] = { ...x, from: last.from }; continue; }
        if (last && (last.to > x.from || x.from - last.to <= Math.max(grid, 24))) last.to = x.from;      /* sing on into the next */
        out.push(x);
    }
    const first = Math.floor((out[0].from + (grid ? 0 : 24)) / BAR) * BAR, bars = Math.ceil((out[out.length - 1].to - first - 48) / BAR);
    const len = BAR * ([1, 2, 4, 8].find(x => x >= bars) || 16);
    const all = out.filter(x => x.from < first + len).map(x => {
        const a = Math.max(x.from, first), from = mod(a - (t.loop ? 0 : first), len);      /* sung a little before the first bar: on it */
        return [from, Math.min(len, from + x.to - a), x.n, x.v];
    });
    return { len, cut: all.length < out.length, notes: all.filter(x => x[1] - x[0] > 6).slice(0, 256).sort((a, b) => a[0] - b[0]) };
}

/* ---------- what is chosen ---------- */
let config = {}, take = null, seq = null, key = -1;
let note = '', noteAt = 0;                           /* on the bottom line for a while */
let dirty = true, makeAt = 0, soundAt = 0, trace = [];

function save() { host_write_file(CONFIG, JSON.stringify(config)); }
function keep() { if (take) host_write_file(TAKE, JSON.stringify(take)); }

function keyOfSet() {
    const m = host_get_move_info();
    if (!m || !m.valid || m.rootNote < 0) return -1;
    return m.scale === 'Major' ? m.rootNote : m.scale === 'Minor' ? (m.rootNote + 3) % 12 : -1;
}
/* Make notes of the take, by the knobs. Hearing it is the slow part, so octave and timing go without.
 * With "fewest" there may be nothing left of a quick melody: then a little more, up to most. */
let notes = [], heard = {};
function make(most) {
    const as = take.key + ' ' + config.detail;
    makeAt = 0;
    if (heard.take !== take || heard.as !== as) {
        const [, shortest, dip] = DETAIL[config.detail];
        notes = take.key < 2 ? hear(take.frames, null, shortest, dip) : null;
        key = take.key === 0 ? findKey(notes, keyOfSet()) : take.key - 2;                    /* -1 = all twelve */
        if (key >= 0) notes = hear(take.frames, MAJOR.map(m => (m + key) % 12), shortest, dip);
        heard = { take, as };
        if (!notes.length && config.detail < most) { config.detail++; say('Notes: ' + DETAIL[config.detail][0]); return make(most); }
    }
    seq = notes.length ? arrange(notes, take, TIMING[take.timing][1]) : null;
    if (seq) seq.notes = seq.notes.map(([a, b, n, v]) => [a, b, Math.max(0, Math.min(127, n + 12 * config.octave)), v]);
    soundAt = Date.now();
    dirty = true;
}

/* Say it now, make the notes when the knob rests. */
function turn(knob, d) {
    if (!seq || mode === HEAR || pasting()) return;
    let said;
    if (knob < 0) { config.octave = Math.max(-3, Math.min(3, config.octave + d)); said = 'Octave ' + (config.octave > 0 ? '+' : '') + config.octave; }
    if (knob === 0) { take.key = mod(take.key + d, 14); said = take.key === 0 ? 'Key: I listen' : take.key === 1 ? 'Key: any note' : 'Key: ' + KEYS[take.key - 2]; }
    if (knob === 1) { take.timing = mod(take.timing + d, TIMING.length); if (take.beat >= 0) config.timing = take.timing; said = 'Timing: ' + TIMING[take.timing][0]; }
    if (knob === 2) { config.detail = Math.max(0, Math.min(DETAIL.length - 1, config.detail + d)); said = 'Notes: ' + DETAIL[config.detail][0]; }
    makeAt = Math.max(makeAt, Date.now() + (knob === 0 || knob === 2 ? REST_MS : SETTLE_MS));
    say(said);
}

/* ---------- humming ---------- */
let began = null;
function startHum() {
    if (pasting()) return;
    if (!tell('hear', 1)) return;
    began = { loop: seen ? seen.loop : 0, origin: told.origin || 0 };
    trace = []; note = ''; dirty = true;
    announce('Hum');
    poll();
}
function stopHum() {
    tell('hear', 0);
    poll();
    const frames = [], old = take, detail = config.detail;
    for (let i = 0; i < count; i += 500) {
        const numbers = 2 * Math.min(500, count - i);
        let v = [];
        for (let k = 0; k < 5 && v.length < numbers; k++) v = String(host_module_get_param('f' + i) || '').split(' ').map(Number);      /* now and then Schwung doesn't answer */
        if (v.length < numbers) return say('Lost it. Hum again');
        for (let k = 0; k < numbers; k += 2) frames.push([v[k] / 10, v[k + 1]]);
    }
    /* without a beat to hum to, the timing stays as sung */
    if (frames.length) { take = { ...began, tempo: tempo > 0 ? tempo / 100 : 120, beat, frames, key: 0, timing: beat < 0 ? 0 : config.timing }; make(NORMAL); }
    if (!frames.length || !seq) { take = old; config.detail = detail; if (take) make(NORMAL); say('Heard nothing. Closer?'); return; }
    keep();
    if (seq.cut) say('Only 16 bars fit'); else announce(seq.notes.length + ' notes');
}

/* ---------- Move ---------- */
let mode = 0, tick = -1, busy = 0, pressed = 0, count = 0, pitch = 0, beat = -1, tempo = 0;      /* what dsp.so last said */
let told = {};
let paste = null;                                    /* { track, had: clips there before, until, start, over } */
const pasting = () => mode === WAIT || mode === RECORD || (paste && !paste.over);

function tell(k, v) { return host_module_set_param_blocking(k, String(v), 100); }
function tellIfNew(k, v) { if (told[k] !== v && tell(k, v)) told[k] = v; }
function poll() {
    const s = String(host_module_get_param('state') || '').split(' ').map(Number);
    if (s.length !== 8) return false;
    if (s[0] !== mode || s[1] !== tick || s[4] !== count) dirty = true;
    [mode, tick, busy, pressed, count, pitch, beat, tempo] = s;
    return true;
}
function forget(path) { try { os.remove(path); } catch (e) { /* not there */ } }

/* ---------- pasting: from here to the screen the same in schwung-chord-paste and schwung-hum-paste ---------- */
/* The selected track and the longest loop that plays on another, or null when Schwung can't see them. */
function look() {
    try {
        /* a fader all the way down is written as -inf, which isn't JSON */
        const m = JSON.parse(host_read_file(MODEL).replace(/-?\b(inf|nan)\b/g, 'null')), t = m.valid && m.tracks[m.selected_track];
        if (!t || m.selected_track > 3) return null;
        const here = t.slots.find(s => s.slot === t.playing_slot);
        const loops = [];
        let loop = 0, origin = 0;
        m.tracks.forEach((o, i) => {
            const c = i !== m.selected_track && o.mode === 1 && o.slots.find(s => s.slot === o.playing_slot);
            if (!c) return;
            const [a, b] = c.loop_on ? c.loop : c.region, bars = (b - a) / 4, on = Math.round(o.start_beats / 4) * 4;
            if (!(bars > 0 && bars <= 16) || bars !== Math.round(bars) || Math.abs(on - o.start_beats) >= .2) return;
            loops.push(bars);
            if (bars > loop) { loop = bars; origin = on * TICKS; }
        });
        return {
            track: m.selected_track, t, here, loops, loop, origin,
            /* no slot is current when an empty one was picked (mode 2), or before anything was played */
            empty: t.playing_slot < 0 ? t.mode === 2 || !t.slots.length : !here,
            four: m.ts[0] === 4 && m.ts[1] === 4
        };
    } catch (e) { return null; }
}
let seen = null, seenAt = 0;
let onTrack = false;                                 /* a track button was pressed: Schwung doesn't notice while a tool is open */

function say(text) { note = text; noteAt = Date.now(); dirty = true; announce(text); }

function startPaste() {
    if (!seq || pasting()) return;
    const s = seen = look(), view = shadow_get_move_ui_mode(), m = host_get_move_info(), bars = seq.len / BAR;
    if (!s) return say("Can't see the clips");
    if (view === 3 || (view === 1 && !onTrack)) return say('Open a track first');      /* Move records in Note mode only */
    if (s.t.drum_rack === 1) return say('That is a drum track');
    if (!s.four) return say('Only in 4/4');
    if (!s.empty) return say('Pick an empty clip');
    tellIfNew('ch', s.track);
    tellIfNew('origin', s.origin);
    if (soundAt) sound();
    /* start at the first bar that fits every loop that plays as well as its beginning does: 4 bars go on bar 5 of 16 too */
    const gcd = (a, b) => b ? gcd(b, a % b) : a;
    let cycle = s.loops.length && 1;
    while (s.loops.some(l => cycle % gcd(l, bars))) cycle++;
    if (!tell('paste', cycle * BAR)) return say('Try again');
    /* it can take twice round, and Move's own launch quantization, before it starts */
    paste = { track: s.track, had: s.t.slots.map(c => c.id), until: Date.now() + (2 * cycle + 10) * 240000 / (m && m.tempo > 0 ? m.tempo : 60), start: -1, over: 0 };
    config.pasted = 1;
    save();
    note = '';
    announce('Pasting');
    poll();
}

/* Another track was picked. Move stops recording by itself then, and Record would now go to that track.
 * If dsp.so doesn't answer, watchPaste() asks again. */
function strayed() { if (!tell('drop', 1)) return; paste = null; told.origin = undefined; say('Stopped: other track'); }

function watchPaste(t) {
    if (!paste) return;
    if (seen && seen.track !== paste.track) { if (paste.over) paste = null; else strayed(); return; }
    const clip = seen && seen.here && !paste.had.includes(seen.here.id) ? seen.here : null;
    if (paste.over) {                                /* did Move keep what it should? */
        if (t - paste.over < CHECK_MS) return;
        const bars = clip ? (clip.loop[1] - clip.loop[0]) / 4 : 0;
        say(!clip ? 'No clip. Check Move' : bars === seq.len / BAR ? 'Pasted: ' + bars + (bars > 1 ? ' bars' : ' bar') : 'Got ' + bars + ' bars, not ' + seq.len / BAR);
        paste = null;
        return;
    }
    if (clip && seen.t.mode === 1) {
        const start = Math.round(seen.t.start_beats * TICKS);
        if (start !== paste.start && start >= 0 && tell('start', start)) paste.start = start;
    }
    if (mode === DONE) { paste.over = t; told.origin = undefined; }
    else if (mode !== WAIT && mode !== RECORD) { paste = null; told.origin = undefined; say('Stopped'); }
    else if (mode === WAIT && t > paste.until) { tell('quiet', 1); paste = null; say("Move didn't record"); }
}

function sound() {
    if (tell('seq', [seq.len, ...seq.notes.flat()].join(' '))) soundAt = 0;
}

/* Closed from outside: what waits in dsp.so is thrown away, so let go of Record and the notes from here. */
function letGo() {
    poll();
    if (pressed) [127, 0].forEach(v => move_midi_inject_to_move([0x0B, 0xB0, MoveRec, v]));
    tell('drop', 1);
    if (seq && told.ch !== undefined) new Set(seq.notes.map(n => n[2])).forEach(n => move_midi_inject_to_move([0x28, 0x80 | told.ch, n, 0]));
}

/* ---------- the screen ---------- */
let drawnAt = 0;
const fit = (s, w) => { while (text_width(s) > w) s = s.slice(0, -1); return s; };
const right = (s, y) => print(127 - text_width(s), y, s, 1);
const LOW = 55, TOP = 12, HIGH = 39;                 /* the bottom line; the picture */

function draw() {
    clear_screen();
    if (mode === HEAR) {
        print(0, 0, 'Humming', 1);
        right(Math.floor(count * FRAME) + ' s', 0);
        const now = trace.filter(v => v), lo = Math.min(...now, 48), hi = Math.max(...now, 60);
        trace.slice(-126).forEach((v, i) => { if (v) fill_rect(i, TOP + Math.round((hi - v) * (HIGH - 2) / (hi - lo)), 2, 2, 1); });
        print(0, LOW, 'Record: done', 1);
        return;
    }
    if (!seq) {
        print(0, 0, 'Hum Paste', 1);
        print(0, 18, 'Press Record and hum.', 1);
        print(0, 30, 'Record again: done.', 1);
        print(0, LOW, fit(note || (host_line_in_connected() ? 'Listens to line in' : host_speaker_active() ? 'Headphones help' : ''), 128), 1);
        return;
    }
    print(0, 0, key < 0 ? 'any note' : KEYS[key], 1);
    right(TIMING[take.timing][0], 0);
    /* the notes, as in a clip */
    const lo = Math.min(...seq.notes.map(n => n[2])), hi = Math.max(...seq.notes.map(n => n[2]));
    for (const [from, to, n] of seq.notes) {
        const a = Math.floor(from * 128 / seq.len), b = Math.floor(to * 128 / seq.len);
        fill_rect(a, TOP + 1 + Math.round((hi - n) * (HIGH - 4) / Math.max(1, hi - lo)), Math.max(1, b - a - 1), 2, 1);
    }
    if (tick >= 0) fill_rect(Math.min(127, Math.floor(tick * 128 / seq.len)), TOP, 1, HIGH, 1);
    if (mode === WAIT) print(0, LOW, 'Get ready...', 1);
    else if (mode === RECORD) print(0, LOW, 'Pasting', 1);
    else print(0, LOW, fit(note || (config.pasted ? seq.notes.length + ' notes, ' + seq.len / BAR + (seq.len > BAR ? ' bars' : ' bar') : 'Click wheel to paste'), 128), 1);
}

/* ---------- Schwung's hooks ---------- */
let ready = false, polledAt = 0, leaving = 0, left = false, turned = [];

globalThis.init = function () {
    told = {}; mode = 0; tick = -1; busy = 0; pressed = 0; count = 0; paste = null; seen = null; seenAt = 0; onTrack = false; ready = false; take = null; seq = null; trace = [];
    polledAt = 0; leaving = 0; left = false; turned = []; note = ''; drawnAt = 0; dirty = true; makeAt = 0; soundAt = 0;
    try { config = JSON.parse(host_read_file(CONFIG)) || {}; } catch (e) { config = {}; }
    config = { timing: 1, detail: 2, octave: 0, ...config };
    [MODEL, ...MODEL_LOGS].forEach(forget);          /* an old MODEL would be out of date; the logs grew if Move was turned off with this open */
    host_write_file(MODEL_ON, '');
    try { take = JSON.parse(host_read_file(TAKE)); if (take) make(NORMAL); } catch (e) { take = null; seq = null; }
};

globalThis.tick = function () {
    const t = Date.now();
    if (!ready) ready = poll();                      /* dsp.so is loaded in the background */
    if (leaving) {
        if (left || (t - leaving < LEAVE_MS && (busy || t - leaving < 60))) { if (!left) poll(); return; }
        left = true;
        host_exit_module();                          /* ends in Schwung's Tools menu... */
        if (typeof shadow_request_exit === 'function') shadow_request_exit();      /* ...so go on to Move */
        return;
    }
    const was = mode;
    if (ready && t - polledAt >= POLL_MS) {
        polledAt = t;
        poll();
        if (mode === HEAR) trace.push(pitch ? 69 + 12 * Math.log2(pitch / 4400) : 0);
        else if (was === HEAR) stopHum();            /* 32 seconds: full */
    }
    if (t - seenAt >= (paste ? 20 : 100)) {
        seenAt = t;
        seen = look();
    }
    const move = host_get_move_info();
    if (ready && mode !== HEAR && !pasting()) {
        if (makeAt && t >= makeAt) make(DETAIL.length - 1);
        if (move && move.selectedTrack >= 0) tellIfNew('ch', move.selectedTrack);
        if (seen) tellIfNew('origin', seen.origin);
        if (told.ch !== undefined && soundAt && t >= soundAt && seq && !(seen && seen.t.drum_rack === 1)) sound();
    }
    watchPaste(t);
    if (note && t - noteAt > NOTE_MS) { note = ''; dirty = true; }
    if (dirty && t - drawnAt >= DRAW_MS) { drawnAt = t; dirty = false; draw(); }
};

globalThis.onMidiMessageInternal = function (data) {
    if (!data || leaving || (data[0] & 0xF0) !== MidiCC) return;
    const cc = data[1], v = data[2];
    if (!ready && cc !== MoveBack) return;
    if (cc === MoveBack) {
        if (!v) return;
        if (mode === HEAR) { tell('hear', 0); poll(); say('Stopped'); return; }
        if (pasting()) { tell('quiet', 1); paste = null; told.origin = undefined; say('Stopped'); return; }
        leaving = Date.now();
        save();
        keep();
        tell('quiet', 1);
    } else if (cc === MoveRec || (cc === MoveMainButton && (mode === HEAR || !seq))) { if (v) mode === HEAR ? stopHum() : startHum(); }
    else if (cc === MoveMainButton) { if (v) { if (makeAt) make(DETAIL.length - 1); startPaste(); } }
    else if (cc >= MoveRow4 && cc <= MoveRow1) { if (v) { onTrack = true; if (paste && !paste.over && MoveRow1 - cc !== paste.track) strayed(); } }      /* sooner than MODEL tells */
    else if (cc === MoveMainKnob) { const d = decodeDelta(v); if (d) turn(-1, Math.sign(d)); }
    else if (cc >= MoveKnob1 && cc < MoveKnob1 + 3) {
        const k = cc - MoveKnob1;
        turned[k] = (turned[k] || 0) + Math.sign(decodeDelta(v));
        if (Math.abs(turned[k]) >= 2) { turn(k, Math.sign(turned[k])); turned[k] = 0; }       /* two clicks a step: calmer */
    }
};
globalThis.onMidiMessageExternal = function () {};

globalThis.onUnload = function () {
    if (!left) { letGo(); if (ready) { save(); keep(); } }
    forget(MODEL_ON);
    MODEL_LOGS.forEach(forget);
};
