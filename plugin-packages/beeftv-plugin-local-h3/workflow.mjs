// 保留现有本地 H3 工作流配方；此文件只组装 ComfyUI 节点图。
export function workflow(prompt, pictures, duration, portrait, seed, prefix, recipe, secondPass = false) {
  const graph                                                                                    = {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "minimax_h3_ref2va_pruned_int8_convrot.safetensors", weight_dtype: "default" } },
    "2": { class_type: "ModelAttentionBackend", inputs: { model: ["7", 0], attention: "comfy kitchen attention" } },
    "3": { class_type: "MiniMaxH3SigmaShift", inputs: { model: ["2", 0], shift_video: 12, shift_audio: 3 } },
    "4": { class_type: "CLIPLoader", inputs: { clip_name: "qwen3vl_32b_minimax_h3_int8_convrot.safetensors", type: "minimax", device: "default" } },
    "5": { class_type: "VAELoader", inputs: { vae_name: "minimax_h3_video_vae_int8_convrot.safetensors" } },
    "6": { class_type: "VAELoader", inputs: { vae_name: "minimax_h3_audio_vae_fp32.safetensors" } },
    "7": { class_type: "MiniMaxH3TurboLoRA", inputs: { model: ["1", 0], lora_name: "minimax\\h3Timing\\minimax_h3_turbo_v4_step600_ema.safetensors", strength: 1, low_vram: false } },
    "10": { class_type: "MiniMaxH3MediaLoader", inputs: { media_state: JSON.stringify(pictures.map((file, index) => ({ kind: "picture", file: file + " [input]", name: "Picture " + (index + 1) }))) } },
    "20": { class_type: "MiniMaxH3FantasticRefModTextEncode", inputs: { clip: ["4", 0], prompt: recipe === "realism06" && !/^r34l1sm\b/.test(prompt) ? "r34l1sm\n\n" + prompt : prompt, width: portrait ? 480 : 832, height: portrait ? 832 : 480, length: 5 + 17 * Math.ceil((duration * 24 - 5) / 17), ref_image_size: "match", reference_fps: 24, max_total_tokens: 0, references: ["10", 0], vae: ["5", 0], audio_vae: ["6", 0] } },
    "23": { class_type: "BasicGuider", inputs: { model: [recipe === "realism06" ? "realism" : "3", 0], conditioning: ["20", 0] } },
    "24": { class_type: "MiniMaxH3TurboSampler", inputs: {} },
    "25": { class_type: "BasicScheduler", inputs: { model: [recipe === "realism06" ? "realism" : "3", 0], scheduler: "simple", steps: 8, denoise: 1 } },
    "26": { class_type: "RandomNoise", inputs: { noise_seed: seed } },
    "27": { class_type: "SamplerCustomAdvanced", inputs: { noise: ["26", 0], guider: ["23", 0], sampler: ["24", 0], sigmas: ["25", 0], latent_image: ["20", 2] } },
    "splitAv": { class_type: "LTXVSeparateAVLatent", inputs: { av_latent: ["27", 1] } },
    "decodeAudio": { class_type: "VAEDecodeAudio", inputs: { samples: ["splitAv", 1], vae: ["6", 0] } },
    "51": { class_type: "MinimaxH3LatentUpscalerNode2D", inputs: { latent: ["splitAv", 0], model_name: "minimax_h3_latent_upscaler_2d_conv_v1_fp16.safetensors", mode: "target dimensions", "mode.width": portrait ? 736 : 1280, "mode.height": portrait ? 1280 : 736, sharpness: 2, align: 32, force_unload: true, device: "cuda", precision: "fp16", temporal_chunking: "single pass" } },
    "58": { class_type: "VAEDecode", inputs: { samples: ["51", 0], vae: ["5", 0] } },
    "59": { class_type: "ImageCrop", inputs: { image: ["58", 0], width: portrait ? 720 : 1280, height: portrait ? 1280 : 720, x: portrait ? 8 : 0, y: portrait ? 0 : 8 } },
    "40": { class_type: "VHS_VideoCombine", inputs: { images: ["59", 0], audio: ["decodeAudio", 0], frame_rate: 24, loop_count: 0, filename_prefix: prefix, format: "video/h264-mp4", pingpong: false, save_output: true, pix_fmt: "yuv420p", crf: 16, save_metadata: true, trim_to_audio: false } },
  };
  if (secondPass) {
    Object.assign(graph, {
      audioMask: { class_type: "SolidMask", inputs: { value: 0, width: 1, height: 1 } },
      audioLocked: { class_type: "SetLatentNoiseMask", inputs: { samples: ["splitAv", 1], mask: ["audioMask", 0] } },
      "52": { class_type: "LTXVConcatAVLatent", inputs: { video_latent: ["51", 0], audio_latent: ["audioLocked", 0] } },
      sparse720: { class_type: "BlockSparseAttention", inputs: { model: ["3", 0], selection: "sol-attn", "selection.tau": 1, start_percent: .2, end_percent: 1, dense_blocks: "", min_tokens: 12288, extra_tokens: 256, sink_conditioning: "exact_kv_and_rows", verbose: true } },
      "54": { class_type: "BasicGuider", inputs: { model: ["sparse720", 0], conditioning: ["20", 0] } },
      "55": { class_type: "BasicScheduler", inputs: { model: ["sparse720", 0], scheduler: "simple", steps: 4, denoise: .3 } },
      "56": { class_type: "SamplerCustomAdvanced", inputs: { noise: ["26", 0], guider: ["54", 0], sampler: ["24", 0], sigmas: ["55", 0], latent_image: ["52", 0] } },
      "57": { class_type: "LTXVSeparateAVLatent", inputs: { av_latent: ["56", 1] } },
    });
    graph["58"].inputs.samples = ["57", 0];
  }
  if (recipe === "realism06") graph.realism = { class_type: "LoraLoaderModelOnly", inputs: { model: ["3", 0], lora_name: "minimax\\realism\\h3-realism-people-t2v-i2v-r2v.safetensors", strength_model: .6 } };
  if (recipe === "officialRef2v") {
    graph.offLora = { class_type: "LoraLoaderModelOnly", inputs: { model: ["1", 0], lora_name: "minimax\\h3Official\\ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors", strength_model: .75 } };
    graph["2"] .inputs.model = ["offLora", 0];
    graph["25"] .inputs.steps = 4;
    delete graph["7"];
  }
  return graph;
}
