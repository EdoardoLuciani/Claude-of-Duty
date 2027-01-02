/* The network's maths for training, where it is most of the work: `weigh` scores options as
 * squad-policy.ts does in the game, and `blame` adds up how each weight moves those scores.
 * learn.ts compiles this for the machine it runs on. Plain loops: the compiler vectorises them. */
#include <string.h>

enum { H = HIDDEN, VALUE_IN = CONTEXT + TRUTH };
/* Weights leaving each input, then the biases: see SHAPES in squad-policy.ts and learn.ts. */
enum { SITUATION = (CONTEXT + 1) * H, OPTIONS = SITUATION + (H + 1) * H };
enum { MIX = OPTIONS + (OPTION + 1) * H, SCORE = MIX + (H + 1) * H };
enum { VALUE_MIX = (VALUE_IN + 1) * H, VALUE = VALUE_MIX + (H + 1) * H };

/* Values inside the networks as of the last `weigh` and `estimate`; every thread has its own. */
static _Thread_local float seen[H], first[MAX_OPTIONS][H], second[MAX_OPTIONS][H];
static _Thread_local float value_first[H], value_second[H];

/* Indices of the inputs that are not zero; only those do any work. */
static inline int find_live(const float *x, int n, int *live) {
  int count = 0;
  for (int i = 0; i < n; i++) {
    live[count] = i;
    count += x[i] != 0;
  }
  return count;
}

static inline void forward(const float *restrict w, const float *restrict x, int n,
                           float *restrict out) {
  int live[H + 1], count = find_live(x, n, live), i = 0;
  float sum[H];
  memcpy(sum, w + n * H, sizeof sum);
  for (; i + 3 < count; i += 4) {
    const float *a = w + live[i] * H, *b = w + live[i + 1] * H;
    const float *c = w + live[i + 2] * H, *d = w + live[i + 3] * H;
    const float va = x[live[i]], vb = x[live[i + 1]], vc = x[live[i + 2]], vd = x[live[i + 3]];
    for (int k = 0; k < H; k++) sum[k] += va * a[k] + vb * b[k] + vc * c[k] + vd * d[k];
  }
  for (; i < count; i++) {
    const float *a = w + live[i] * H, v = x[live[i]];
    for (int k = 0; k < H; k++) sum[k] += v * a[k];
  }
  memcpy(out, sum, sizeof sum);
}
static inline void relu(float *x) {
  for (int k = 0; k < H; k++) x[k] = x[k] > 0 ? x[k] : 0;
}
static inline float forward_last(const float *w, const float *x) {
  float sum = w[H];
  for (int k = 0; k < H; k++) sum += x[k] * w[k];
  return sum;
}

/* `slope` is how the loss changes with each output of a layer. Adds what each weight did to
 * `grad`; `out`, if any, becomes the slope of the inputs. Inputs that are off were cut by relu. */
static inline void backward(const float *restrict w, float *restrict grad, const float *restrict x,
                            int n, const float *restrict slope, float *restrict out) {
  int live[H + 1], count = find_live(x, n, live);
  for (int k = 0; k < H; k++) grad[n * H + k] += slope[k];
  if (out) memset(out, 0, n * sizeof *out);
  for (int i = 0; i < count; i++) {
    const int at = live[i];
    float *restrict row = grad + at * H;
    const float v = x[at];
    for (int k = 0; k < H; k++) row[k] += v * slope[k];
    if (!out) continue;
    const float *weights = w + at * H;
    float sum = 0;
    for (int k = 0; k < H; k++) sum += weights[k] * slope[k];
    out[at] = sum;
  }
}
static inline void backward_last(const float *restrict w, float *restrict grad,
                                 const float *restrict x, float slope, float *restrict out) {
  for (int k = 0; k < H; k++) {
    grad[k] += x[k] * slope;
    out[k] = x[k] > 0 ? w[k] * slope : 0;
  }
  grad[H] += slope;
}

void weigh(const float *w, const float *context, const float *options, int count, float *scores) {
  float situation[H];
  forward(w, context, CONTEXT, seen);
  relu(seen);
  forward(w + SITUATION, seen, H, situation);
  for (int o = 0; o < count; o++) {
    forward(w + OPTIONS, options + o * OPTION, OPTION, first[o]);
    for (int k = 0; k < H; k++) first[o][k] += situation[k];
    relu(first[o]);
    forward(w + MIX, first[o], H, second[o]);
    relu(second[o]);
    scores[o] = forward_last(w + SCORE, second[o]);
  }
}
/* As of the last `weigh`, with the same inputs; `slopes` is one per option. */
void blame(const float *w, float *grad, const float *context, const float *options, int count,
           const float *slopes) {
  float after_second[H], after_first[H], after_situation[H] = {0}, after_seen[H];
  for (int o = 0; o < count; o++) {
    backward_last(w + SCORE, grad + SCORE, second[o], slopes[o], after_second);
    backward(w + MIX, grad + MIX, first[o], H, after_second, after_first);
    backward(w + OPTIONS, grad + OPTIONS, options + o * OPTION, OPTION, after_first, 0);
    for (int k = 0; k < H; k++) after_situation[k] += after_first[k];
  }
  backward(w + SITUATION, grad + SITUATION, seen, H, after_situation, after_seen);
  backward(w, grad, context, CONTEXT, after_seen, 0);
}

float estimate(const float *w, const float *input) {
  forward(w, input, VALUE_IN, value_first);
  relu(value_first);
  forward(w + VALUE_MIX, value_first, H, value_second);
  relu(value_second);
  return forward_last(w + VALUE, value_second);
}
/* As of the last `estimate`, with the same input. */
void blame_estimate(const float *w, float *grad, const float *input, float slope) {
  float after_second[H], after_first[H];
  backward_last(w + VALUE, grad + VALUE, value_second, slope, after_second);
  backward(w + VALUE_MIX, grad + VALUE_MIX, value_first, H, after_second, after_first);
  backward(w, grad, input, VALUE_IN, after_first, 0);
}
