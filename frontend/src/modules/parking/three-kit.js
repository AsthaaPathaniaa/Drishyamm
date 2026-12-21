/**
 * Small helpers shared by the parking 3D views (Garage3D, LevelInside3D).
 */
import * as THREE from 'three';

/** Read a CSS colour token as a THREE.Color (handles oklch etc. by painting a pixel). */
export function tokenReader() {
  const cv = document.createElement('canvas'); cv.width = 1; cv.height = 1;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const cs = getComputedStyle(document.documentElement);
  return (name, fallback) => {
    const v = cs.getPropertyValue(name).trim() || fallback;
    ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = fallback; ctx.fillStyle = v; ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
  };
}

export const css = (c) => `#${c.getHexString(THREE.SRGBColorSpace)}`;
export const ease = (k) => 1 - (1 - k) ** 3;
