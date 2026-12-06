import { expect, test } from "bun:test";
import { audioWaveformPath, audioWaveformPeaks } from "../src/lib/timeline/audio-waveform";

test("waveform uses measured channel peaks and preserves silent regions", () => {
    const channels = [new Float32Array([0, 0, .25, -.5, 0, 0, 0, 0]), new Float32Array([0, 0, .75, 0, 0, 0, .25, 0])];
    const peaks = audioWaveformPeaks({ numberOfChannels: 2, length: 8, sampleRate: 8, getChannelData: channel => channels[channel]! }, 4);
    expect(peaks).toEqual({ durationMs: 1000, values: [0, .75, 0, .25] });
    expect(audioWaveformPath(peaks, 0, 250)).not.toContain("v21.00");
    expect(audioWaveformPath(peaks, 250, 250)).toContain("v21.00");
    expect(audioWaveformPath(peaks, 500, 250)).not.toContain("v21.00");
    expect(audioWaveformPath(peaks, 750, 250)).toContain("v7.00");
    expect(audioWaveformPath({ durationMs: 0, values: [] }, 0, 1000)).toBe("");
});
