import {
  Anime4K_Clamp_Highlights as clamp,
  Anime4K_Restore_CNN_S, Anime4K_Restore_CNN_M, Anime4K_Restore_CNN_L,
  Anime4K_Restore_CNN_Soft_S, Anime4K_Restore_CNN_Soft_M, Anime4K_Restore_CNN_Soft_L,
  Anime4K_Upscale_CNN_x2_S, Anime4K_Upscale_CNN_x2_M, Anime4K_Upscale_CNN_x2_L,
  Anime4K_Upscale_Denoise_CNN_x2_S, Anime4K_Upscale_Denoise_CNN_x2_M, Anime4K_Upscale_Denoise_CNN_x2_L,
} from 'anime4k.js';

export { VideoUpscaler } from 'anime4k.js';

function modes(restore, soft, upscale, denoise) {
  return {
    standard: [clamp, restore, upscale],
    soft: [clamp, soft, upscale],
    denoise: [clamp, denoise],
  };
}

export const presets = {
  S: modes(Anime4K_Restore_CNN_S, Anime4K_Restore_CNN_Soft_S, Anime4K_Upscale_CNN_x2_S, Anime4K_Upscale_Denoise_CNN_x2_S),
  M: modes(Anime4K_Restore_CNN_M, Anime4K_Restore_CNN_Soft_M, Anime4K_Upscale_CNN_x2_M, Anime4K_Upscale_Denoise_CNN_x2_M),
  L: modes(Anime4K_Restore_CNN_L, Anime4K_Restore_CNN_Soft_L, Anime4K_Upscale_CNN_x2_L, Anime4K_Upscale_Denoise_CNN_x2_L),
};
