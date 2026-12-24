/*
 * Hum Paste -- listens to the microphone and measures the pitch of your voice while you
 * hum. ui.js makes notes of it; paste.h plays them and gets Move to record them.
 *
 * Runs on Schwung's audio callback, once per 128 samples: no allocation, no I/O. The
 * microphone is only read while mode is HEAR, and only pitch and loudness are kept.
 */
#include "paste.h"
#include "pitch.h"

#define FRAMES 2800                  /* 32 seconds */

static struct {
    pitch_t p;
    struct { uint16_t hz, level; } f[FRAMES];      /* tenths of a Hz; of 65535 */
    int n, beat;                     /* beat: where in the song it began, in ticks, -1 = Move was stopped */
} M;

static void hear(int samples)
{
    float x[128];
    pitch_frame_t f;
    if (S.mode != HEAR || !host || !host->mapped_memory || samples != 128) return;
    const int16_t *in = (const int16_t *)(host->mapped_memory + host->audio_in_offset);
    for (int i = 0; i < 128; i++) x[i] = (in[i * 2] + in[i * 2 + 1]) / 65536.0f;
    if (!pitch_feed(&M.p, x, &f)) return;
    M.f[M.n].hz = (uint16_t)(f.hz * 10);
    M.f[M.n].level = (uint16_t)(f.level * 65535);
    if (++M.n == FRAMES) S.mode = QUIET;
}

static void *create(const char *dir, const char *json) { (void)dir; (void)json; paste_reset(); M.n = 0; return &S; }
static void destroy(void *i) { (void)i; }
static void on_midi(void *i, const uint8_t *m, int len, int source) { (void)i; (void)m; (void)len; (void)source; }

static void set_param(void *i, const char *key, const char *val)
{
    (void)i;
    if (!is(key, "hear")) { paste_param(key, val); return; }
    if (num(&val)) {
        if (pasting()) return;
        double beat = host && host->get_beat_position ? host->get_beat_position() : -1;
        all_off();
        for (size_t k = 0; k < sizeof M.p; k++) ((volatile uint8_t *)&M.p)[k] = 0;
        M.n = 0;
        M.beat = beat < 0 ? -1 : (int)(beat * TICKS);
        S.mode = HEAR;
    } else if (S.mode == HEAR) S.mode = QUIET;
}

/* "state": as in paste.h, then how many frames there are, the last pitch, where it began, the tempo
 * (of 100): the one Move plays in, also when it follows another clock
 * "f0", "f500"...: 500 frames from there on */
static int get_param(void *i, const char *key, char *buf, int len)
{
    (void)i;
    int o = 0;
    if (is(key, "state") && len >= 96) {
        o = paste_state(buf);
        o = put(buf, o, M.n);
        o = put(buf, o, M.n ? M.f[M.n - 1].hz : 0);
        o = put(buf, o, M.beat);
        o = put(buf, o, host && host->get_bpm ? (int)(host->get_bpm() * 100) : 0);
    } else if (*key == 'f' && len >= 500 * 12) {
        const char *s = key + 1;
        for (int k = num(&s), end = k + 500; k < end && k < M.n; k++) {
            o = put(buf, o, M.f[k].hz);
            o = put(buf, o, M.f[k].level);
        }
        if (!o) buf[o++] = ' ';
    } else return -1;
    buf[--o] = 0;
    return o;
}
static int get_error(void *i, char *b, int l) { (void)i; (void)b; (void)l; return 0; }

static void render(void *i, int16_t *out, int frames)
{
    (void)i;
    for (int n = 0; n < frames * 2; n++) ((volatile int16_t *)out)[n] = 0;
    hear(frames);
    paste_frame(frames);
}

__attribute__((visibility("default")))
plugin_api_v2_t *move_plugin_init_v2(const host_api_v1_t *h)
{
    static plugin_api_v2_t api = {
        MOVE_PLUGIN_API_VERSION_2, create, destroy, on_midi, set_param, get_param, get_error, render
    };
    host = h;
    return &api;
}
