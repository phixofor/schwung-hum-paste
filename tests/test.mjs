/* node tests/test.mjs sim.wasm path/to/schwung/src/ [0/3: the first of three parts]
 * The real ui.js + the real dsp + a model of Move + a made-up voice in the microphone. */
import fs from 'fs'; import assert from 'assert'; import os from 'os';
const [, , WASM, R, PART = '0/1'] = process.argv, FR = 128 / 44.1, HOME = '/data/UserData/schwung/modules/tools/hum-paste/', M = '/data/UserData/schwung/move_model';
const mod = new WebAssembly.Module(fs.readFileSync(WASM)), imports = {};
for (const i of WebAssembly.Module.imports(mod)) (imports[i.module] ??= {})[i.name] = () => 0;
const W = new WebAssembly.Instance(mod, imports).exports; W._initialize?.();
const get = (w, i = 0) => W.get(w, i), put = (w, v) => W.put_(w, v), mem = () => new Uint8Array(W.memory.buffer, W.mem(), 16384);

/* ---------- Schwung ---------- */
let T, files, said, shown, exits, mode, drum, ts, used, json, blind, lines, key, loops, speaker, line;
Date.now = () => Math.floor(T);
globalThis.files_ = { remove(f) { delete files[f]; } };
const model = () => {
    if (blind) return null;
    const mine = used.map((s, i) => ({ slot: s, id: 100 + i, region: [0, 4], loop: [0, 4], loop_on: 1 })), here = get(2);
    if (here) mine.push({ slot: 7, id: 7, region: [0, get(4)], loop: [0, get(4)], loop_on: 1 });
    return '{"master_db":-inf,' + JSON.stringify({ valid: 1, ts, selected_track: get(15), tracks: [0, 1, 2, 3].map(i => {
        if (i === get(15)) return { mode: here || used.length ? 1 : 2, playing_slot: here ? 7 : used.length ? used[0] : -1, start_beats: here ? get(3) : 0, drum_rack: drum, slots: mine };
        const l = loops[i]; return l ? { mode: 1, playing_slot: 0, start_beats: l[1], drum_rack: 0, slots: [{ slot: 0, id: 50 + i, region: [0, l[0]], loop: [0, l[0]], loop_on: 1 }] } : { mode: 2, playing_slot: -1, start_beats: 0, drum_rack: 0, slots: [] }; }) }).slice(1);
};
Object.assign(globalThis, {
    clear_screen() { lines = []; }, print(x, y, s) { assert(typeof s === 'string' && !/undefined|NaN|null/.test(s), 'prints ' + s); assert(x >= 0 && x + s.length * 6 <= 129, 'off screen: ' + s); lines.push(s); shown = lines.join('|'); },
    text_width: s => s.length * 6, fill_rect(x, y, w, h) { assert([x, y, w, h].every(Number.isInteger) && x >= 0 && y >= 9 && w > 0 && x + w <= 128 && y + h <= 54, 'off screen ' + [x, y, w, h]); },
    host_read_file(f) { if (f === M + '.json') return files[M + '_on'] === undefined ? null : json; return files[f] ?? null; }, host_write_file(f, s) { files[f] = String(s); return true; },
    host_exit_module() { exits++; onUnload(); }, shadow_request_exit() {}, host_send_screenreader(t) { said.push(t); }, host_announce_screenreader(t) { said.push(t); }, shadow_get_display_mode: () => 1, shadow_get_move_ui_mode: () => mode,
    host_get_move_info: () => ({ valid: true, rootNote: key[0], scale: key[1], selectedTrack: get(15), tempo: bpm }), host_line_in_connected: () => line, host_speaker_active: () => speaker,
    host_module_set_param_blocking(k, v) { assert.equal(typeof v, 'string'); const b = new TextEncoder().encode(k + '\0' + v + '\0'); assert(b.length < 16384); mem().set(b); W.param(); return true; },
    host_module_get_param(k) { mem().set(new TextEncoder().encode(k + '\0')); const n = W.ask(); return n < 0 ? null : new TextDecoder().decode(mem().slice(0, n)); }, move_midi_inject_to_move(p) { W.inj(...p); }
});
const src = fs.readFileSync(new URL('../hum-paste/ui.js', import.meta.url), 'utf8'), tmp = os.tmpdir() + '/hum_ui_' + process.pid + '.mjs';
fs.writeFileSync(tmp, src.replaceAll('/data/UserData/schwung/shared/', R + 'shared/').replace("import * as os from 'os';", 'const os = files_;') + '\nexport const now = () => ({ seq, take, config, key, mode });');
const ui = await import(tmp); fs.unlinkSync(tmp);

