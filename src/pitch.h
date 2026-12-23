/*
 * The pitch of one voice, 86 times a second (the YIN method: de Cheveigne & Kawahara, 2002).
 *
 * Runs on the audio callback: no allocation, and the same amount of work in every block.
 * The sound is taken down to 11 kHz first, which is plenty for a voice.
 */
#ifndef PITCH_H
#define PITCH_H
#include <stdint.h>

#define PITCH_RATE  11025            /* 44100 / 4 */
#define PITCH_HOP   128              /* samples at that rate: a frame every 11.6 ms */
#define PITCH_WIN   384              /* 35 ms */
#define PITCH_LAGS  168              /* down to 66 Hz, a low C */
#define PITCH_MIN   10               /* up to 1100 Hz */
#define PITCH_TAPS  32

typedef struct {
    float in[PITCH_TAPS + 128];      /* 44.1 kHz, for the filter */
    float x[PITCH_WIN + PITCH_LAGS]; /* 11 kHz */
    float hp_x, hp_y;
    int fresh;
} pitch_t;

typedef struct { float hz, sure, level; } pitch_frame_t;      /* hz 0 = no pitch; sure 0..1; level 0..1, rms */

static const float pitch_fir[PITCH_TAPS / 2] = {              /* low-pass at 4 kHz, symmetric */
    0.000914f, 0.001796f, 0.002723f, 0.003075f, 0.001647f, -0.002644f, -0.009707f, -0.017418f,
    -0.021596f, -0.017080f, 0.000305f, 0.031626f, 0.073518f, 0.118397f, 0.156343f, 0.178101f
};

static float pitch_sqrt(float v) { return v > 0 ? __builtin_sqrtf(v) : 0; }

static void pitch_find(const pitch_t *p, pitch_frame_t *f)
{
    float d[PITCH_LAGS + 1], sum = 0, power = 0;
    for (int i = 0; i < PITCH_WIN; i++) power += p->x[i + PITCH_LAGS / 2] * p->x[i + PITCH_LAGS / 2];
    f->hz = f->sure = 0;
    f->level = pitch_sqrt(power / PITCH_WIN);
    d[0] = 1;
    for (int l = 1; l <= PITCH_LAGS - 1; l++) {
        float s = 0;
        const float *a = p->x, *b = p->x + l;
        for (int i = 0; i < PITCH_WIN; i++) { float e = a[i] - b[i]; s += e * e; }
        sum += s;
        d[l] = sum > 0 ? s * l / sum : 1;
    }
    /* the first dip that is deep enough, else the deepest */
    int at = 0;
    for (int l = PITCH_MIN; l < PITCH_LAGS - 1; l++)
        if (d[l] < 0.15f && d[l] <= d[l + 1]) { at = l; break; }
    if (!at) for (int l = at = PITCH_MIN; l < PITCH_LAGS - 1; l++) if (d[l] < d[at]) at = l;
    if (d[at] > 0.4f || at >= PITCH_LAGS - 2) return;
    float a = d[at - 1], b = d[at], c = d[at + 1], w = a - 2 * b + c, off = w > 1e-9f ? (a - c) / (2 * w) : 0;
    if (off > 1) off = 1;
    if (off < -1) off = -1;
    f->hz = PITCH_RATE / (at + off);
    f->sure = 1 - d[at];
}

/* 128 samples, -1..1. Returns 1 when there is a new frame. */
static int pitch_feed(pitch_t *p, const float *s, pitch_frame_t *f)
{
    for (int i = 0; i < PITCH_TAPS; i++) p->in[i] = p->in[i + 128];
    for (int i = 0; i < 128; i++) {                           /* take away rumble */
        p->hp_y = 0.993f * (p->hp_y + s[i] - p->hp_x);
        p->hp_x = s[i];
        p->in[PITCH_TAPS + i] = p->hp_y;
    }
    for (int i = 0; i < PITCH_WIN + PITCH_LAGS - 32; i++) p->x[i] = p->x[i + 32];
    for (int i = 0; i < 32; i++) {
        const float *a = p->in + i * 4 + 1;
        float v = 0;
        for (int k = 0; k < PITCH_TAPS / 2; k++) v += pitch_fir[k] * (a[k] + a[PITCH_TAPS - 1 - k]);
        p->x[PITCH_WIN + PITCH_LAGS - 32 + i] = v;
    }
    p->fresh += 32;
    if (p->fresh < PITCH_HOP) return 0;
    p->fresh = 0;
    pitch_find(p, f);
    return 1;
}
#endif
