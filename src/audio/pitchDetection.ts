const noteNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export type PitchSample = {
  frequency: number;
  midi: number;
  note: string;
};

export const frequencyToMidi = (frequency: number) => Math.round(69 + 12 * Math.log2(frequency / 440));

export const midiToNoteName = (midi: number) => {
  const octave = Math.floor(midi / 12) - 1;
  return `${noteNames[((midi % 12) + 12) % 12]}${octave}`;
};

const autoCorrelate = (buffer: Float32Array, sampleRate: number) => {
  let rms = 0;

  for (let index = 0; index < buffer.length; index += 1) {
    const value = buffer[index];
    rms += value * value;
  }

  rms = Math.sqrt(rms / buffer.length);

  if (rms < 0.015) {
    return null;
  }

  let start = 0;
  let end = buffer.length - 1;
  const threshold = 0.2;

  while (start < buffer.length / 2 && Math.abs(buffer[start]) < threshold) {
    start += 1;
  }

  while (end > start && Math.abs(buffer[end]) < threshold) {
    end -= 1;
  }

  const trimmed = buffer.slice(start, end);
  const correlations = new Float32Array(trimmed.length);

  for (let offset = 0; offset < trimmed.length; offset += 1) {
    let sum = 0;
    for (let index = 0; index + offset < trimmed.length; index += 1) {
      sum += trimmed[index] * trimmed[index + offset];
    }
    correlations[offset] = sum;
  }

  let bestOffset = -1;
  let bestCorrelation = 0;

  for (let offset = 8; offset < correlations.length; offset += 1) {
    if (correlations[offset] > bestCorrelation) {
      bestCorrelation = correlations[offset];
      bestOffset = offset;
    }
  }

  if (bestOffset <= 0) {
    return null;
  }

  const frequency = sampleRate / bestOffset;

  if (frequency < 70 || frequency > 1400) {
    return null;
  }

  const midi = frequencyToMidi(frequency);

  return {
    frequency,
    midi,
    note: midiToNoteName(midi),
  } satisfies PitchSample;
};

export const createPitchTracker = async (
  onPitch: (sample: PitchSample) => void,
  onSilence: () => void,
) => {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0.2;
  source.connect(analyser);

  const buffer = new Float32Array(analyser.fftSize);
  let frameId = 0;

  const tick = () => {
    analyser.getFloatTimeDomainData(buffer);
    const pitch = autoCorrelate(buffer, context.sampleRate);

    if (pitch) {
      onPitch(pitch);
    } else {
      onSilence();
    }

    frameId = window.requestAnimationFrame(tick);
  };

  tick();

  return async () => {
    window.cancelAnimationFrame(frameId);
    source.disconnect();
    analyser.disconnect();
    stream.getTracks().forEach((track) => track.stop());
    await context.close();
  };
};
