/** Keep only measured amplitudes, so the timeline never retains decoded media buffers. */
export type AudioPeaks = { durationMs: number; values: number[] };

export function audioWaveformPeaks(buffer: {
    numberOfChannels: number; length: number; sampleRate: number;
    getChannelData(channel: number): Float32Array;
}, bins = 512): AudioPeaks {
    const count = Math.min(bins, buffer.length);
    if (count <= 0 || buffer.sampleRate <= 0) return { durationMs: 0, values: [] };
    const values = Array<number>(count).fill(0);
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        const samples = buffer.getChannelData(channel);
        for (let index = 0; index < count; index++) {
            const start = Math.floor(index * buffer.length / count);
            const end = Math.floor((index + 1) * buffer.length / count);
            for (let sample = start; sample < end; sample++) {
                values[index] = Math.max(values[index]!, Math.min(1, Math.abs(samples[sample] || 0)));
            }
        }
    }
    return { durationMs: buffer.length / buffer.sampleRate * 1000, values };
}

/** Draw the same source window as the video, including edits to its trim start. */
export function audioWaveformPath(peaks: AudioPeaks, sourceStartMs: number, durationMs: number): string {
    if (!peaks.durationMs || !peaks.values.length || durationMs <= 0) return "";
    const segments: string[] = [];
    const bars = 256;
    for (let bar = 0; bar < bars; bar++) {
        const time = sourceStartMs + (bar + .5) / bars * durationMs;
        const index = Math.floor(time / peaks.durationMs * peaks.values.length);
        const amplitude = (peaks.values[index] || 0) * 14;
        segments.push(`M${bar * 2 + 1},${(17 - amplitude).toFixed(2)}v${Math.max(.5, amplitude * 2).toFixed(2)}`);
    }
    return segments.join("");
}
