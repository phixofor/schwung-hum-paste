/* node tests/accuracy.mjs path/to/schwung/src/          (after build.sh)
 *
 * How well the module hears real people: the points in the README, 100 = every note right
 * and none too many. 40 recordings of people humming known songs go through the real dsp
 * and the real hear(). Some seconds, and the first time some 40 MB to download.
 *
 * The recordings are from HumTrans (Liu et al., CC BY-NC 4.0). They are fetched to
 * build/humtrans and must stay out of this repository. */
import fs from 'fs'; import os from 'os'; import zlib from 'zlib';
const SCHWUNG = process.argv[2], HERE = new URL('..', import.meta.url).pathname, CLIPS = HERE + 'build/humtrans/', FRAME = 512 / 44100;
const { revision, clips } = JSON.parse(fs.readFileSync(HERE + 'tests/humtrans.json'));

/* ---------- the recordings, straight out of two big zips ---------- */
async function grab(zip, at, size, to) {
    if (fs.existsSync(CLIPS + to)) return;
    const r = await fetch(`https://huggingface.co/datasets/dadinghh2/HumTrans/resolve/${revision}/${zip}`, { headers: { Range: `bytes=${at}-${at + size + 600}` } });
    if (r.status !== 206) throw new Error(`${zip}: ${r.status}`);
    const b = Buffer.from(await r.arrayBuffer()), from = 30 + b.readUInt16LE(26) + b.readUInt16LE(28), raw = b.subarray(from, from + size);
    fs.writeFileSync(CLIPS + to, b.readUInt16LE(8) === 8 ? zlib.inflateRawSync(raw) : raw);
}
fs.mkdirSync(CLIPS, { recursive: true });
for (let i = 0; i < clips.length; i += 6) await Promise.all(clips.slice(i, i + 6).flatMap(([id, a, b, c, d]) => [grab('all_wav.zip', a, b, id + '.wav'), grab('all_midi.zip', c, d, id + '.mid')]));

/* The song as written: [seconds, note]. */
function song(b) {
    const div = b.readUInt16BE(12), all = [];
    for (let i = 14; i < b.length;) {
        const end = i + 8 + b.readUInt32BE(i + 4);
        let p = i + 8, t = 0, st = 0;
        const num = () => { let v = 0, c; do { c = b[p++]; v = v << 7 | c & 127; } while (c & 128); return v; };
        while (p < end) {
            t += num();
            if (b[p] & 128) st = b[p++];
            if (st >= 0xF0) { const type = st === 0xFF ? b[p++] : 0, n = num(); if (type === 0x51) all.push([t, 0, b.readUIntBE(p, 3) / 1e6]); p += n; continue; }
            const two = st >> 4 !== 12 && st >> 4 !== 13, n = b[p++], v = two ? b[p++] : 0;
            if (st >> 4 === 9 && v) all.push([t, 1, n]);
        }
        i = end;
    }
    let beat = .5, at = 0, sec = 0;
    const notes = [];
    for (const [t, isNote, v] of all.sort((x, y) => x[0] - y[0] || x[1] - y[1])) { sec += (t - at) / div * beat; at = t; if (isNote) notes.push([sec, v]); else beat = v; }
    return notes;
}

/* ---------- the module ---------- */
const mod = new WebAssembly.Module(fs.readFileSync(HERE + 'build/sim.wasm')), imports = {};
for (const i of WebAssembly.Module.imports(mod)) (imports[i.module] ??= {})[i.name] = () => 0;
const W = new WebAssembly.Instance(mod, imports).exports; W._initialize?.();
const mem = () => new Uint8Array(W.memory.buffer, W.mem(), 16384), tell = s => mem().set(new TextEncoder().encode(s + '\0'));
const tmp = os.tmpdir() + '/hum_accuracy_' + process.pid + '.mjs';
fs.writeFileSync(tmp, fs.readFileSync(HERE + 'hum-paste/ui.js', 'utf8').replaceAll('/data/UserData/schwung/shared/', SCHWUNG + 'shared/').replace("import * as os from 'os';", '') + '\nexport { hear, findKey, DETAIL, NORMAL, MAJOR };');
const ui = await import(tmp); fs.unlinkSync(tmp);

function listen(wav) {
    const pcm = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.length - wav.length % 2)), frames = [];      /* mono, 44.1 kHz */
    W.sim_reset(); tell('hear\0' + 1); W.param();
    for (let i = 0; i + 128 <= pcm.length; i += 128) {
        if (i % 12800 === 0) { tell('state'); W.ask(); }                  /* as ui.js does: dsp.so stops when nobody asks */
        const mic = new Int16Array(W.memory.buffer, W.mic(), 256);
        for (let k = 0; k < 128; k++) mic[k * 2] = mic[k * 2 + 1] = pcm[i + k];
        W.frame_step();
    }
    for (let i = 0; ; i += 500) {
        tell('f' + i);
        const n = W.ask(), v = new TextDecoder().decode(mem().slice(0, n)).split(' ').map(Number);
        for (let k = 0; k + 1 < v.length; k += 2) frames.push([v[k] / 10, v[k + 1]]);
        if (v.length < 1000) return frames;
    }
}

/* How many notes have the right pitch and start within .15 s. People begin where they like and
 * when they like, so the whole melody may be moved up or down, and in time. */
function right(got, want) {
    const steps = {};
    for (const g of got) for (const w of want) if (Math.abs(g[0] - w[0]) < 2) steps[g[1] - w[1]] = (steps[g[1] - w[1]] || 0) + 1;
    let best = 0;
    for (const step of Object.keys(steps).sort((a, b) => steps[b] - steps[a]).slice(0, 6).map(Number)) for (let late = -.3; late < 2; late += .04) {
        const used = new Set();
        for (const w of want) { const q = got.findIndex((g, i) => !used.has(i) && g[1] - step === w[1] && Math.abs(g[0] - late - w[0]) <= .15); if (q >= 0) used.add(q); }
        best = Math.max(best, used.size);
    }
    return best;
}

const sum = {};
for (const [id] of clips) {
    const frames = listen(fs.readFileSync(CLIPS + id + '.wav')), want = song(fs.readFileSync(CLIPS + id + '.mid')).filter(n => n[0] < frames.length * FRAME - 1);
    const [, shortest, dip] = ui.DETAIL[ui.NORMAL], any = ui.hear(frames, null, shortest, dip), key = ui.findKey(any, -1), inKey = ui.hear(frames, ui.MAJOR.map(m => (m + key) % 12), shortest, dip);
    const who = /^[FM]0[24]/.test(id) ? 'not used to set it up' : 'used to set it up';
    for (const [name, notes] of [['finds the key', inKey], ['any note', any]]) {
        const s = sum[`${who}, ${name}`] ??= [0, 0], got = notes.map(n => [n[0] * FRAME, n[2]]);
        s[0] += 2 * right(got, want); s[1] += got.length + want.length;
    }
}
for (const name of Object.keys(sum).sort()) console.log((100 * sum[name][0] / sum[name][1]).toFixed(1), name);
