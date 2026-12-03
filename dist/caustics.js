// A camera-independent photon map for the submerged bed. R stores irradiance / 4,
// G stores the local water height / 2.8, and B stores the submerged fraction.
const NX = 44, NZ = 24, NY = 24;
const WIDTH = 5.2, DEPTH = 2.8, HEIGHT = 2.8;
const RECEIVER_SCALE = 3;
const TX = NX * RECEIVER_SCALE, TZ = NZ * RECEIVER_SCALE;
const COLUMN = NY, ROW = NX * NY;
const LAYER_SIZE = NX * NZ;
const ETA = 1 / 1.333;
const LIGHT_MAG = Math.hypot(1, 0.253, 0.212);
const LIGHT_X = 1 / LIGHT_MAG, LIGHT_Y = -0.253 / LIGHT_MAG, LIGHT_Z = 0.212 / LIGHT_MAG;
const FLAT_TRANSMITTANCE = 1 - (0.02037 + 0.97963 * Math.pow(1 + LIGHT_Y, 5));
const SAMPLES = 6;
const PHOTON_POWER = RECEIVER_SCALE * RECEIVER_SCALE / (SAMPLES * SAMPLES);

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

export class WaterLighting {
  constructor(gl=null) {
    this.gl = gl;
    this.texture = gl?.createTexture();
    this.volumeTexture = gl?.createTexture();
    this.voxels = new Float32Array(LAYER_SIZE * NY);
    this.filtered = new Float32Array(this.voxels.length);
    this.volume = new Uint8Array(this.voxels.length);
    this.heights = new Float32Array(LAYER_SIZE);
    this.smooth = new Float32Array(LAYER_SIZE);
    this.floorX = new Float32Array((NX + 1) * (NZ + 1));
    this.floorZ = new Float32Array(this.floorX.length);
    this.vertexPower = new Float32Array(this.floorX.length);
    this.light = new Float32Array(TX * TZ);
    this.history = new Float32Array(TX * TZ);
    this.rgba = new Uint8Array(TX * TZ * 4);
    for (let i = 0; i < this.rgba.length; i += 4) {
      this.rgba[i] = 64;
      this.rgba[i + 3] = 255;
    }
    this.reset();
    if(!gl)return;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, TX, TZ, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.rgba);
    gl.bindTexture(gl.TEXTURE_3D, this.volumeTexture);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, NX, NY, NZ, 0, gl.RED, gl.UNSIGNED_BYTE, this.volume);
  }

  reset() {
    this.previousTime = -Infinity;
    this.causticWidth=TX; this.causticHeight=TZ;
    this.restDensity = 0;
  }

  update(positions, count, time, lightMode) {
    if (!count || !positions) return;
    if (time < this.previousTime) this.reset();
    const elapsed = time - this.previousTime;
    if (elapsed < 1 / 25 - 1e-5 && this.lightMode === lightMode) return;
    this.lightMode = lightMode;
    this.previousTime = time;
    this.reconstruct(positions, count);
    this.packVolume();
    this.refract();
    this.splat();
    this.resolve(elapsed);
    if(this.gl)this.upload(this.rgba,this.volume);
  }

  applySnapshot(snapshot) {
    if(this.previousTime===snapshot.lightTime && this.lightMode===snapshot.lightMode)return;
    this.previousTime=snapshot.lightTime;this.lightMode=snapshot.lightMode;
    if(this.gl)this.upload(snapshot.caustic,snapshot.volume);
    else{this.rgba.set(snapshot.caustic);this.volume.set(snapshot.volume);}
  }

  upload(caustic,volume) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TX, TZ, gl.RGBA, gl.UNSIGNED_BYTE, caustic);
    gl.bindTexture(gl.TEXTURE_3D, this.volumeTexture);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, NX, NY, NZ, gl.RED, gl.UNSIGNED_BYTE, volume);
  }

  reconstruct(positions, count) {
    const density = this.voxels, filtered = this.filtered;
    density.fill(0);
    // Cloud-in-cell deposition keeps the reconstructed interface continuous as
    // tracers cross bins. Reflecting the compact support at walls preserves mass.
    for (let i = 0; i < count * 4; i += 4) {
      const px = clamp(positions[i] * (NX / WIDTH) + (NX - 1) * 0.5, 0, NX - 1.00001);
      const py = clamp(positions[i + 1] * (NY / HEIGHT) - 0.5, 0, NY - 1.00001);
      const pz = clamp(positions[i + 2] * (NZ / DEPTH) + (NZ - 1) * 0.5, 0, NZ - 1.00001);
      const ix = px | 0, iy = py | 0, iz = pz | 0;
      const fx = px - ix, fy = py - iy, fz = pz - iz;
      const a = (1 - fx) * (1 - fz), b = fx * (1 - fz), c = (1 - fx) * fz, d = fx * fz;
      const o = ix * COLUMN + iy + iz * ROW;
      density[o] += a * (1 - fy); density[o + 1] += a * fy;
      density[o + COLUMN] += b * (1 - fy); density[o + COLUMN + 1] += b * fy;
      density[o + ROW] += c * (1 - fy); density[o + ROW + 1] += c * fy;
      density[o + ROW + COLUMN] += d * (1 - fy); density[o + ROW + COLUMN + 1] += d * fy;
    }
    // Estimate rest mass from covered voxels near the bed. The estimate is
    // frozen until scene reset so ballistic particles cannot change the isovalue.
    if (!this.restDensity) {
      const nominal = count / (LAYER_SIZE * 0.76 * NY / HEIGHT);
      let sum = 0, valid = 0;
      for (let i = 0; i < density.length; i += NY) {
        const mass = (density[i + 1] + density[i + 2] + density[i + 3]) / 3;
        if (mass > nominal * 0.30 && mass < nominal * 2.5) { sum += mass; valid++; }
      }
      this.restDensity = valid ? clamp(sum / valid, nominal * 0.65, nominal * 1.5) : nominal;
    }
    const iso = 0.48 * this.restDensity, heights = this.heights;
    for (let z = 0; z < NZ; z++) {
      for (let x = 0; x < NX; x++) {
        const o = z * ROW + x * COLUMN;
        const left = x ? o - COLUMN : o, right = x + 1 < NX ? o + COLUMN : o;
        for (let y = 0; y < NY; y++)
          filtered[o + y] = density[o + y] * 0.5 + 0.25 * (density[left + y] + density[right + y]);
      }
    }
    for (let z = 0; z < NZ; z++) {
      for (let x = 0; x < NX; x++) {
        const column = x + z * NX, o = column * NY;
        const back = z ? o - ROW : o, front = z + 1 < NZ ? o + ROW : o;
        let last = iso, candidate = 0, below = 0;
        for (let y = 0; y < NY; y++) {
          const mass = filtered[o + y] * 0.5 + 0.25 * (filtered[back + y] + filtered[front + y]);
          if (mass < iso) {
            if (below === 0) {
              candidate = y ? (y - 0.5 + (last - iso) / Math.max(last - mass, 0.0001)) * HEIGHT / NY : 0;
            }
            // Stop at the connected upper interface, leaving detached spray out.
            if (++below === 2) break;
          } else { below = 0; candidate = Math.min(HEIGHT, (y + 1) * HEIGHT / NY); }
          last = mass;
        }
        heights[column] = candidate;
      }
    }
    const smooth = this.smooth;
    for (let z = 0; z < NZ; z++) {
      for (let x = 0; x < NX; x++) {
        const i = x + z * NX;
        smooth[i] = 0.52 * heights[i] + 0.12 * (heights[x ? i - 1 : i] + heights[x + 1 < NX ? i + 1 : i]
          + heights[z ? i - NX : i] + heights[z + 1 < NZ ? i + NX : i]);
      }
    }
  }

  packVolume() {
    // Unlike the connected height estimate used by the bed, the 3D optical
    // field retains every occupied layer. A one-ring filter suppresses particle
    // lattice noise without joining detached sheets across a full grid cell.
    const source = this.voxels, volume = this.volume;
    const invRest = 1 / this.restDensity;
    for (let z = 0; z < NZ; z++) {
      const slice = z * ROW;
      for (let y = 0; y < NY; y++) {
        const outRow = (z * NY + y) * NX;
        for (let x = 0; x < NX; x++) {
          const i = slice + x * COLUMN + y;
          const ring = source[x ? i - COLUMN : i] + source[x + 1 < NX ? i + COLUMN : i]
            + source[y ? i - 1 : i] + source[y + 1 < NY ? i + 1 : i]
            + source[z ? i - ROW : i] + source[z + 1 < NZ ? i + ROW : i];
          const normalized = Math.min(1, (source[i] * 0.58 + ring * 0.07) * invRest);
          // The smoothstep has fixed points at dry, half-density and full-water
          // levels. It stabilizes the two bulk phases while retaining a smooth
          // normal around the half-density optical interface.
          volume[outRow + x] = Math.round(255 * normalized * normalized * (3 - 2 * normalized));
        }
      }
    }
  }

  refract() {
    const h = this.smooth, stride = NX + 1;
    for (let z = 0; z <= NZ; z++) {
      for (let x = 0; x <= NX; x++) {
        const left = Math.max(x - 1, 0), right = Math.min(x, NX - 1);
        const back = Math.max(z - 1, 0) * NX, front = Math.min(z, NZ - 1) * NX;
        const a = h[left + back], b = h[right + back], c = h[left + front], d = h[right + front];
        const depth = 0.25 * (a + b + c + d);
        const sx = clamp(0.5 * (b + d - a - c) * NX / WIDTH, -3.5, 3.5);
        const sz = clamp(0.5 * (c + d - a - b) * NZ / DEPTH, -3.5, 3.5);
        const invLength = 1 / Math.sqrt(1 + sx * sx + sz * sz);
        const flux = -LIGHT_Y + LIGHT_X * sx + LIGHT_Z * sz;
        const cosI = clamp(flux * invLength, 0, 1);
        const bend = (ETA * cosI - Math.sqrt(1 - ETA * ETA * (1 - cosI * cosI))) * invLength;
        const travel = depth / Math.max(0.25, -(ETA * LIGHT_Y + bend));
        const vertex = x + z * stride;
        this.floorX[vertex] = RECEIVER_SCALE * x - 0.5 + travel * (ETA * LIGHT_X - bend * sx) * TX / WIDTH;
        this.floorZ[vertex] = RECEIVER_SCALE * z - 0.5 + travel * (ETA * LIGHT_Z - bend * sz) * TZ / DEPTH;
        const fresnel = 0.02037 + 0.97963 * Math.pow(1 - cosI, 5);
        this.vertexPower[vertex] = Math.max(0, flux / -LIGHT_Y) * (1 - fresnel) / FLAT_TRANSMITTANCE;
      }
    }
  }

  splat() {
    const xp = this.floorX, zp = this.floorZ, power = this.vertexPower;
    const field = this.light, stride = NX + 1;
    field.fill(0);
    for (let z = 0; z < NZ; z++) {
      for (let x = 0; x < NX; x++) {
        const a = x + z * stride, b = a + 1, c = a + stride, d = c + 1;
        for (let iz = 0; iz < SAMPLES; iz++) {
          const fz = (iz + 0.5) / SAMPLES;
          const lx = xp[a] + (xp[c] - xp[a]) * fz, lz = zp[a] + (zp[c] - zp[a]) * fz;
          const dx = xp[b] + (xp[d] - xp[b]) * fz - lx, dz = zp[b] + (zp[d] - zp[b]) * fz - lz;
          const lp = power[a] + (power[c] - power[a]) * fz, dp = power[b] + (power[d] - power[b]) * fz - lp;
          for (let ix = 0; ix < SAMPLES; ix++) {
            const fx = (ix + 0.5) / SAMPLES, px = lx + dx * fx, pz = lz + dz * fx;
            const tx = Math.floor(px), tz = Math.floor(pz);
            const u = px - tx, v = pz - tz, e = PHOTON_POWER * (lp + dp * fx);
            const j = tx + tz * TX;
            if (tx >= 0 && tx + 1 < TX && tz >= 0 && tz + 1 < TZ) {
              field[j] += e * (1 - u) * (1 - v); field[j + 1] += e * u * (1 - v);
              field[j + TX] += e * (1 - u) * v; field[j + TX + 1] += e * u * v;
            } else if (tx >= -1 && tz >= -1 && tx < TX && tz < TZ) {
              // Light escaping a side wall does not accumulate in the edge texel.
              if (tx >= 0 && tz >= 0) field[j] += e * (1 - u) * (1 - v);
              if (tx + 1 < TX && tz >= 0) field[j + 1] += e * u * (1 - v);
              if (tx >= 0 && tz + 1 < TZ) field[j + TX] += e * (1 - u) * v;
              if (tx + 1 < TX && tz + 1 < TZ) field[j + TX + 1] += e * u * v;
            }
          }
        }
      }
    }
  }

  resolve(elapsed) {
    const h = this.smooth, light = this.light, prev = this.history, rgba = this.rgba;
    const alpha = 1 - Math.exp(-elapsed * 36);
    for (let z = 0; z < TZ; z++) {
      const iz = clamp((z + 0.5) / RECEIVER_SCALE - 0.5, 0, NZ - 1.00001), z0 = iz | 0, v = iz - z0;
      for (let x = 0; x < TX; x++) {
        const ix = clamp((x + 0.5) / RECEIVER_SCALE - 0.5, 0, NX - 1.00001), x0 = ix | 0, u = ix - x0;
        const i = x + z * TX, p = x0 + z0 * NX;
        const depth = (1 - v) * (h[p] + u * (h[p + 1] - h[p]))
          + v * (h[p + NX] + u * (h[p + NX + 1] - h[p + NX]));
        // A finite angular source blurs concentrated flux over a larger patch
        // in deeper water. The remaining diffuse component belongs to the studio.
        const w = clamp(0.025 + 0.091 * depth, 0.025, 0.15);
        const irradiance = (1 - 4 * w) * light[i] + w * (light[x ? i - 1 : i] + light[x + 1 < TX ? i + 1 : i]
          + light[z ? i - TX : i] + light[z + 1 < TZ ? i + TX : i]);
        prev[i] += alpha * (Math.min(4, irradiance) - prev[i]);
        rgba[i * 4] = Math.round(prev[i] * 63.75);
        rgba[i * 4 + 1] = Math.round(clamp(depth / HEIGHT, 0, 1) * 255);
        rgba[i * 4 + 2] = Math.round(clamp((depth - 0.015) / 0.080, 0, 1) * 255);
      }
    }
  }

  dispose() {
    if(!this.gl)return;
    this.gl.deleteTexture(this.texture);
    this.gl.deleteTexture(this.volumeTexture);
  }
}