/* ---------- a voice ---------- */
let bpm = 100, voice = null, seed = 5; const rnd = () => { seed = seed * 1103515245 + 12345 & 0x7fffffff; return seed / 0x7fffffff * 2 - 1; };
/* notes: [beat, beats, note]. It slides into each note, wobbles, is a little out of tune and breathes. */
const sing = (notes, o = {}) => { voice = { notes, at: 0, ph: 0, f: 0, amp: 0, late: .02, off: .2, vib: .25, loud: .2, noise: .004, ...o }; };
const WAVE = Float64Array.from({ length: 1024 }, (_, i) => { const p = 2 * Math.PI * i / 1024; return (Math.sin(p) + .5 * Math.sin(2 * p) + .25 * Math.sin(3 * p) + .1 * Math.sin(5 * p)) * .5; });
const speak = () => {
    const out = new Int16Array(W.memory.buffer, W.mic(), 256); if (!voice) { out.fill(0); return; }
    const s = voice.at / 44100, b = (s - voice.late) * bpm / 60, n = voice.notes.find(x => b >= x[0] && b < x[0] + x[1] - .06), want = n ? n[2] + voice.off + voice.vib * Math.sin(s * 34) : 0, loud = voice.loud;
    if (n) voice.f = voice.f ? voice.f + (want - voice.f) * .143 : want - 1;      /* once per block: a slide of about 20 ms */
    const step = voice.f ? 1024 * 440 * 2 ** ((voice.f - 69) / 12) / 44100 : 0;
    voice.at += 128;
    for (let i = 0; i < 128; i++) {
        voice.amp += ((n ? 1 : 0) - voice.amp) * .0011; voice.ph = (voice.ph + step) % 1024;
        out[i * 2] = out[i * 2 + 1] = Math.max(-32768, Math.min(32767, (WAVE[voice.ph | 0] * voice.amp * loud + rnd() * voice.noise) * 32767));
    }
};
/* ---------- playing it ---------- */
let F = 0;
const frame = () => { T += FR; if (++F % 7 === 0) json = model(); speak(); W.frame_step(); if (exits === 0) tick(); };
const run = ms => { for (let i = 0; i < ms / FR; i++) frame(); }, until = b => { while (get(1) < b) frame(); };
const cc = (n, v) => onMidiMessageInternal([0xB0, n, v]), click = () => { cc(3, 127); cc(3, 0); }, rec = () => { cc(86, 127); cc(86, 0); }, back = () => { cc(51, 127); cc(51, 0); };
const wheel = (d = 1) => cc(14, d > 0 ? d : 128 + d), knob = (k, d = 1) => { for (let i = 0; i < 2 * Math.abs(d); i++) cc(71 + k, d > 0 ? 1 : 127); };
const open = (o = {}) => {
    T = 1e6; files = o.files || {}; said = []; shown = ''; exits = 0; mode = 2; drum = 0; ts = [4, 4]; used = []; blind = 0; json = null; key = o.key || [-1, '']; loops = o.loops || []; speaker = false; line = false; voice = null; bpm = o.bpm || 100;
    W.sim_reset(); put(4, bpm); put(5, o.track ?? 1); put(2, o.quant ?? 4); put(3, o.countin || 0); if (o.play) put(0, 1);
    init(); run(400);
};
/* hum from a beat of the song on, to the end of the melody */
const hum = (at, notes, o) => { until(at); rec(); sing(notes, o); const len = Math.max(...notes.map(n => n[0] + n[1])); run((len + .4) * 60000 / bpm); rec(); voice = null; run(60); };
const free = (notes, o) => { rec(); sing(notes, o); run((Math.max(...notes.map(n => n[0] + n[1])) + .4) * 60000 / bpm); rec(); voice = null; run(60); };
const seq = () => ui.now().seq, heard = () => seq().notes.map(n => [n[0] / 96, n[2]]);
const TUNE = [[0, 1, 57], [1, .5, 60], [1.5, .5, 62], [2, 1.5, 64], [3.5, .5, 62], [4, 1, 60], [5, 1, 57], [6, 2, 55]];
const until_ = f => { for (let i = 0; i < 90000 && !f(); i++) frame(); };
const finish = () => { for (let i = 0; i < 90000 && !/^(Pasted|Got|No clip|Move didn't|Stopped)/.test(said.at(-1)); i++) frame(); };
/* Each note of the clip is where it was heard: at the same place in the loop that plays. And the clip begins where that loop does. */
const gcd = (a, b) => b ? gcd(b, a % b) : a;
const pasted = (loop = 0, origin = 0) => {
    const s = seq(), len = s.len / 96, off = get(3) - Math.round(get(3) / 4) * 4, at = Math.round(get(3) / 4) * 4, from = at;
    const want = s.notes.map(([a, b, m]) => [((a / 96 + from - at) % len + len) % len, (b - a) / 96, m]).sort((x, y) => x[0] - y[0]), have = Array.from({ length: get(10) }, (_, i) => [get(11, i) + off, get(12, i) - get(11, i), get(13, i)]).sort((x, y) => x[0] - y[0]);
    assert.equal(said.at(-1), 'Pasted: ' + len / 4 + (len > 4 ? ' bars' : ' bar')); assert(off <= .01 && off > -.2); assert.deepEqual(have.map(h => h[2]), want.map(w => w[2]));
    want.forEach((w, i) => { const d = have[i][0] - w[0]; assert(d > -.01 && d < .12, `note ${i} at ${have[i][0]}, not ${w[0]}`); assert(Math.abs(have[i][1] - w[1]) < .45); });
    if (loop) assert.equal((at - origin) % gcd(loop, len), 0, 'the clip starts at ' + at); assert.equal(get(4), len); assert.equal(get(5), 0); assert.equal(get(14), 0); assert.equal(get(8), 0); assert.equal(get(6), 2);
};
let n = 0, bad = 0, all = 0; const [part, parts] = PART.split('/').map(Number);
const t = (name, f) => { if (all++ % parts !== part || (process.env.ONLY && !name.includes(process.env.ONLY))) return; try { f(); n++; console.log('ok  ', name); } catch (e) { bad++; console.log('FAIL', name, '|', e.message.split('\n').slice(0, 3).join(' '), process.env.V ? e.stack : ''); } };

t('says what to do', () => { open(); assert(/Press Record and hum/.test(shown), shown); speaker = true; back; run(100); });
t('hummed to a beat: the right notes in the right places', () => { for (const b of [80, 100, 140]) { open({ play: 1, bpm: b }); hum(8, TUNE); assert.deepEqual(heard(), TUNE.map(n => [n[0], n[2]])); assert.equal(seq().len, 768); } });
t('low, high, quiet, loud, noisy, out of tune, wobbly voices', () => { for (const [d, o] of [[-14, {}], [12, {}], [19, {}], [0, { loud: .012, noise: .0004 }], [0, { loud: .9 }], [0, { noise: .02 }], [0, { off: -.45 }], [0, { off: .45 }], [0, { vib: .4 }]]) { open({ play: 1 }); hum(8, TUNE.map(n => [n[0], n[1], n[2] + d]), o); const got = heard(), k = got[0]?.[1] - 57 - d; assert(Math.abs(k) <= 1, d + JSON.stringify(o)); assert.deepEqual(got.map(g => [g[0], g[1] - k]), TUNE.map(n => [n[0], n[2] + d]), d + JSON.stringify(o)); } });
t('the same note again and again is as many notes', () => { open({ play: 1 }); hum(8, [0, 1, 2, 3].map(i => [i, .8, 60])); assert.deepEqual(heard(), [[0, 60], [1, 60], [2, 60], [3, 60]]); });
t('starts in the middle of the loop: stays there', () => { open({ play: 1, loops: [[16, 4]] }); hum(4 + 16 + 8, TUNE); assert.equal(seq().len, 768); assert.deepEqual(heard(), TUNE.map(n => [n[0], n[2]])); open({ play: 1, loops: [[16, 4]] }); hum(4 + 16 + 12, [[0, 2, 60], [2, 2, 62], [4, 2, 64], [6, 2, 65], [8, 2, 67]]); assert.equal(seq().len, 1536); assert.deepEqual(heard(), [[0, 62 + 2], [2, 65], [4, 67], [12, 60], [14, 62]].sort((a, b) => a[0] - b[0])); });
t('pressing Record early or late does not move it', () => { for (const e of [-3.3, -.5, -.1]) { open({ play: 1 }); hum(12 + e, TUNE.map(n => [n[0] - e, n[1], n[2]])); assert.deepEqual(heard(), TUNE.map(n => [n[0], n[2]]), e + ''); } });
t('Move stopped: as sung, from the first note on', () => { open(); free(TUNE.map(n => [n[0] + 1.37, n[1], n[2]])); heard().forEach(([a, m], i) => { assert.equal(m, TUNE[i][2]); assert(Math.abs(a - TUNE[i][0]) < .12, a + ' ' + TUNE[i][0]); }); assert.equal(seq().notes[0][0], 0); assert(/as sung/.test(shown), shown); });
t('the key: found from the melody, or chosen', () => { open({ play: 1 }); hum(8, TUNE.map((n, i) => i === 3 ? [2, 1.5, 64.45] : n)); assert.deepEqual(heard().map(h => h[1]), TUNE.map(n => n[2])); const a = seq().notes.length; knob(0); run(400); assert(/any note/.test(shown), shown); for (let i = 0; i < 12; i++) { knob(0); run(400); const s = new Set([0, 2, 4, 5, 7, 9, 11].map(x => (x + i) % 12)); seq().notes.forEach(q => assert(s.has(q[2] % 12), i + ': ' + q[2])); } knob(0); run(400); assert.equal(seq().notes.length, a); });
t('a chosen key belongs to its melody: the next one is listened to', () => { open({ play: 1 }); hum(8, TUNE); knob(0, 8); run(400); assert.equal(ui.now().key, 6); back(); run(700); const keep = files; open({ play: 1, files: keep }); assert.equal(ui.now().key, 6); hum(8, [[0, 1, 60], [1, 1, 65], [2, 1, 70], [3, 1, 65]]); assert.deepEqual(heard().map(h => h[1]), [60, 65, 70, 65]); });
t('the slow knobs wait until they rest; a click does not', () => { open({ play: 1 }); hum(8, TUNE); run(300); const a = seq(); for (let i = 0; i < 6; i++) { knob(0); run(90); assert.equal(seq(), a); } run(300); assert.notEqual(seq(), a); assert.equal(ui.now().key, 4); const b = seq(); knob(2); click(); assert.notEqual(seq(), b); finish(); pasted(); });
t('as good in two keys: the one of the set', () => { const five = [[0, 1, 60], [1, 1, 62], [2, 1, 64], [3, 1, 67]]; open({ play: 1, key: [7, 'Major'] }); hum(8, five); assert.equal(ui.now().key, 7); open({ play: 1, key: [2, 'Minor'] }); hum(8, five); assert.equal(ui.now().key, 5); });
t('wheel: octaves; other knobs: timing, more or fewer notes', () => { open({ play: 1 }); hum(8, TUNE); wheel(); run(200); assert.equal(heard()[0][1], 69); wheel(-1); wheel(-1); run(200); assert.equal(heard()[0][1], 45); for (let i = 0; i < 9; i++) { wheel(); knob(1); knob(2, i < 4 ? 1 : -1); run(80); assert(seq().notes.every(q => q[2] >= 0 && q[2] < 128 && q[1] > q[0] && q[1] <= seq().len)); } });
t('heard back in time, and quiet while humming', () => { open({ play: 1 }); hum(8, TUNE); run(3000); assert(get(9) > 0); rec(); run(50); assert.equal(get(14), 0); const s = get(9); run(1500); assert.equal(get(9), s); rec(); run(100); });
for (const o of [{}, { quant: 0 }, { quant: 1 }, { quant: 8 }, { bpm: 60 }, { bpm: 174 }, { loops: [[16, 0]] }, { loops: [[16, 8]] }, { loops: [[4, 4], null, [32, 4]] }, { loops: [[12, 0]] }, { loops: [[16, 0]], quant: 0 }, { loops: [[16, 4]], quant: 8, off: 1 }, { loops: [[5, 0]] }])
    t('paste ' + JSON.stringify(o), () => { for (const w of [0, 1.7, 3.9, 9.5]) { open({ play: 1, ...o }); hum(12, TUNE); until(24 + w); click(); finish(); if (o.off) { assert(/^Pasted/.test(said.at(-1)), said.at(-1)); continue; } const l = (o.loops || []).filter(x => x && x[0] % 4 === 0).sort((a, b) => b[0] - a[0])[0]; pasted(l?.[0], l?.[1]); assert.equal(get(7), 0); } });
t('paste while stopped: starts Move', () => { for (const loops of [[], [[16, 12]]]) { open({ loops }); free(TUNE); click(); run(50); if (loops[0]) loops[0][1] = 0; finish(); pasted(loops[0]?.[0], 0); assert.equal(get(7), 1); } });
t('after a paste it is quiet until something is changed', () => { open({ play: 1 }); hum(8, TUNE); click(); finish(); const s = get(9); run(6000); assert.equal(get(9), s); wheel(); run(3000); assert(get(9) > s); });
t('silence and noise give no notes, and keep what there was', () => { open({ play: 1 }); hum(8, TUNE); const a = heard(); rec(); run(2000); rec(); run(60); assert.equal(said.at(-1), 'Heard nothing. Closer?'); assert.deepEqual(heard(), a); open(); rec(); sing([], { noise: .05 }); run(3000); rec(); run(60); assert(/Heard nothing/.test(said.at(-1)), said.at(-1) + ' ' + JSON.stringify(seq()?.notes)); });
t('nothing heard: the key of the melody before stays', () => { open({ play: 1, key: [7, 'Major'] }); hum(8, [[0, 1, 60], [1, 1, 65], [2, 1, 64], [3, 1, 67]]); assert.equal(ui.now().key, 0); rec(); run(2000); rec(); run(60); assert(/Heard nothing/.test(said.at(-1))); assert.equal(ui.now().key, 0); });
t('a quick melody with fewest notes: more notes, not thrown away', () => { open({ play: 1, bpm: 140 }); hum(8, TUNE); knob(2, -4); run(400); assert.equal(ui.now().config.detail, 0); hum(24, Array.from({ length: 12 }, (_, i) => [i * .5, .45, 57 + [0, 3, 5, 7][i % 4]])); assert.equal(heard().length, 12, said.at(-1)); assert.equal(said.at(-1), '12 notes'); knob(2, 9); run(400); knob(2, -9); run(400); assert.equal(heard().length, 12); });
t('Schwung does not answer now and then: nothing goes missing', () => { const g = host_module_get_param, long = Array.from({ length: 14 }, (_, i) => [i, .9, 57 + [0, 3, 5, 7][i % 4]]); for (const lost of [1, 2, 99]) { open({ play: 1, bpm: 60 }); hum(8, TUNE); until(20); rec(); sing(long); run(14400); let n = lost; globalThis.host_module_get_param = k => k === 'f500' && n-- > 0 ? null : g(k); try { rec(); } finally { globalThis.host_module_get_param = g; } voice = null; run(60); if (lost < 5) assert.deepEqual(heard().map(h => h[1]), long.map(n => n[2])); else { assert.equal(said.at(-1), 'Lost it. Hum again'); assert.equal(heard().length, TUNE.length); } } });
t('more than 16 bars: the first 16, and says so', () => { open({ play: 1, bpm: 170 }); hum(8, Array.from({ length: 42 }, (_, i) => [i * 2, 1.8, i < 32 ? 57 : 69])); assert.equal(seq().len, 16 * 384); assert.equal(heard().length, 32); assert(heard().every(h => h[1] < 62)); assert.equal(said.at(-1), 'Only 16 bars fit'); });
t('as sung, a little before the first bar: stays first', () => { for (const loops of [[], [[8, 0]]]) { open({ play: 1, loops }); hum(16, TUNE); knob(1, -1); run(200); assert.equal(ui.now().take.timing, 0); hum(32, TUNE.map(n => [n[0] + (n[0] ? 0 : -.12), n[1], n[2]]), { late: 0 }); const h = heard(); assert.deepEqual(h.map(x => x[1]), TUNE.map(n => n[2]), JSON.stringify(h)); assert(h[0][0] < .1, h[0][0] + ''); } });
t('the melody is saved at once, however it is closed', () => { open({ play: 1 }); hum(8, TUNE); const a = heard(), keep = files; open({ files: keep }); assert.deepEqual(heard(), a); });
t('32 seconds is the most: stops by itself', () => { open({ play: 1, bpm: 120 }); until(8); rec(); sing(Array.from({ length: 90 }, (_, i) => [i, .9, 57 + i * 5 % 8])); run(34000); voice = null; assert.notEqual(ui.now().mode, 5); assert.equal(seq().len, 16 * 384); assert(seq().notes.length > 50, seq().notes.length + ''); });
const refuses = (name, set, text) => t(name, () => { open({ play: 1 }); hum(8, TUNE); set(); run(300); click(); run(300); assert.equal(said.at(-1), text); assert(shown.includes(text), shown); assert.equal(get(6), 0); });
refuses('a clip in use is left alone', () => { used = [2]; }, 'Pick an empty clip');
refuses('drum track', () => { drum = 1; }, 'That is a drum track');
refuses('Session view', () => { mode = 1; }, 'Open a track first');
refuses('other time signatures', () => { ts = [3, 4]; }, 'Only in 4/4');
refuses("Schwung can't read the set", () => { blind = 1; }, "Can't see the clips");
t('Move does not record: says so', () => { open({ play: 1 }); hum(8, TUNE); put(7, 1); click(); finish(); assert.equal(said.at(-1), "Move didn't record"); run(500); assert.equal(get(14), 0); });
t('Back stops humming, stops a paste, then leaves; the melody is there next time', () => { open({ play: 1 }); hum(8, TUNE); const a = heard(); rec(); run(700); back(); run(60); assert.equal(exits, 0); assert.notEqual(ui.now().mode, 5); for (const w of [30, 1500, 6000]) { click(); run(w); back(); run(400); assert.equal(get(5) + get(19), 0); assert.equal(get(14), 0); put(6, 0); run(300); } back(); run(700); assert.equal(exits, 1); assert(!Object.keys(files).some(f => f.startsWith(M))); const keep = files; open({ files: keep }); assert.deepEqual(heard(), a); });
t('Play stops Move in a paste: Record is not pressed again', () => { open({ play: 1 }); hum(8, TUNE); click(); run(6000); const r = get(6); W.inj(0x0B, 0xB0, 85, 127); run(2500); assert.equal(said.at(-1), 'Stopped'); assert.equal(get(6), r); assert.equal(get(14), 0); });
t('closed from outside: nothing rings, Move does not go on recording', () => { for (const w of [-1, 300, 7000]) { open({ play: 1 }); hum(8, TUNE); run(300); if (w >= 0) { click(); run(w); } exits = 1; onUnload(); for (let i = 0; i < 60; i++) W.frame_step(); assert.equal(get(5), 0); } });
/* the button on Move, or a change that only shows in what Schwung reads of the set */
const track = (n, button) => { if (button) cc(43 - n, 127); put(5, n); };
t('another track in the middle of a paste: stops, and Record is not pressed on that one', () => { for (const button of [1, 0]) for (const w of [40, 700, 2400, 5000, -1]) { open({ play: 1 }); hum(8, TUNE); until(17); click(); if (w < 0) until_(() => get(19) > 0); else run(w); if (!/^(WAIT|RECORD)$/.test(['', '', 'WAIT', 'RECORD'][+host_module_get_param('state').split(' ')[0]] || 'no')) assert.fail('no paste at ' + w); const r = get(6); track(3, button); run(9000); assert.equal(get(6), r, 'pressed Record at ' + w); assert.equal(get(5) + get(19), 0); assert.equal(get(14), 0); assert.equal(said.at(-1), 'Stopped: other track'); } });
t('another track, and Schwung does not answer at first: stops all the same', () => { const g = host_module_set_param_blocking; open({ play: 1 }); hum(8, TUNE); until(17); click(); run(700); const r = get(6); let n = 3; globalThis.host_module_set_param_blocking = (k, v) => k === 'drop' && n-- > 0 ? false : g(k, v); try { track(3, 1); run(9000); } finally { globalThis.host_module_set_param_blocking = g; } assert.equal(get(6), r); assert.equal(said.at(-1), 'Stopped: other track'); });
t('the same track again changes nothing; another one after the paste is no fault', () => { open({ play: 1 }); hum(8, TUNE); until(17); click(); run(700); track(1, 1); finish(); assert(/^Pasted/.test(said.at(-1)), said.at(-1)); open({ play: 1 }); hum(8, TUNE); until(17); click(); until_(() => get(6) === 2); run(100); track(3, 1); run(3000); assert(!/No clip|Stopped/.test(said.at(-1)), said.at(-1)); });
t('closed from outside when Record is pressed but Move still waits: it does not begin later', () => { for (const o of [{ quant: 32 }, { countin: 1 }]) { open({ play: 1, ...o }); hum(8, TUNE); until(18); click(); until_(() => get(19) > 0); run(30); exits = 1; onUnload(); for (let i = 0; i < 9000; i++) W.frame_step(); assert.equal(get(5) + get(19), 0, JSON.stringify(o)); } });
/* Schwung goes on saying Session view when a track button is pressed: it doesn't look while a tool is open */
t('opened in Session view: a track button is enough', () => { open({ play: 1 }); hum(8, TUNE); mode = 1; click(); run(300); assert.equal(said.at(-1), 'Open a track first'); track(1, 1); run(300); click(); finish(); pasted(); mode = 3; put(6, 0); run(300); click(); run(300); assert.equal(said.at(-1), 'Open a track first'); });
/* Shift + volume + Back: ui.js is gone, without onUnload, and dsp.so runs on */
const aside = ms => { for (let i = 0; i < ms / FR; i++) W.frame_step(); };
t('put aside: goes quiet, and Move does not go on recording', () => { open({ play: 1 }); hum(8, TUNE); run(1000); aside(2500); const s = get(9); aside(20000); assert.equal(get(9), s); assert.equal(get(14), 0); for (const begun of [() => get(19) > 0, () => get(5), () => +host_module_get_param('state')[0] === 3]) { open({ play: 1 }); hum(8, TUNE); click(); until_(begun); aside(30000); assert.equal(get(5) + get(19), 0); assert.equal(get(14), 0); assert.equal(get(6), 2); } });
t('closed from outside: the choice is remembered, and the logs are gone', () => { open(); free(TUNE); wheel(); knob(0, 5); knob(1, 2); run(500); const a = heard(), key = ui.now().key; const L = '/data/UserData/schwung/'; for (const l of ['move_model.log', 'phase_model.log']) files[L + l] = 'x'; onUnload(); assert(!Object.keys(files).some(f => f.endsWith('.log'))); const keep = files; open({ files: keep }); assert.deepEqual(heard(), a); assert.equal(ui.now().key, key); assert.equal(ui.now().config.octave, 1); });
t('Move follows another clock, and the tempo of the set is another: the notes are where they were sung', () => { const g = host_get_move_info; globalThis.host_get_move_info = () => ({ ...g(), tempo: 120 }); try { for (const b of [100, 124, 140]) { open({ play: 1, bpm: b }); hum(8, TUNE); assert.deepEqual(heard(), TUNE.map(n => [n[0], n[2]]), b + ''); } } finally { globalThis.host_get_move_info = g; } });
t('1500 random events: nothing rings or records afterwards', () => { let s = 3; const r = k => { s = s + 0x6D2B79F5 | 0; let x = Math.imul(s ^ s >>> 15, 1 | s); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) % k; }; open({ play: 1, bpm: 170 }); sing(Array.from({ length: 4000 }, (_, i) => [i / 2, .45, 55 + i * 7 % 12]));
    for (let i = 0; i < 1500; i++) { const a = r(10); if (a < 3) wheel(r(2) ? 1 : -1); else if (a < 5) knob(r(3), r(2) ? 1 : -1); else if (a === 5) click(); else if (a === 6) rec(); else if (a === 7 && r(5) === 0) W.inj(0x0B, 0xB0, 85, 127); else if (a === 8 && r(3) === 0) put(6, 0); else if (a === 9 && r(6) === 0) track(r(4), 1); run(r(300)); }
    for (let i = 0; i < 3 && !exits; i++) { back(); run(800); } assert.equal(exits, 1); for (let i = 0; i < 80; i++) W.frame_step(); assert.equal(get(14), 0); assert.equal(get(5) + get(19), 0); });
console.log(n, 'passed', bad, 'failed'); process.exit(bad ? 1 : 0);
